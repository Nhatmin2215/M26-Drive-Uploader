use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{oneshot, watch, Mutex};

use crate::models::{
    CompletedFile, DetectedClientSecret, Preset, QueueJobInput, QueueJobUpdate, RcloneStatus,
    UploadFinished, UploadProgress,
};
use crate::parser::{parse_completed_file_line, parse_rclone_line};
use crate::scanner::{classify_path, prepare_mixed_batches, MediaKind};
use crate::storage;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct ActiveUploadHandle {
    pub run_id: u64,
    pub cancel_tx: watch::Sender<bool>,
    pub done_rx: watch::Receiver<bool>,
}

pub struct ActiveOnboardingHandle {
    pub job_id: u64,
    #[allow(dead_code)]
    pub pid: Option<u32>,
    pub cancel_tx: Option<oneshot::Sender<()>>,
    pub done_rx: watch::Receiver<bool>,
}

#[derive(Default)]
pub struct AppStateInner {
    pub next_job_id: u64,
    pub active_upload: Option<ActiveUploadHandle>,
    pub active_onboarding: Option<ActiveOnboardingHandle>,
    pub folder_cache: HashMap<String, Vec<String>>,
}

#[derive(Clone, Default)]
pub struct AppState {
    pub inner: Arc<Mutex<AppStateInner>>,
    pub storage_lock: Arc<Mutex<()>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(AppStateInner::default())),
            storage_lock: Arc::new(Mutex::new(())),
        }
    }

    /// Non-blocking cancellation trigger used during synchronous window/app exit hooks.
    pub fn abort_active_sync(&self) {
        if let Ok(mut guard) = self.inner.try_lock() {
            if let Some(active) = guard.active_upload.as_ref() {
                let _ = active.cancel_tx.send(true);
            }
            if let Some(onboarding) = guard.active_onboarding.as_mut() {
                if let Some(tx) = onboarding.cancel_tx.take() {
                    let _ = tx.send(());
                }
            }
        }
    }
}

/// Creates a `tokio::process::Command` configured to hide console windows on Windows.
fn build_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Sanitizes and validates a remote name (replaces spaces with `_`, strips invalid chars).
fn validate_remote_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches(':').trim();
    let sanitized: String = trimmed
        .chars()
        .map(|c| if c.is_whitespace() { '_' } else { c })
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let clean = sanitized.trim_start_matches('-').to_string();
    if clean.is_empty() {
        return Err("Tên gợi nhớ (Remote) không được để trống.".to_string());
    }
    Ok(clean)
}

#[derive(serde::Deserialize)]
struct GoogleOAuthBlock {
    client_id: Option<String>,
    client_secret: Option<String>,
}

#[derive(serde::Deserialize)]
struct GoogleClientSecretFile {
    installed: Option<GoogleOAuthBlock>,
    web: Option<GoogleOAuthBlock>,
}

fn parse_client_secret_file(path: &Path) -> Option<DetectedClientSecret> {
    let filename = path.file_name()?.to_string_lossy().into_owned();
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: GoogleClientSecretFile = serde_json::from_str(&raw).ok()?;
    let block = parsed.installed.or(parsed.web)?;
    let client_id = block.client_id?.trim().to_string();
    let client_secret = block.client_secret?.trim().to_string();
    if client_id.is_empty() || client_secret.is_empty() {
        return None;
    }
    Some(DetectedClientSecret {
        filename,
        client_id,
        client_secret,
    })
}

fn detect_client_secret_in_dir(dir: &Path) -> Option<DetectedClientSecret> {
    // 1. Exact `client_secret.json` first
    let exact = dir.join("client_secret.json");
    if exact.is_file() {
        if let Some(found) = parse_client_secret_file(&exact) {
            return Some(found);
        }
    }

    // 2. Any `client_secret_*.json` next (sorted deterministically)
    let entries = std::fs::read_dir(dir).ok()?;
    let mut candidates: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| {
                        let lower = name.to_ascii_lowercase();
                        lower.starts_with("client_secret_") && lower.ends_with(".json")
                    })
        })
        .collect();
    candidates.sort();

    for path in candidates {
        if let Some(found) = parse_client_secret_file(&path) {
            return Some(found);
        }
    }

    None
}

/// Scans next to the current executable (and parent of `.app` bundle on macOS) for a local
/// `client_secret.json` or `client_secret_*.json` file. Never logs or persists secrets.
pub fn detect_local_client_secret() -> Option<DetectedClientSecret> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))?;

    if let Some(found) = detect_client_secret_in_dir(&exe_dir) {
        return Some(found);
    }

    // macOS `.app/Contents/MacOS` -> also check the parent directory of the `.app` bundle
    let is_macos_bundle = exe_dir
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n == "MacOS")
        && exe_dir
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .is_some_and(|n| n == "Contents");

    if is_macos_bundle {
        if let Some(app_parent) = exe_dir
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
        {
            if let Some(found) = detect_client_secret_in_dir(app_parent) {
                return Some(found);
            }
        }
    }

    None
}

