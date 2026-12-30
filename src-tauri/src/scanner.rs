use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use tauri::{AppHandle, Emitter};

use crate::models::{FolderScanSummary, ScanProgress};

const IMAGE_EXTENSIONS: &[&str] = &[
    "arw", "cr2", "cr3", "nef", "dng", "raf", "orf", "rw2", "jpg", "jpeg", "png", "tif", "tiff",
    "webp", "xmp",
];

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "mxf", "avi", "mts", "m2ts", "r3d", "braw",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Video,
    Other,
}

pub fn classify_path(path: &Path) -> MediaKind {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    match ext.as_deref() {
        Some(e) if IMAGE_EXTENSIONS.contains(&e) => MediaKind::Image,
        Some(e) if VIDEO_EXTENSIONS.contains(&e) => MediaKind::Video,
        _ => MediaKind::Other,
    }
}

/// Converts a file path into a forward-slash (`/`) path relative to `root`.
pub fn to_relative_forward_slash(root: &Path, full_path: &Path) -> Result<String, String> {
    let rel = full_path.strip_prefix(root).map_err(|_| {
        format!(
            "Đường dẫn tệp không nằm trong thư mục gốc: {}",
            full_path.display()
        )
    })?;

    let mut parts: Vec<String> = Vec::new();
    for comp in rel.components() {
        let piece = comp.as_os_str().to_string_lossy();
        if !piece.is_empty() {
            parts.push(piece.into_owned());
        }
    }

    if parts.is_empty() {
        return Err("Đường dẫn tương đối rỗng.".to_string());
    }

    Ok(parts.join("/"))
}

struct AtomicScanCounters {
    total_files: AtomicU64,
    total_bytes: AtomicU64,
    image_count: AtomicU64,
    video_count: AtomicU64,
    other_count: AtomicU64,
    last_emit_ms: AtomicU64,
    started_at: Instant,
}

impl AtomicScanCounters {
    fn new() -> Self {
        Self {
            total_files: AtomicU64::new(0),
            total_bytes: AtomicU64::new(0),
            image_count: AtomicU64::new(0),
            video_count: AtomicU64::new(0),
            other_count: AtomicU64::new(0),
            last_emit_ms: AtomicU64::new(0),
            started_at: Instant::now(),
        }
    }

    fn snapshot(&self) -> FolderScanSummary {
        FolderScanSummary {
            is_file: false,
            total_files: self.total_files.load(Ordering::Relaxed),
            total_bytes: self.total_bytes.load(Ordering::Relaxed),
            image_count: self.image_count.load(Ordering::Relaxed),
            video_count: self.video_count.load(Ordering::Relaxed),
            other_count: self.other_count.load(Ordering::Relaxed),
        }
    }

    fn maybe_emit<F>(&self, on_progress: Option<&F>)
    where
        F: Fn(FolderScanSummary) + Sync,
    {
        let Some(cb) = on_progress else {
            return;
        };
        let elapsed_ms = self.started_at.elapsed().as_millis() as u64;
        let prev = self.last_emit_ms.load(Ordering::Relaxed);
        if elapsed_ms.saturating_sub(prev) >= 150
            && self
                .last_emit_ms
                .compare_exchange(prev, elapsed_ms, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            cb(self.snapshot());
        }
    }
}

struct WalkResult {
    summary: FolderScanSummary,
    images_and_other_rel: Vec<String>,
    videos_rel: Vec<String>,
}

