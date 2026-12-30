use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{de::DeserializeOwned, Serialize};
use tauri::{AppHandle, Manager};

use crate::models::{AppSettings, QuotaEntry, QuotaStatus};

pub const GI_B: u64 = 1_073_741_824;
pub const QUOTA_LIMIT_BYTES: u64 = 750 * GI_B;
pub const QUOTA_WARN_BYTES: u64 = 650 * GI_B;
pub const QUOTA_DANGER_BYTES: u64 = 740 * GI_B;
pub const ROLLING_24H_SECS: u64 = 86_400;

const SETTINGS_FILE: &str = "settings.json";
const QUOTA_HISTORY_FILE: &str = "quota_history.json";
const SESSION_LOG_FILE: &str = "session.log";

pub fn append_session_log(app: &AppHandle, level: &str, message: &str) {
    let clean = message.trim();
    if clean.is_empty() {
        return;
    }
    if let Ok(dir) = resolve_app_data_dir(app) {
        let log_path = dir.join(SESSION_LOG_FILE);
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
            let _ = writeln!(file, "[{}] [{}] {}", now_utc_secs(), level.to_uppercase(), clean);
        }
    }
}

pub fn now_utc_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn resolve_app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Không thể xác định thư mục dữ liệu ứng dụng: {err}"))?;
    fs::create_dir_all(&dir)
        .map_err(|err| format!("Không thể tạo thư mục dữ liệu ứng dụng: {err}"))?;
    Ok(dir)
}

fn read_json_or_default<T>(path: &Path) -> T
where
    T: DeserializeOwned + Default,
{
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => T::default(),
    }
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Không thể tạo thư mục lưu trữ: {err}"))?;
    }

    let payload = serde_json::to_string_pretty(value)
        .map_err(|err| format!("Không thể tuần tự hóa dữ liệu JSON: {err}"))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let tmp_path = path.with_file_name(format!("{file_name}.tmp"));

    fs::write(&tmp_path, payload.as_bytes())
        .map_err(|err| format!("Không thể ghi tệp tạm {}: {err}", tmp_path.display()))?;

    if let Err(_rename_err) = fs::rename(&tmp_path, path) {
        // Fallback if atomic rename fails due to OS file locking quirks
        fs::write(path, payload.as_bytes())
            .map_err(|err| format!("Không thể lưu tệp {}: {err}", path.display()))?;
        let _ = fs::remove_file(&tmp_path);
    }

    Ok(())
}

pub fn load_settings_from_dir(dir: &Path) -> AppSettings {
    read_json_or_default(&dir.join(SETTINGS_FILE))
}

pub fn save_settings_to_dir(dir: &Path, settings: &AppSettings) -> Result<(), String> {
    write_json_atomic(&dir.join(SETTINGS_FILE), settings)
}

pub fn load_settings(app: &AppHandle) -> Result<AppSettings, String> {
    let dir = resolve_app_data_dir(app)?;
    Ok(load_settings_from_dir(&dir))
}

pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let dir = resolve_app_data_dir(app)?;
    save_settings_to_dir(&dir, settings)
}

pub fn classify_quota_status(uploaded_bytes_24h: u64) -> &'static str {
    if uploaded_bytes_24h >= QUOTA_DANGER_BYTES {
        "limit"
    } else if uploaded_bytes_24h >= QUOTA_WARN_BYTES {
        "warn"
    } else {
        "ok"
    }
}

pub fn compute_and_prune_quota_in_dir(dir: &Path, now_utc: u64) -> Result<QuotaStatus, String> {
    let history_path = dir.join(QUOTA_HISTORY_FILE);
    let entries: Vec<QuotaEntry> = read_json_or_default(&history_path);
    let original_len = entries.len();

    let pruned: Vec<QuotaEntry> = entries
        .into_iter()
        .filter(|e| e.bytes > 0 && now_utc.saturating_sub(e.timestamp_utc) <= ROLLING_24H_SECS)
        .collect();

    if pruned.len() != original_len && history_path.exists() {
        let _ = write_json_atomic(&history_path, &pruned);
    }

    let uploaded_bytes_24h: u64 = pruned
        .iter()
        .fold(0u64, |acc, item| acc.saturating_add(item.bytes));

    Ok(QuotaStatus {
        uploaded_bytes_24h,
        limit_bytes: QUOTA_LIMIT_BYTES,
        status: classify_quota_status(uploaded_bytes_24h).to_string(),
    })
}