fn normalize_remote_path(raw: &str) -> String {
    raw.trim()
        .replace('\\', "/")
        .split('/')
        .map(str::trim)
        .filter(|seg| !seg.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

/// Resolves the `rclone` executable path following the required priority:
/// 1. User-configured custom path (if provided and exists).
/// 2. Bundled sidecar binary next to the current executable.
/// 3. Fallback to `"rclone"` in system `PATH`.
pub fn resolve_rclone_binary(custom_path: Option<&str>) -> String {
    if let Some(path) = custom_path.map(str::trim).filter(|p| !p.is_empty()) {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return candidate.to_string_lossy().into_owned();
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let sidecar_name = if cfg!(target_os = "windows") {
                "rclone.exe"
            } else {
                "rclone"
            };
            let sidecar_path = exe_dir.join(sidecar_name);
            if sidecar_path.is_file() {
                return sidecar_path.to_string_lossy().into_owned();
            }
        }
    }

    "rclone".to_string()
}

/// Checks if `rclone` is available and returns its parsed version and resolved path.
pub async fn check_status(custom_path: Option<String>) -> RcloneStatus {
    let resolved = resolve_rclone_binary(custom_path.as_deref());

    let output = build_command(&resolved).arg("--version").output().await;

    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let first_line = stdout.lines().next().unwrap_or("").trim();
            let version = if first_line.is_empty() {
                None
            } else {
                Some(
                    first_line
                        .strip_prefix("rclone ")
                        .unwrap_or(first_line)
                        .trim()
                        .to_string(),
                )
            };

            RcloneStatus {
                installed: true,
                version,
                resolved_path: Some(resolved),
            }
        }
        _ => RcloneStatus {
            installed: false,
            version: None,
            resolved_path: None,
        },
    }
}

/// Lists configured remote names via `rclone listremotes`.
pub async fn list_remotes(custom_path: Option<&str>) -> Result<Vec<String>, String> {
    let resolved = resolve_rclone_binary(custom_path);

    let output = build_command(&resolved)
        .arg("listremotes")
        .output()
        .await
        .map_err(|err| format!("Không thể khởi chạy rclone: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            format!("rclone thoát với mã {}", output.status)
        } else {
            stderr
        };
        return Err(format!("Không thể lấy danh sách remote: {detail}"));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let remotes = stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| line.trim_end_matches(':').to_string())
        .collect();

    Ok(remotes)
}

/// Creates a new Google Drive remote via `rclone config create`.
/// - Quick Login (`client_id` & `client_secret` are `None`): `rclone config create <name> drive scope drive`
/// - Advanced BYO-CID: `rclone config create <name> drive client_id <id> client_secret <secret> scope drive`
pub async fn create_drive_remote(
    state: &AppState,
    custom_path: Option<&str>,
    remote_name: String,
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Result<(), String> {
    let clean_name = validate_remote_name(&remote_name)?;
    let clean_id = client_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let clean_secret = client_secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if clean_id.is_some() != clean_secret.is_some() {
        return Err(
            "Vui lòng nhập đầy đủ cả Google Client ID và Client Secret (hoặc dùng tab Đăng nhập nhanh)."
                .to_string(),
        );
    }

    let (job_id, mut cancel_rx, done_tx) = {
        let mut guard = state.inner.lock().await;
        if guard.active_onboarding.is_some() {
            return Err(
                "Đang có phiên kết nối Google Drive khác đang chờ xác nhận.".to_string(),
            );
        }
        guard.next_job_id += 1;
        let job_id = guard.next_job_id;
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        let (done_tx, done_rx) = watch::channel(false);
        guard.active_onboarding = Some(ActiveOnboardingHandle {
            job_id,
            pid: None,
            cancel_tx: Some(cancel_tx),
            done_rx,
        });
        (job_id, cancel_rx, done_tx)
    };

    let resolved = resolve_rclone_binary(custom_path);
    let mut cmd = build_command(&resolved);
    cmd.args(["config", "create", &clean_name, "drive"]);
    if let (Some(id), Some(secret)) = (&clean_id, &clean_secret) {
        cmd.args(["client_id", id, "client_secret", secret]);
    }
    cmd.args(["scope", "drive"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            let mut guard = state.inner.lock().await;
            if guard
                .active_onboarding
                .as_ref()
                .is_some_and(|h| h.job_id == job_id)
            {
                guard.active_onboarding = None;
            }
            let _ = done_tx.send(true);
            return Err(format!("Không thể khởi chạy rclone để kết nối: {err}"));
        }
    };

    {
        let mut guard = state.inner.lock().await;
        if let Some(active) = guard.active_onboarding.as_mut() {
            if active.job_id == job_id {
                active.pid = child.id();
            }
        }
    }

    let stderr_handle = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut buf = String::new();
            let _ = stderr.read_to_string(&mut buf).await;
            buf
        })
    });

    let (wait_result, was_cancelled) = tokio::select! {
        res = child.wait() => (res, false),
        _ = &mut cancel_rx => {
            let _ = child.kill().await;
            let res = child.wait().await;
            (res, true)
        }
    };

    let stderr_text = match stderr_handle {
        Some(h) => h.await.unwrap_or_default(),
        None => String::new(),
    };

    {
        let mut guard = state.inner.lock().await;
        if guard
            .active_onboarding
            .as_ref()
            .is_some_and(|h| h.job_id == job_id)
        {
            guard.active_onboarding = None;
        }
    }
    let _ = done_tx.send(true);

    if was_cancelled {
        return Err("Đã hủy quá trình kết nối Google Drive.".to_string());
    }

    match wait_result {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => {
            let mut redacted = stderr_text;
            if let Some(ref secret) = clean_secret {
                redacted = redacted.replace(secret, "[REDACTED]");
            }
            if let Some(ref id) = clean_id {
                redacted = redacted.replace(id, "[CLIENT_ID]");
            }
            let last_line = redacted
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim();

            if last_line.is_empty() {
                Err(format!(
                    "Kết nối Google Drive thất bại (mã thoát {}).",
                    status
                        .code()
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "unknown".to_string())
                ))
            } else {
                Err(format!("Kết nối Google Drive thất bại: {last_line}"))
            }
        }
        Err(err) => Err(format!("Lỗi khi chờ xác thực Google Drive: {err}")),
    }
}

