use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RcloneStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub resolved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DetectedClientSecret {
    pub filename: String,
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Preset {
    Images,
    Videos,
    #[default]
    Mixed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default)]
    pub last_remote: Option<String>,
    #[serde(default)]
    pub default_preset: Preset,
    #[serde(default)]
    pub custom_rclone_path: Option<String>,
    #[serde(default)]
    pub last_base_folder: Option<String>,
    #[serde(default = "default_transfers_count")]
    pub transfers: u32,
    #[serde(default)]
    pub bwlimit: Option<String>,
    #[serde(default = "default_true")]
    pub notify_on_complete: bool,
    #[serde(default = "default_true")]
    pub sound_on_complete: bool,
}

fn default_transfers_count() -> u32 {
    8
}

fn default_true() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            last_remote: None,
            default_preset: Preset::default(),
            custom_rclone_path: None,
            last_base_folder: None,
            transfers: default_transfers_count(),
            bwlimit: None,
            notify_on_complete: true,
            sound_on_complete: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaEntry {
    pub timestamp_utc: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaStatus {
    pub uploaded_bytes_24h: u64,
    pub limit_bytes: u64,
    /// "ok" (< 650 GiB) | "warn" (>= 650 GiB) | "limit" (>= 740 GiB)
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct FolderScanSummary {
    #[serde(default)]
    pub is_file: bool,
    pub total_files: u64,
    pub total_bytes: u64,
    pub image_count: u64,
    pub video_count: u64,
    pub other_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanProgress {
    pub item_id: String,
    pub summary: FolderScanSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueJobInput {
    pub id: String,
    #[serde(alias = "localPath")]
    pub local_path: String,
    #[serde(alias = "remoteFolder")]
    pub remote_folder: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueJobUpdate {
    pub job_id: String,
    /// "pending" | "running" | "done" | "error" | "stopped"
    pub status: String,
    pub sub_phase: Option<String>,
    pub message: Option<String>,
    pub uploaded_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TransferFile {
    pub name: String,
    pub percent: f64,
    pub speed_mbps: f64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompletedFile {
    pub job_id: String,
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct UploadProgress {
    #[serde(default)]
    pub job_id: Option<String>,
    #[serde(default)]
    pub sub_phase: Option<String>,
    pub bytes: u64,
    pub total_bytes: u64,
    pub speed_mbps: f64,
    pub eta_seconds: Option<f64>,
    pub percent: f64,
    pub transferred_files: u64,
    pub total_files: u64,
    pub active_transfers: Vec<TransferFile>,
    pub warning_or_error: Option<String>,
    pub limit_reached: bool,
    pub auth_expired: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadFinished {
    pub status: String,
    pub exit_code: Option<i32>,
    pub message: Option<String>,
    pub limit_reached: bool,
    pub auth_expired: bool,
}