/// Parallel recursive walk using `rayon` + `std::fs::read_dir`.
/// On Windows, `std::fs::DirEntry::metadata()` reads file size directly from cached
/// `WIN32_FIND_DATAW` with zero extra per-file syscalls.
fn scan_dir_parallel<F>(
    dir: &Path,
    root: &Path,
    collect_lists: bool,
    counters: &AtomicScanCounters,
    on_progress: Option<&F>,
) -> (Vec<String>, Vec<String>)
where
    F: Fn(FolderScanSummary) + Sync,
{
    let entries = match fs::read_dir(dir) {
        Ok(it) => it,
        Err(_) => return (Vec::new(), Vec::new()),
    };

    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut local_img_other: Vec<String> = Vec::new();
    let mut local_videos: Vec<String> = Vec::new();

    let mut local_files = 0u64;
    let mut local_bytes = 0u64;
    let mut local_img = 0u64;
    let mut local_vid = 0u64;
    let mut local_other = 0u64;

    for entry_res in entries {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };

        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };

        // Skip symlinks to prevent directory cycles
        if file_type.is_symlink() {
            continue;
        }

        if file_type.is_dir() {
            subdirs.push(entry.path());
        } else if file_type.is_file() {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            local_files += 1;
            local_bytes = local_bytes.saturating_add(size);

            let entry_path = entry.path();
            let kind = classify_path(&entry_path);
            match kind {
                MediaKind::Image => local_img += 1,
                MediaKind::Video => local_vid += 1,
                MediaKind::Other => local_other += 1,
            }

            if collect_lists {
                if let Ok(rel) = to_relative_forward_slash(root, &entry_path) {
                    match kind {
                        MediaKind::Video => local_videos.push(rel),
                        MediaKind::Image | MediaKind::Other => local_img_other.push(rel),
                    }
                }
            }
        }
    }

    if local_files > 0 {
        counters
            .total_files
            .fetch_add(local_files, Ordering::Relaxed);
        counters
            .total_bytes
            .fetch_add(local_bytes, Ordering::Relaxed);
        counters.image_count.fetch_add(local_img, Ordering::Relaxed);
        counters.video_count.fetch_add(local_vid, Ordering::Relaxed);
        counters
            .other_count
            .fetch_add(local_other, Ordering::Relaxed);
        counters.maybe_emit(on_progress);
    }

    if subdirs.is_empty() {
        return (local_img_other, local_videos);
    }

    let child_results: Vec<(Vec<String>, Vec<String>)> = subdirs
        .into_par_iter()
        .map(|sub| scan_dir_parallel(&sub, root, collect_lists, counters, on_progress))
        .collect();

    if collect_lists {
        for (mut imgs, mut vids) in child_results {
            local_img_other.append(&mut imgs);
            local_videos.append(&mut vids);
        }
    }

    (local_img_other, local_videos)
}

fn walk_path_sync<F>(
    root: &Path,
    collect_lists: bool,
    on_progress: Option<&F>,
) -> Result<WalkResult, String>
where
    F: Fn(FolderScanSummary) + Sync,
{
    if !root.exists() {
        return Err("Đường dẫn nguồn không tồn tại.".to_string());
    }

    if root.is_file() {
        let size = fs::metadata(root).map(|m| m.len()).unwrap_or(0);
        let kind = classify_path(root);
        let summary = FolderScanSummary {
            is_file: true,
            total_files: 1,
            total_bytes: size,
            image_count: u64::from(kind == MediaKind::Image),
            video_count: u64::from(kind == MediaKind::Video),
            other_count: u64::from(kind == MediaKind::Other),
        };
        return Ok(WalkResult {
            summary,
            images_and_other_rel: Vec::new(),
            videos_rel: Vec::new(),
        });
    }

    if !root.is_dir() {
        return Err("Đường dẫn nguồn không phải tệp hoặc thư mục hợp lệ.".to_string());
    }

    let counters = AtomicScanCounters::new();
    let (mut images_and_other_rel, mut videos_rel) =
        scan_dir_parallel(root, root, collect_lists, &counters, on_progress);

    if collect_lists {
        images_and_other_rel.sort();
        videos_rel.sort();
    }

    Ok(WalkResult {
        summary: counters.snapshot(),
        images_and_other_rel,
        videos_rel,
    })
}