/// Refreshes an expired OAuth token via `rclone config reconnect <name>:` without re-entering Client ID/Secret.
/// Tracked in `AppState.active_onboarding` so `cancel_onboarding` can abort it cleanly.
pub async fn reconnect_remote(
    state: &AppState,
    custom_path: Option<&str>,
    remote_name: String,
) -> Result<(), String> {
    let clean_name = validate_remote_name(&remote_name)?;

    let (job_id, mut cancel_rx, done_tx) = {
        let mut guard = state.inner.lock().await;
        if guard.active_onboarding.is_some() {
            return Err(
                "Đang có phiên xác thực Google Drive khác đang chờ trên trình duyệt.".to_string(),
            );
        }
        guard.next_job_id += 1;
        let job_id = guard.next_job_id;
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        let (done_tx, done_rx) = watch::channel(false);
        guard.active_onboarding = Some(ActiveOnboardingHandle {
            job_id,
            pid: None,
            cancel_tx: Some(cancel_tx),
            done_rx,
        });
        (job_id, cancel_rx, done_tx)
    };

    let resolved = resolve_rclone_binary(custom_path);
    let target = format!("{clean_name}:");
    let mut cmd = build_command(&resolved);
    cmd.args(["config", "reconnect", &target])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            let mut guard = state.inner.lock().await;
            if guard
                .active_onboarding
                .as_ref()
                .is_some_and(|h| h.job_id == job_id)
            {
                guard.active_onboarding = None;
            }
            let _ = done_tx.send(true);
            return Err(format!("Không thể khởi chạy rclone để đăng nhập lại: {err}"));
        }
    };

    {
        let mut guard = state.inner.lock().await;
        if let Some(active) = guard.active_onboarding.as_mut() {
            if active.job_id == job_id {
                active.pid = child.id();
            }
        }
    }

    let stderr_handle = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut buf = String::new();
            let _ = stderr.read_to_string(&mut buf).await;
            buf
        })
    });

    let (wait_result, was_cancelled) = tokio::select! {
        res = child.wait() => (res, false),
        _ = &mut cancel_rx => {
            let _ = child.kill().await;
            let res = child.wait().await;
            (res, true)
        }
    };

    let stderr_text = match stderr_handle {
        Some(h) => h.await.unwrap_or_default(),
        None => String::new(),
    };

    {
        let mut guard = state.inner.lock().await;
        if guard
            .active_onboarding
            .as_ref()
            .is_some_and(|h| h.job_id == job_id)
        {
            guard.active_onboarding = None;
        }
    }
    let _ = done_tx.send(true);

    if was_cancelled {
        return Err("Đã hủy quá trình đăng nhập lại Google Drive.".to_string());
    }

    match wait_result {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => {
            let last_line = stderr_text
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim();

            if last_line.is_empty() {
                Err(format!(
                    "Đăng nhập lại thất bại (mã thoát {}).",
                    status
                        .code()
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "unknown".to_string())
                ))
            } else {
                Err(format!("Đăng nhập lại thất bại: {last_line}"))
            }
        }
        Err(err) => Err(format!("Lỗi khi chờ đăng nhập lại Google Drive: {err}")),
    }
}

/// Aborts an in-progress `rclone config create` onboarding process cleanly.
pub async fn cancel_onboarding(state: &AppState) -> Result<(), String> {
    let (cancel_tx, mut done_rx) = {
        let mut guard = state.inner.lock().await;
        match guard.active_onboarding.as_mut() {
            Some(active) => (active.cancel_tx.take(), active.done_rx.clone()),
            None => return Ok(()),
        }
    };

    if let Some(tx) = cancel_tx {
        let _ = tx.send(());
    }

    let _ = tokio::time::timeout(
        Duration::from_secs(5),
        done_rx.wait_for(|is_done| *is_done),
    )
    .await;

    Ok(())
}

/// Deletes a configured remote via `rclone config delete <name>` and clears its cached folders.
pub async fn delete_remote(
    state: &AppState,
    custom_path: Option<&str>,
    remote_name: String,
) -> Result<(), String> {
    let clean_name = validate_remote_name(&remote_name)?;
    let resolved = resolve_rclone_binary(custom_path);

    let output = build_command(&resolved)
        .args(["config", "delete", &clean_name])
        .output()
        .await
        .map_err(|err| format!("Không thể khởi chạy rclone: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            format!("rclone thoát với mã {}", output.status)
        } else {
            stderr
        };
        return Err(format!("Không thể xóa tài khoản '{clean_name}': {detail}"));
    }

    let prefix = format!("{clean_name}:");
    let mut guard = state.inner.lock().await;
    guard.folder_cache.retain(|k, _| !k.starts_with(&prefix));

    Ok(())
}

