use serde::Deserialize;

use crate::models::{TransferFile, UploadProgress};

const BYTES_PER_MB: f64 = 1_048_576.0;
const MAX_ACTIVE_TRANSFERS: usize = 8;

#[derive(Debug, Deserialize)]
struct RcloneLogEntry {
    #[serde(default)]
    level: Option<String>,
    #[serde(default)]
    msg: Option<String>,
    #[serde(default)]
    object: Option<String>,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    stats: Option<RcloneStats>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RcloneStats {
    #[serde(default)]
    bytes: u64,
    #[serde(default)]
    total_bytes: u64,
    #[serde(default)]
    speed: f64,
    #[serde(default)]
    eta: Option<f64>,
    #[serde(default)]
    transfers: u64,
    #[serde(default)]
    total_transfers: u64,
    #[serde(default)]
    transferring: Option<Vec<RcloneTransferringItem>>,
}

#[derive(Debug, Deserialize)]
struct RcloneTransferringItem {
    #[serde(default)]
    name: String,
    #[serde(default)]
    percentage: Option<f64>,
    #[serde(default)]
    speed: Option<f64>,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    bytes: Option<u64>,
}

fn detect_limit_reached(msg_lower: &str) -> bool {
    msg_lower.contains("userratelimitexceeded")
        || msg_lower.contains("dailylimitexceeded")
        || msg_lower.contains("upload limit")
        || msg_lower.contains("stop-on-upload-limit")
}

fn detect_auth_expired(msg_lower: &str) -> bool {
    msg_lower.contains("error 401")
        || msg_lower.contains("401 unauthorized")
        || msg_lower.contains("status 401")
        || msg_lower.contains("http 401")
        || msg_lower.contains("invalid_grant")
        || msg_lower.contains("token expired")
        || msg_lower.contains("token has been expired")
}

/// Extracts a completed file `(name, size_bytes)` from rclone's `"Copied (new)"` / `"Copied (replaced existing)"` JSON log lines.
pub fn parse_completed_file_line(line: &str) -> Option<(String, u64)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }

    let entry: RcloneLogEntry = serde_json::from_str(trimmed).ok()?;
    let msg = entry.msg.as_deref()?.trim();
    if !msg.starts_with("Copied (") {
        return None;
    }

    let name = entry.object?.trim().to_string();
    if name.is_empty() {
        return None;
    }

    Some((name, entry.size.unwrap_or(0)))
}