/// Scans a local folder OR single file on a blocking worker thread.
/// Emits throttled `"scan-progress"` events when `item_id` is supplied.
pub async fn scan_local_folder(
    app: Option<AppHandle>,
    path: String,
    item_id: Option<String>,
) -> Result<FolderScanSummary, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Đường dẫn nguồn không được để trống.".to_string());
    }

    tokio::task::spawn_blocking(move || {
        let root = Path::new(&trimmed);
        let emitter = app.zip(item_id);
        let callback = |summary: FolderScanSummary| {
            if let Some((ref app_handle, ref id)) = emitter {
                let _ = app_handle.emit(
                    "scan-progress",
                    &ScanProgress {
                        item_id: id.clone(),
                        summary,
                    },
                );
            }
        };
        let cb_opt: Option<&(dyn Fn(FolderScanSummary) + Sync)> = if emitter.is_some() {
            Some(&callback)
        } else {
            None
        };
        // Avoid trait object overhead by passing generic closure directly
        if cb_opt.is_some() {
            walk_path_sync(root, false, Some(&callback)).map(|res| res.summary)
        } else {
            let noop = |_: FolderScanSummary| {};
            walk_path_sync(root, false, Option::<&_>::None.or(Some(&noop)).filter(|_| false))
                .map(|res| res.summary)
        }
    })
    .await
    .map_err(|err| format!("Lỗi tác vụ quét đường dẫn: {err}"))?
}

/// RAII container holding temporary `--files-from` paths for Smart Mixed Mode.
/// Automatically deletes both temp files when dropped (finish, error, or cancel).
pub struct MixedBatchFiles {
    pub images_file: Option<PathBuf>,
    pub images_count: usize,
    pub videos_file: Option<PathBuf>,
    pub videos_count: usize,
}

impl Drop for MixedBatchFiles {
    fn drop(&mut self) {
        if let Some(ref p) = self.images_file {
            let _ = fs::remove_file(p);
        }
        if let Some(ref p) = self.videos_file {
            let _ = fs::remove_file(p);
        }
    }
}