/// Lists subfolders under `<remote_name>:<path>` via `rclone lsf --dirs-only --format p --drive-skip-gdocs --tpslimit 10`.
/// Uses in-memory cache in `AppState` unless `force_refresh` is true.
/// Returns `"DIR_NOT_FOUND"` when the target directory does not exist on Google Drive.
pub async fn list_remote_folders(
    state: &AppState,
    custom_path: Option<&str>,
    remote_name: String,
    path: String,
    force_refresh: bool,
) -> Result<Vec<String>, String> {
    let clean_remote = validate_remote_name(&remote_name)?;
    let clean_path = normalize_remote_path(&path);
    let target = format!("{clean_remote}:{clean_path}");

    if !force_refresh {
        let guard = state.inner.lock().await;
        if let Some(cached) = guard.folder_cache.get(&target) {
            return Ok(cached.clone());
        }
    }

    let resolved = resolve_rclone_binary(custom_path);

    let output = build_command(&resolved)
        .args([
            "lsf",
            &target,
            "--dirs-only",
            "--format",
            "p",
            "--drive-skip-gdocs",
            "--tpslimit",
            "10",
        ])
        .output()
        .await
        .map_err(|err| format!("Không thể khởi chạy rclone: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.to_ascii_lowercase().contains("directory not found") {
            return Err("DIR_NOT_FOUND".to_string());
        }
        let detail = if stderr.is_empty() {
            format!("rclone thoát với mã {}", output.status)
        } else {
            stderr
        };
        return Err(format!("Không thể duyệt thư mục trên Drive: {detail}"));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut folders: Vec<String> = stdout
        .lines()
        .map(str::trim)
        .map(|line| line.trim_end_matches('/'))
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect();

    folders.sort_by_key(|name| name.to_lowercase());

    {
        let mut guard = state.inner.lock().await;
        guard.folder_cache.insert(target, folders.clone());
    }

    Ok(folders)
}

/// Creates a directory on Google Drive via `rclone mkdir <remote_name>:<path>` and invalidates affected cache entries.
pub async fn create_remote_folder(
    state: &AppState,
    custom_path: Option<&str>,
    remote_name: String,
    path: String,
) -> Result<(), String> {
    let clean_remote = validate_remote_name(&remote_name)?;
    let clean_path = normalize_remote_path(&path);
    if clean_path.is_empty() {
        return Err("Tên thư mục mới không được để trống.".to_string());
    }

    let target = format!("{clean_remote}:{clean_path}");
    let resolved = resolve_rclone_binary(custom_path);

    let output = build_command(&resolved)
        .args(["mkdir", &target])
        .output()
        .await
        .map_err(|err| format!("Không thể khởi chạy rclone: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            format!("rclone thoát với mã {}", output.status)
        } else {
            stderr
        };
        return Err(format!("Không thể tạo thư mục trên Drive: {detail}"));
    }

    // Invalidate parent and target path cache entries (plus intermediate parents if nested mkdir)
    {
        let mut guard = state.inner.lock().await;
        guard.folder_cache.remove(&target);
        guard.folder_cache.remove(&format!("{clean_remote}:"));
        let parts: Vec<&str> = clean_path.split('/').collect();
        for idx in 1..parts.len() {
            let parent_key = format!("{clean_remote}:{}", parts[..idx].join("/"));
            guard.folder_cache.remove(&parent_key);
        }
    }

    Ok(())
}

fn clamp_transfers(transfers: Option<u32>, preset: Preset) -> u32 {
    match transfers {
        Some(n) => n.clamp(2, 8),
        None => match preset {
            Preset::Videos => 3,
            Preset::Images | Preset::Mixed => 8,
        },
    }
}

fn batch_preset_args(preset: Preset, transfers_override: Option<u32>) -> Vec<String> {
    let transfers = clamp_transfers(transfers_override, preset);
    let checkers = transfers.max(4);
    let (chunk_size, upload_cutoff) = match preset {
        Preset::Videos => ("64M", "64M"),
        Preset::Images | Preset::Mixed => ("16M", "16M"),
    };

    vec![
        "--transfers".to_string(),
        transfers.to_string(),
        "--checkers".to_string(),
        checkers.to_string(),
        "--drive-chunk-size".to_string(),
        chunk_size.to_string(),
        "--drive-upload-cutoff".to_string(),
        upload_cutoff.to_string(),
    ]
}

enum BatchOutcome {
    Completed {
        transferred_bytes: u64,
        exit_code: Option<i32>,
    },
    Cancelled {
        transferred_bytes: u64,
        exit_code: Option<i32>,
    },
    Failed {
        transferred_bytes: u64,
        exit_code: Option<i32>,
        message: String,
        limit_reached: bool,
        auth_expired: bool,
    },
}

fn sanitize_bwlimit(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("off") {
        return None;
    }
    let clean: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == ':')
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_rclone_batch(
    app: &AppHandle,
    state: &AppState,
    resolved_rclone: &str,
    job_id: &str,
    local_path: &str,
    destination: &str,
    batch_preset: Preset,
    transfers_override: Option<u32>,
    bwlimit: Option<&str>,
    files_from: Option<&Path>,
    sub_phase: Option<String>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> BatchOutcome {
    if *cancel_rx.borrow() {
        return BatchOutcome::Cancelled {
            transferred_bytes: 0,
            exit_code: None,
        };
    }

    let mut cmd = build_command(resolved_rclone);
    cmd.arg("copy")
        .arg(local_path)
        .arg(destination)
        .args(batch_preset_args(batch_preset, transfers_override));

    if let Some(limit) = sanitize_bwlimit(bwlimit) {
        cmd.args(["--bwlimit", &limit]);
    }

    if let Some(manifest) = files_from {
        cmd.arg("--files-from-raw").arg(manifest);
    }

    // Mandatory Google Drive safety & JSON telemetry flags
    cmd.args([
        "--drive-stop-on-upload-limit",
        "--tpslimit",
        "3",
        "--tpslimit-burst",
        "10",
        "--use-json-log",
        "--stats",
        "500ms",
        "--log-level",
        "INFO",
        "--stats-log-level",
        "INFO",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            return BatchOutcome::Failed {
                transferred_bytes: 0,
                exit_code: None,
                message: format!("Không thể khởi chạy rclone: {err}"),
                limit_reached: false,
                auth_expired: false,
            };
        }
    };

    let stderr = match child.stderr.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return BatchOutcome::Failed {
                transferred_bytes: 0,
                exit_code: None,
                message: "Không thể đọc luồng log (stderr) từ rclone.".to_string(),
                limit_reached: false,
                auth_expired: false,
            };
        }
    };

    let app_for_stderr = app.clone();
    let job_id_owned = job_id.to_string();
    let sub_phase_owned = sub_phase.clone();

    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut latest_progress = UploadProgress {
            job_id: Some(job_id_owned.clone()),
            sub_phase: sub_phase_owned.clone(),
            ..Default::default()
        };
        let mut saw_limit = false;
        let mut saw_auth_expired = false;
        let mut last_error: Option<String> = None;

        while let Ok(Some(line)) = lines.next_line().await {
            if let Some((file_name, file_size)) = parse_completed_file_line(&line) {
                let _ = app_for_stderr.emit(
                    "upload-file-completed",
                    &CompletedFile {
                        job_id: job_id_owned.clone(),
                        name: file_name,
                        size_bytes: file_size,
                    },
                );
            }

            if let Some(mut parsed) = parse_rclone_line(&line, Some(&latest_progress)) {
                parsed.job_id = Some(job_id_owned.clone());
                parsed.sub_phase = sub_phase_owned.clone();

                if parsed.limit_reached {
                    if !saw_limit {
                        let _ = app_for_stderr.emit(
                            "quota-limit",
                            parsed.warning_or_error.as_deref().unwrap_or(
                                "Google Drive đã chạm ngưỡng 750GB/ngày, vui lòng đợi 24h.",
                            ),
                        );
                    }
                    saw_limit = true;
                }
                if parsed.auth_expired {
                    if !saw_auth_expired {
                        let _ = app_for_stderr.emit(
                            "auth-expired",
                            parsed.warning_or_error.as_deref().unwrap_or(
                                "Phiên đăng nhập Google đã hết hạn sau 7 ngày.",
                            ),
                        );
                    }
                    saw_auth_expired = true;
                }
                if let Some(ref msg) = parsed.warning_or_error {
                    storage::append_session_log(
                        &app_for_stderr,
                        if parsed.limit_reached || parsed.auth_expired {
                            "error"
                        } else {
                            "warn"
                        },
                        msg,
                    );
                    last_error = Some(msg.clone());
                }

                let _ = app_for_stderr.emit("upload-progress", &parsed);

                latest_progress = parsed;
                latest_progress.warning_or_error = None;
            }
        }

        (latest_progress.bytes, saw_limit, saw_auth_expired, last_error)
    });

    let (wait_result, was_cancelled) = tokio::select! {
        res = child.wait() => (res, *cancel_rx.borrow()),
        _ = async {
            while !*cancel_rx.borrow() {
                if cancel_rx.changed().await.is_err() {
                    std::future::pending::<()>().await;
                }
            }
        } => {
            let _ = child.kill().await;
            let res = child.wait().await;
            (res, true)
        }
    };

    let (transferred_bytes, limit_reached, auth_expired, last_error) =
        stderr_task.await.unwrap_or((0, false, false, None));

    // Persist transferred bytes into rolling 24h quota history
    if transferred_bytes > 0 {
        let _lock = state.storage_lock.lock().await;
        if let Ok(quota) = storage::record_uploaded_bytes(app, transferred_bytes) {
            let _ = app.emit("quota-updated", &quota);
        }
    }

    if was_cancelled {
        return BatchOutcome::Cancelled {
            transferred_bytes,
            exit_code: wait_result.ok().and_then(|s| s.code()),
        };
    }

    match wait_result {
        Ok(status) if status.success() => {
            // Clear cached remote folder listings so newly uploaded folders appear immediately in Browse modal
            {
                let mut guard = state.inner.lock().await;
                guard.folder_cache.clear();
            }
            BatchOutcome::Completed {
                transferred_bytes,
                exit_code: status.code(),
            }
        }
        Ok(status) => {
            let fallback = format!(
                "Tiến trình rclone kết thúc với lỗi (mã {}).",
                status
                    .code()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "unknown".to_string())
            );
            BatchOutcome::Failed {
                transferred_bytes,
                exit_code: status.code(),
                message: last_error.unwrap_or(fallback),
                limit_reached,
                auth_expired,
            }
        }
        Err(err) => BatchOutcome::Failed {
            transferred_bytes,
            exit_code: None,
            message: format!("Lỗi khi theo dõi tiến trình rclone: {err}"),
            limit_reached,
            auth_expired,
        },
    }
}