pub fn record_uploaded_bytes_in_dir(
    dir: &Path,
    bytes: u64,
    now_utc: u64,
) -> Result<QuotaStatus, String> {
    if bytes == 0 {
        return compute_and_prune_quota_in_dir(dir, now_utc);
    }

    let history_path = dir.join(QUOTA_HISTORY_FILE);
    let entries: Vec<QuotaEntry> = read_json_or_default(&history_path);

    let mut updated: Vec<QuotaEntry> = entries
        .into_iter()
        .filter(|e| e.bytes > 0 && now_utc.saturating_sub(e.timestamp_utc) <= ROLLING_24H_SECS)
        .collect();

    updated.push(QuotaEntry {
        timestamp_utc: now_utc,
        bytes,
    });

    write_json_atomic(&history_path, &updated)?;

    let uploaded_bytes_24h: u64 = updated
        .iter()
        .fold(0u64, |acc, item| acc.saturating_add(item.bytes));

    Ok(QuotaStatus {
        uploaded_bytes_24h,
        limit_bytes: QUOTA_LIMIT_BYTES,
        status: classify_quota_status(uploaded_bytes_24h).to_string(),
    })
}

pub fn get_quota_status(app: &AppHandle) -> Result<QuotaStatus, String> {
    let dir = resolve_app_data_dir(app)?;
    compute_and_prune_quota_in_dir(&dir, now_utc_secs())
}

pub fn record_uploaded_bytes(app: &AppHandle, bytes: u64) -> Result<QuotaStatus, String> {
    let dir = resolve_app_data_dir(app)?;
    record_uploaded_bytes_in_dir(&dir, bytes, now_utc_secs())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Preset;

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        dir.push(format!(
            "m26_storage_test_{}_{}_{}",
            tag,
            std::process::id(),
            now_utc_secs()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn persists_and_loads_settings_atomically() {
        let dir = make_temp_test_dir("settings");
        let default_loaded = load_settings_from_dir(&dir);
        assert_eq!(default_loaded.default_preset, Preset::Mixed);
        assert!(default_loaded.last_remote.is_none());

        let saved = AppSettings {
            last_remote: Some("gdrive_studio".to_string()),
            default_preset: Preset::Videos,
            custom_rclone_path: Some("C:\\Tools\\rclone.exe".to_string()),
            last_base_folder: Some("Test App".to_string()),
            transfers: 6,
            bwlimit: Some("20M".to_string()),
            notify_on_complete: true,
            sound_on_complete: false,
        };
        save_settings_to_dir(&dir, &saved).expect("save settings");

        let reloaded = load_settings_from_dir(&dir);
        assert_eq!(reloaded.last_remote.as_deref(), Some("gdrive_studio"));
        assert_eq!(reloaded.default_preset, Preset::Videos);
        assert_eq!(
            reloaded.custom_rclone_path.as_deref(),
            Some("C:\\Tools\\rclone.exe")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prunes_quota_history_to_rolling_24h_and_computes_thresholds() {
        let dir = make_temp_test_dir("quota");
        let base_now = 1_800_000_000u64;

        // Entry older than 24h relative to subsequent records (should be pruned)
        record_uploaded_bytes_in_dir(&dir, 200 * GI_B, base_now - 95_000).expect("record old");
        // Entry within 24h: 660 GiB -> "warn"
        let status_warn =
            record_uploaded_bytes_in_dir(&dir, 660 * GI_B, base_now - 3_600).expect("record warn");
        assert_eq!(status_warn.uploaded_bytes_24h, 660 * GI_B);
        assert_eq!(status_warn.limit_bytes, 750 * GI_B);
        assert_eq!(status_warn.status, "warn");

        // Add another 85 GiB -> 745 GiB -> "limit"
        let status_limit =
            record_uploaded_bytes_in_dir(&dir, 85 * GI_B, base_now).expect("record limit");
        assert_eq!(status_limit.uploaded_bytes_24h, 745 * GI_B);
        assert_eq!(status_limit.status, "limit");

        // Advance clock by 25 hours -> all entries pruned -> "ok" with 0 bytes
        let status_ok =
            compute_and_prune_quota_in_dir(&dir, base_now + 90_001).expect("prune expired");
        assert_eq!(status_ok.uploaded_bytes_24h, 0);
        assert_eq!(status_ok.status, "ok");

        let _ = fs::remove_dir_all(&dir);
    }
}