/// Prepares temporary `--files-from` manifest files in `std::env::temp_dir()`:
/// - Batch 1 (`m26_images_<id>.txt`): images + unknown/other files
/// - Batch 2 (`m26_videos_<id>.txt`): videos
pub async fn prepare_mixed_batches(
    local_root: String,
    job_tag: String,
) -> Result<MixedBatchFiles, String> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(local_root.trim());
        let noop = |_: FolderScanSummary| {};
        let walked = walk_path_sync(root, true, Option::<&fn(FolderScanSummary)>::None.or(None::<&_>).or({ let _ = &noop; None }))?;

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let safe_tag: String = job_tag
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let unique_id = format!("{}_{}_{}", std::process::id(), safe_tag, stamp);
        let temp_dir = std::env::temp_dir();

        let mut guard = MixedBatchFiles {
            images_file: None,
            images_count: walked.images_and_other_rel.len(),
            videos_file: None,
            videos_count: walked.videos_rel.len(),
        };

        if !walked.images_and_other_rel.is_empty() {
            let img_path = temp_dir.join(format!("m26_images_{unique_id}.txt"));
            let content = walked.images_and_other_rel.join("\n");
            fs::write(&img_path, content.as_bytes()).map_err(|err| {
                format!(
                    "Không thể tạo tệp danh sách ảnh tạm thời ({}): {err}",
                    img_path.display()
                )
            })?;
            guard.images_file = Some(img_path);
        }

        if !walked.videos_rel.is_empty() {
            let vid_path = temp_dir.join(format!("m26_videos_{unique_id}.txt"));
            let content = walked.videos_rel.join("\n");
            fs::write(&vid_path, content.as_bytes()).map_err(|err| {
                format!(
                    "Không thể tạo tệp danh sách video tạm thời ({}): {err}",
                    vid_path.display()
                )
            })?;
            guard.videos_file = Some(vid_path);
        }

        Ok(guard)
    })
    .await
    .map_err(|err| format!("Lỗi khi phân tách tệp Hỗn hợp: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_and_splits_mixed_folder_with_raii_cleanup() {
        let mut root = std::env::temp_dir();
        root.push(format!("m26_scanner_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        let raw_sub = root.join("Day1").join("RAW");
        let vid_sub = root.join("Day1").join("Clips");
        fs::create_dir_all(&raw_sub).unwrap();
        fs::create_dir_all(&vid_sub).unwrap();

        fs::write(raw_sub.join("DSC001.ARW"), vec![0u8; 1024]).unwrap();
        fs::write(raw_sub.join("DSC001.xmp"), vec![0u8; 128]).unwrap();
        fs::write(root.join("notes.pdf"), vec![0u8; 256]).unwrap();
        fs::write(vid_sub.join("CLIP01.MP4"), vec![0u8; 4096]).unwrap();

        let walked = walk_path_sync::<fn(FolderScanSummary)>(&root, true, None)
            .expect("walk test folder");
        assert!(!walked.summary.is_file);
        assert_eq!(walked.summary.total_files, 4);
        assert_eq!(walked.summary.total_bytes, 1024 + 128 + 256 + 4096);
        assert_eq!(walked.summary.image_count, 2); // ARW + xmp
        assert_eq!(walked.summary.video_count, 1); // MP4
        assert_eq!(walked.summary.other_count, 1); // pdf

        assert_eq!(
            walked.images_and_other_rel,
            vec!["Day1/RAW/DSC001.ARW", "Day1/RAW/DSC001.xmp", "notes.pdf"]
        );
        assert_eq!(walked.videos_rel, vec!["Day1/Clips/CLIP01.MP4"]);

        // Single-file scan test
        let single_vid =
            walk_path_sync::<fn(FolderScanSummary)>(&vid_sub.join("CLIP01.MP4"), false, None)
                .expect("scan single file");
        assert!(single_vid.summary.is_file);
        assert_eq!(single_vid.summary.total_files, 1);
        assert_eq!(single_vid.summary.video_count, 1);
        assert_eq!(single_vid.summary.total_bytes, 4096);

        // Test temp file creation and automatic Drop deletion
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let (img_tmp, vid_tmp) = rt.block_on(async {
            let batches =
                prepare_mixed_batches(root.to_string_lossy().into_owned(), "job1".into())
                    .await
                    .expect("prepare batches");
            let img_p = batches.images_file.clone().expect("images temp exists");
            let vid_p = batches.videos_file.clone().expect("videos temp exists");
            assert!(img_p.is_file());
            assert!(vid_p.is_file());
            (img_p, vid_p)
        });

        assert!(!img_tmp.exists(), "images temp file must be deleted on drop");
        assert!(!vid_tmp.exists(), "videos temp file must be deleted on drop");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scans_large_directory_tree_quickly() {
        let mut root = std::env::temp_dir();
        root.push(format!("m26_scanner_bench_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        for d in 0..10 {
            let sub = root.join(format!("Album_{d:02}"));
            fs::create_dir_all(&sub).unwrap();
            for f in 0..50 {
                let ext = if f % 5 == 0 { "mp4" } else { "arw" };
                fs::write(sub.join(format!("FILE_{f:04}.{ext}")), b"12345678").unwrap();
            }
        }

        let start = Instant::now();
        let res = walk_path_sync::<fn(FolderScanSummary)>(&root, false, None)
            .expect("parallel scan 500 files");
        let elapsed = start.elapsed();

        assert_eq!(res.summary.total_files, 500);
        assert_eq!(res.summary.video_count, 100);
        assert_eq!(res.summary.image_count, 400);
        assert_eq!(res.summary.total_bytes, 500 * 8);
        println!("Scanned 500 files across 10 folders in {:?}", elapsed);

        let _ = fs::remove_dir_all(&root);
    }
}