fn emit_job_update(
    app: &AppHandle,
    job_id: &str,
    status: &str,
    sub_phase: Option<String>,
    message: Option<String>,
    uploaded_bytes: u64,
) {
    let _ = app.emit(
        "queue-job-updated",
        &QueueJobUpdate {
            job_id: job_id.to_string(),
            status: status.to_string(),
            sub_phase,
            message,
            uploaded_bytes,
        },
    );
}

/// Orchestrates sequential upload across a queue of folders/files (supporting `images`, `videos`, and Smart `mixed` split).
pub async fn start_queue_upload(
    app: AppHandle,
    state: &AppState,
    custom_path: Option<String>,
    jobs: Vec<QueueJobInput>,
    remote_name: String,
    preset: Preset,
    transfers: Option<u32>,
    bwlimit: Option<String>,
) -> Result<(), String> {
    if jobs.is_empty() {
        return Err("Hàng đợi tải lên đang trống. Vui lòng thêm ít nhất một thư mục.".to_string());
    }

    let clean_remote = validate_remote_name(&remote_name)?;

    let mut guard = state.inner.lock().await;
    if guard.active_upload.is_some() {
        return Err(
            "Đang có tiến trình tải lên hoạt động. Vui lòng dừng tiến trình hiện tại trước."
                .to_string(),
        );
    }

    guard.next_job_id += 1;
    let run_id = guard.next_job_id;
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    let (done_tx, done_rx) = watch::channel(false);

    guard.active_upload = Some(ActiveUploadHandle {
        run_id,
        cancel_tx,
        done_rx,
    });
    drop(guard);

    let resolved_rclone = resolve_rclone_binary(custom_path.as_deref());
    let state_clone = state.clone();

    tokio::spawn(async move {
        let mut any_error = false;
        let mut any_cancelled = false;
        let mut saw_limit = false;
        let mut saw_auth_expired = false;
        let mut last_error_msg: Option<String> = None;
        let mut last_exit_code: Option<i32> = None;

        for job in jobs {
            if *cancel_rx.borrow() {
                any_cancelled = true;
                emit_job_update(
                    &app,
                    &job.id,
                    "stopped",
                    None,
                    Some("Đã dừng theo yêu cầu.".to_string()),
                    0,
                );
                continue;
            }

            if saw_limit || saw_auth_expired {
                emit_job_update(
                    &app,
                    &job.id,
                    "stopped",
                    None,
                    Some(
                        "Tạm dừng các mục còn lại do chạm hạn mức Google hoặc hết phiên đăng nhập."
                            .to_string(),
                    ),
                    0,
                );
                continue;
            }

            let trimmed_local = job.local_path.trim().to_string();
            let src_path = Path::new(&trimmed_local);
            if trimmed_local.is_empty() || !src_path.exists() || (!src_path.is_dir() && !src_path.is_file()) {
                any_error = true;
                let msg = format!("Đường dẫn nguồn không hợp lệ: '{trimmed_local}'");
                last_error_msg = Some(msg.clone());
                emit_job_update(&app, &job.id, "error", None, Some(msg), 0);
                continue;
            }

            let clean_folder = normalize_remote_path(&job.remote_folder);
            let destination = if clean_folder.is_empty() {
                format!("{clean_remote}:")
            } else {
                format!("{clean_remote}:{clean_folder}")
            };

            // Single-file upload: copy directly without `--files-from` temp files
            if src_path.is_file() {
                let (effective_preset, phase_label) = match preset {
                    Preset::Mixed => match classify_path(src_path) {
                        MediaKind::Video => (Preset::Videos, Some("Tệp Video".to_string())),
                        MediaKind::Image => (Preset::Images, Some("Tệp Ảnh".to_string())),
                        MediaKind::Other => (Preset::Images, None),
                    },
                    other => (other, None),
                };

                emit_job_update(&app, &job.id, "running", phase_label.clone(), None, 0);
                match run_rclone_batch(
                    &app,
                    &state_clone,
                    &resolved_rclone,
                    &job.id,
                    &trimmed_local,
                    &destination,
                    effective_preset,
                    transfers,
                    bwlimit.as_deref(),
                    None,
                    phase_label,
                    &mut cancel_rx,
                )
                .await
                {
                    BatchOutcome::Completed {
                        transferred_bytes,
                        exit_code,
                    } => {
                        last_exit_code = exit_code;
                        emit_job_update(&app, &job.id, "done", None, None, transferred_bytes);
                    }
                    BatchOutcome::Cancelled {
                        transferred_bytes,
                        exit_code,
                    } => {
                        any_cancelled = true;
                        last_exit_code = exit_code;
                        emit_job_update(
                            &app,
                            &job.id,
                            "stopped",
                            None,
                            Some("Đã dừng tải lên.".to_string()),
                            transferred_bytes,
                        );
                    }
                    BatchOutcome::Failed {
                        transferred_bytes,
                        exit_code,
                        message,
                        limit_reached,
                        auth_expired,
                    } => {
                        any_error = true;
                        saw_limit |= limit_reached;
                        saw_auth_expired |= auth_expired;
                        last_exit_code = exit_code;
                        last_error_msg = Some(message.clone());
                        emit_job_update(
                            &app,
                            &job.id,
                            "error",
                            None,
                            Some(message),
                            transferred_bytes,
                        );
                    }
                }
                continue;
            }

            match preset {
                Preset::Images | Preset::Videos => {
                    emit_job_update(&app, &job.id, "running", None, None, 0);
                    match run_rclone_batch(
                        &app,
                        &state_clone,
                        &resolved_rclone,
                        &job.id,
                        &trimmed_local,
                        &destination,
                        preset,
                        transfers,
                        bwlimit.as_deref(),
                        None,
                        None,
                        &mut cancel_rx,
                    )
                    .await
                    {
                        BatchOutcome::Completed {
                            transferred_bytes,
                            exit_code,
                        } => {
                            last_exit_code = exit_code;
                            emit_job_update(&app, &job.id, "done", None, None, transferred_bytes);
                        }
                        BatchOutcome::Cancelled {
                            transferred_bytes,
                            exit_code,
                        } => {
                            any_cancelled = true;
                            last_exit_code = exit_code;
                            emit_job_update(
                                &app,
                                &job.id,
                                "stopped",
                                None,
                                Some("Đã dừng tải lên.".to_string()),
                                transferred_bytes,
                            );
                        }
                        BatchOutcome::Failed {
                            transferred_bytes,
                            exit_code,
                            message,
                            limit_reached,
                            auth_expired,
                        } => {
                            any_error = true;
                            saw_limit |= limit_reached;
                            saw_auth_expired |= auth_expired;
                            last_exit_code = exit_code;
                            last_error_msg = Some(message.clone());
                            emit_job_update(
                                &app,
                                &job.id,
                                "error",
                                None,
                                Some(message),
                                transferred_bytes,
                            );
                        }
                    }
                }
                Preset::Mixed => {
                    emit_job_update(
                        &app,
                        &job.id,
                        "running",
                        Some("Đang phân loại Ảnh & Video...".to_string()),
                        None,
                        0,
                    );

                    // `_mixed_batches` holds an RAII Drop guard that deletes temp `--files-from` files unconditionally
                    let mixed_batches =
                        match prepare_mixed_batches(trimmed_local.clone(), job.id.clone()).await {
                            Ok(b) => b,
                            Err(err) => {
                                any_error = true;
                                last_error_msg = Some(err.clone());
                                emit_job_update(&app, &job.id, "error", None, Some(err), 0);
                                continue;
                            }
                        };

                    if mixed_batches.images_count == 0 && mixed_batches.videos_count == 0 {
                        emit_job_update(&app, &job.id, "done", None, None, 0);
                        continue;
                    }

                    let mut job_bytes = 0u64;
                    let mut job_failed_or_stopped = false;

                    // Batch 1/2: Images + Other files (8 threads, 16MB chunk)
                    if let Some(ref img_manifest) = mixed_batches.images_file {
                        let phase_label = Some("Đợt 1/2: Ảnh RAW/JPG".to_string());
                        emit_job_update(
                            &app,
                            &job.id,
                            "running",
                            phase_label.clone(),
                            None,
                            job_bytes,
                        );

                        match run_rclone_batch(
                            &app,
                            &state_clone,
                            &resolved_rclone,
                            &job.id,
                            &trimmed_local,
                            &destination,
                            Preset::Images,
                            transfers,
                            bwlimit.as_deref(),
                            Some(img_manifest.as_path()),
                            phase_label,
                            &mut cancel_rx,
                        )
                        .await
                        {
                            BatchOutcome::Completed {
                                transferred_bytes,
                                exit_code,
                            } => {
                                job_bytes = job_bytes.saturating_add(transferred_bytes);
                                last_exit_code = exit_code;
                            }
                            BatchOutcome::Cancelled {
                                transferred_bytes,
                                exit_code,
                            } => {
                                job_bytes = job_bytes.saturating_add(transferred_bytes);
                                any_cancelled = true;
                                job_failed_or_stopped = true;
                                last_exit_code = exit_code;
                                emit_job_update(
                                    &app,
                                    &job.id,
                                    "stopped",
                                    None,
                                    Some("Đã dừng tải lên.".to_string()),
                                    job_bytes,
                                );
                            }
                            BatchOutcome::Failed {
                                transferred_bytes,
                                exit_code,
                                message,
                                limit_reached,
                                auth_expired,
                            } => {
                                job_bytes = job_bytes.saturating_add(transferred_bytes);
                                any_error = true;
                                job_failed_or_stopped = true;
                                saw_limit |= limit_reached;
                                saw_auth_expired |= auth_expired;
                                last_exit_code = exit_code;
                                last_error_msg = Some(message.clone());
                                emit_job_update(
                                    &app,
                                    &job.id,
                                    "error",
                                    None,
                                    Some(message),
                                    job_bytes,
                                );
                            }
                        }
                    }

                    // Batch 2/2: Videos (3 threads, 64MB chunk)
                    if !job_failed_or_stopped {
                        if let Some(ref vid_manifest) = mixed_batches.videos_file {
                            let phase_label = Some("Đợt 2/2: Video".to_string());
                            emit_job_update(
                                &app,
                                &job.id,
                                "running",
                                phase_label.clone(),
                                None,
                                job_bytes,
                            );

                            match run_rclone_batch(
                                &app,
                                &state_clone,
                                &resolved_rclone,
                                &job.id,
                                &trimmed_local,
                                &destination,
                                Preset::Videos,
                                transfers,
                                bwlimit.as_deref(),
                                Some(vid_manifest.as_path()),
                                phase_label,
                                &mut cancel_rx,
                            )
                            .await
                            {
                                BatchOutcome::Completed {
                                    transferred_bytes,
                                    exit_code,
                                } => {
                                    job_bytes = job_bytes.saturating_add(transferred_bytes);
                                    last_exit_code = exit_code;
                                }
                                BatchOutcome::Cancelled {
                                    transferred_bytes,
                                    exit_code,
                                } => {
                                    job_bytes = job_bytes.saturating_add(transferred_bytes);
                                    any_cancelled = true;
                                    job_failed_or_stopped = true;
                                    last_exit_code = exit_code;
                                    emit_job_update(
                                        &app,
                                        &job.id,
                                        "stopped",
                                        None,
                                        Some("Đã dừng tải lên.".to_string()),
                                        job_bytes,
                                    );
                                }
                                BatchOutcome::Failed {
                                    transferred_bytes,
                                    exit_code,
                                    message,
                                    limit_reached,
                                    auth_expired,
                                } => {
                                    job_bytes = job_bytes.saturating_add(transferred_bytes);
                                    any_error = true;
                                    job_failed_or_stopped = true;
                                    saw_limit |= limit_reached;
                                    saw_auth_expired |= auth_expired;
                                    last_exit_code = exit_code;
                                    last_error_msg = Some(message.clone());
                                    emit_job_update(
                                        &app,
                                        &job.id,
                                        "error",
                                        None,
                                        Some(message),
                                        job_bytes,
                                    );
                                }
                            }
                        }
                    }

                    if !job_failed_or_stopped {
                        emit_job_update(&app, &job.id, "done", None, None, job_bytes);
                    }
                    // `mixed_batches` drops here and removes temp `--files-from` manifests!
                }
            }
        }

        // Release active upload slot before emitting completion
        {
            let mut guard = state_clone.inner.lock().await;
            if guard
                .active_upload
                .as_ref()
                .is_some_and(|active| active.run_id == run_id)
            {
                guard.active_upload = None;
            }
        }
        let _ = done_tx.send(true);

        let finished = if any_cancelled {
            UploadFinished {
                status: "cancelled".to_string(),
                exit_code: last_exit_code,
                message: Some("Đã dừng hàng đợi tải lên theo yêu cầu.".to_string()),
                limit_reached: saw_limit,
                auth_expired: saw_auth_expired,
            }
        } else if any_error {
            UploadFinished {
                status: "error".to_string(),
                exit_code: last_exit_code,
                message: last_error_msg
                    .or_else(|| Some("Một số mục trong hàng đợi gặp lỗi.".to_string())),
                limit_reached: saw_limit,
                auth_expired: saw_auth_expired,
            }
        } else {
            UploadFinished {
                status: "completed".to_string(),
                exit_code: Some(0),
                message: None,
                limit_reached: saw_limit,
                auth_expired: saw_auth_expired,
            }
        };

        let _ = app.emit("upload-finished", &finished);
    });

    Ok(())
}