/// Parses a single `rclone --use-json-log` stderr line into an `UploadProgress` snapshot.
///
/// - Never panics on malformed or non-JSON lines (returns `None`).
/// - When `stats` is present, extracts live byte/file progress and up to 8 active transfers.
/// - When `level` is a warning or error without `stats`, preserves previous numeric progress
///   (if `prev` is supplied) while attaching `warning_or_error`, `limit_reached`, and `auth_expired`.
pub fn parse_rclone_line(line: &str, prev: Option<&UploadProgress>) -> Option<UploadProgress> {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }

    let entry: RcloneLogEntry = serde_json::from_str(trimmed).ok()?;

    let level_lower = entry
        .level
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_warn_or_err = matches!(
        level_lower.as_str(),
        "warning" | "warn" | "error" | "critical" | "fatal"
    );

    let raw_msg = entry.msg.as_deref().unwrap_or("").trim();
    let msg_lower = raw_msg.to_ascii_lowercase();
    // Only inspect quota/auth error signatures on warning/error log lines (never on normal INFO stats)
    let limit_reached = is_warn_or_err && detect_limit_reached(&msg_lower);
    let auth_expired = is_warn_or_err && detect_auth_expired(&msg_lower);

    let warning_or_error = if is_warn_or_err && !raw_msg.is_empty() {
        Some(raw_msg.to_string())
    } else {
        None
    };

    if let Some(stats) = entry.stats {
        let percent = if stats.total_bytes > 0 {
            ((stats.bytes as f64 / stats.total_bytes as f64) * 100.0).clamp(0.0, 100.0)
        } else {
            0.0
        };

        let speed_mbps = if stats.speed.is_finite() && stats.speed > 0.0 {
            stats.speed / BYTES_PER_MB
        } else {
            0.0
        };

        let eta_seconds = stats.eta.filter(|e| e.is_finite() && *e >= 0.0);

        let active_transfers = stats
            .transferring
            .unwrap_or_default()
            .into_iter()
            .take(MAX_ACTIVE_TRANSFERS)
            .map(|item| {
                let size_bytes = item.size.unwrap_or(0);
                let transferred_bytes = item.bytes.unwrap_or(0);
                let item_percent = match item.percentage {
                    Some(p) if p.is_finite() => p.clamp(0.0, 100.0),
                    _ if size_bytes > 0 => {
                        ((transferred_bytes as f64 / size_bytes as f64) * 100.0).clamp(0.0, 100.0)
                    }
                    _ => 0.0,
                };
                let item_speed_mbps = match item.speed {
                    Some(s) if s.is_finite() && s > 0.0 => s / BYTES_PER_MB,
                    _ => 0.0,
                };

                TransferFile {
                    name: item.name,
                    percent: item_percent,
                    speed_mbps: item_speed_mbps,
                    size_bytes,
                }
            })
            .collect();

        return Some(UploadProgress {
            job_id: prev.and_then(|p| p.job_id.clone()),
            sub_phase: prev.and_then(|p| p.sub_phase.clone()),
            bytes: stats.bytes,
            total_bytes: stats.total_bytes,
            speed_mbps,
            eta_seconds,
            percent,
            transferred_files: stats.transfers,
            total_files: stats.total_transfers,
            active_transfers,
            warning_or_error,
            limit_reached,
            auth_expired,
        });
    }

    if warning_or_error.is_some() {
        let mut progress = prev.cloned().unwrap_or_default();
        progress.warning_or_error = warning_or_error;
        progress.limit_reached = progress.limit_reached || limit_reached;
        progress.auth_expired = progress.auth_expired || auth_expired;
        return Some(progress);
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stats_line_with_active_transfers() {
        let line = r#"{
            "level": "info",
            "msg": "Transferred: 50 MiB / 100 MiB, 50%, 25 MiB/s, ETA 2s",
            "stats": {
                "bytes": 52428800,
                "totalBytes": 104857600,
                "speed": 26214400.0,
                "eta": 2.0,
                "transfers": 3,
                "totalTransfers": 10,
                "transferring": [
                    {
                        "name": "RAW/DSC0001.ARW",
                        "percentage": 75,
                        "speed": 10485760.0,
                        "size": 41943040,
                        "bytes": 31457280
                    },
                    {
                        "name": "RAW/DSC0002.ARW",
                        "speed": 15728640.0,
                        "size": 20971520,
                        "bytes": 5242880
                    }
                ]
            },
            "time": "2026-12-31T00:14:00Z"
        }"#;

        let parsed = parse_rclone_line(line, None).expect("should parse stats JSON");
        assert_eq!(parsed.bytes, 52_428_800);
        assert_eq!(parsed.total_bytes, 104_857_600);
        assert!((parsed.percent - 50.0).abs() < 1e-6);
        assert!((parsed.speed_mbps - 25.0).abs() < 1e-6);
        assert_eq!(parsed.eta_seconds, Some(2.0));
        assert_eq!(parsed.transferred_files, 3);
        assert_eq!(parsed.total_files, 10);
        assert_eq!(parsed.active_transfers.len(), 2);
        assert_eq!(parsed.active_transfers[0].name, "RAW/DSC0001.ARW");
        assert!((parsed.active_transfers[0].percent - 75.0).abs() < 1e-6);
        assert!((parsed.active_transfers[0].speed_mbps - 10.0).abs() < 1e-6);
        // Fallback percentage calculation from bytes / size (5MB / 20MB = 25%)
        assert!((parsed.active_transfers[1].percent - 25.0).abs() < 1e-6);
        assert!(parsed.warning_or_error.is_none());
        assert!(!parsed.limit_reached);
        assert!(!parsed.auth_expired);
    }

    #[test]
    fn caps_active_transfers_at_eight() {
        let items: Vec<String> = (1..=12)
            .map(|i| {
                format!(
                    r#"{{"name":"IMG_{i:04}.JPG","percentage":10,"speed":1048576.0,"size":1000,"bytes":100}}"#
                )
            })
            .collect();
        let line = format!(
            r#"{{"level":"info","msg":"stats","stats":{{"bytes":100,"totalBytes":1000,"speed":1048576.0,"transfers":0,"totalTransfers":12,"transferring":[{}]}}}}"#,
            items.join(",")
        );

        let parsed = parse_rclone_line(&line, None).expect("should parse");
        assert_eq!(parsed.active_transfers.len(), 8);
        assert_eq!(parsed.active_transfers[0].name, "IMG_0001.JPG");
        assert_eq!(parsed.active_transfers[7].name, "IMG_0008.JPG");
    }

    #[test]
    fn parses_error_and_detects_quota_and_auth_flags() {
        let prev = UploadProgress {
            bytes: 10_000,
            total_bytes: 20_000,
            percent: 50.0,
            transferred_files: 1,
            total_files: 2,
            ..Default::default()
        };

        let quota_line = r#"{"level":"error","msg":"Failed to copy: googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded"}"#;
        let quota_parsed =
            parse_rclone_line(quota_line, Some(&prev)).expect("should emit error snapshot");
        assert_eq!(quota_parsed.bytes, 10_000);
        assert_eq!(quota_parsed.percent, 50.0);
        assert!(quota_parsed.limit_reached);
        assert!(!quota_parsed.auth_expired);
        assert!(quota_parsed
            .warning_or_error
            .as_deref()
            .unwrap_or("")
            .contains("userRateLimitExceeded"));

        let auth_line =
            r#"{"level":"error","msg":"oauth2: cannot fetch token: 400 Bad Request invalid_grant"}"#;
        let auth_parsed =
            parse_rclone_line(auth_line, Some(&prev)).expect("should emit auth error snapshot");
        assert!(auth_parsed.auth_expired);
        assert!(!auth_parsed.limit_reached);
    }

    #[test]
    fn ignores_malformed_or_plain_info_lines_without_stats() {
        assert!(parse_rclone_line("", None).is_none());
        assert!(parse_rclone_line("not json at all", None).is_none());
        assert!(parse_rclone_line("{broken json", None).is_none());
        assert!(
            parse_rclone_line(r#"{"level":"info","msg":"Copied (new)"}"#, None).is_none()
        );
    }

    #[test]
    fn does_not_false_positive_401_on_stats_numbers() {
        let stats_with_401 = r#"{
            "level": "info",
            "msg": "Transferred: 401.120 MiB / 1.105 GiB, 35%, 50.401 KiB/s, ETA 4m51s",
            "stats": {
                "bytes": 420604149,
                "totalBytes": 1186484695,
                "speed": 51610.6,
                "eta": 291.0,
                "transfers": 229,
                "totalTransfers": 387
            }
        }"#;
        let parsed = parse_rclone_line(stats_with_401, None).expect("should parse stats");
        assert!(!parsed.auth_expired, "401.120 MiB must not trigger auth_expired");
        assert!(!parsed.limit_reached);
        assert!(parsed.warning_or_error.is_none());
    }

    #[test]
    fn parses_completed_file_copied_line() {
        let copied_new = r#"{"level":"info","msg":"Copied (new)","object":"RAW/_BLU5928.JPG","size":2543210,"time":"2026-12-31T02:20:00Z"}"#;
        let res = parse_completed_file_line(copied_new).expect("should parse copied file");
        assert_eq!(res.0, "RAW/_BLU5928.JPG");
        assert_eq!(res.1, 2_543_210);

        let copied_replaced = r#"{"level":"info","msg":"Copied (replaced existing)","object":"clip.mp4","size":10485760}"#;
        let res2 = parse_completed_file_line(copied_replaced).expect("should parse replaced");
        assert_eq!(res2.0, "clip.mp4");
        assert_eq!(res2.1, 10_485_760);

        let not_copied = r#"{"level":"info","msg":"Transferred: 10 MiB"}"#;
        assert!(parse_completed_file_line(not_copied).is_none());
    }
}