/// Terminates the active `rclone` child process and halts the queue cleanly.
pub async fn stop_upload(state: &AppState) -> Result<(), String> {
    let (cancel_tx, mut done_rx) = {
        let guard = state.inner.lock().await;
        match guard.active_upload.as_ref() {
            Some(active) => (active.cancel_tx.clone(), active.done_rx.clone()),
            None => return Ok(()),
        }
    };

    let _ = cancel_tx.send(true);

    let _ = tokio::time::timeout(
        Duration::from_secs(5),
        done_rx.wait_for(|is_done| *is_done),
    )
    .await;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_remote_names() {
        assert_eq!(validate_remote_name("gdrive").unwrap(), "gdrive");
        assert_eq!(
            validate_remote_name("M26 Drive Uploader").unwrap(),
            "M26_Drive_Uploader"
        );
        assert_eq!(
            validate_remote_name("  m26_studio-01: ").unwrap(),
            "m26_studio-01"
        );
        assert!(validate_remote_name("").is_err());
        assert!(validate_remote_name("---").is_err());
        assert_eq!(validate_remote_name("drive/sub").unwrap(), "drivesub");
    }

    #[test]
    fn detects_local_client_secret_json_variants() {
        let mut dir = std::env::temp_dir();
        dir.push(format!("m26_secret_detect_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Empty dir -> None
        assert!(detect_client_secret_in_dir(&dir).is_none());

        // Fallback `web.*` in `client_secret_123.json`
        let prefixed = dir.join("client_secret_123.json");
        std::fs::write(
            &prefixed,
            r#"{"web":{"client_id":"web-id","client_secret":"web-sec"}}"#,
        )
        .unwrap();
        let found_web = detect_client_secret_in_dir(&dir).expect("should detect prefixed json");
        assert_eq!(found_web.filename, "client_secret_123.json");
        assert_eq!(found_web.client_id, "web-id");
        assert_eq!(found_web.client_secret, "web-sec");

        // Exact `client_secret.json` takes priority over `client_secret_*.json`
        let exact = dir.join("client_secret.json");
        std::fs::write(
            &exact,
            r#"{"installed":{"client_id":"inst-id","client_secret":"inst-sec"}}"#,
        )
        .unwrap();
        let found_exact = detect_client_secret_in_dir(&dir).expect("should prefer exact json");
        assert_eq!(found_exact.filename, "client_secret.json");
        assert_eq!(found_exact.client_id, "inst-id");
        assert_eq!(found_exact.client_secret, "inst-sec");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalizes_remote_paths() {
        assert_eq!(
            normalize_remote_path("/Media\\2026///Event//"),
            "Media/2026/Event"
        );
        assert_eq!(normalize_remote_path("   "), "");
    }
}
