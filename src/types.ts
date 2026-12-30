export interface RcloneStatus {
  installed: boolean;
  version: string | null;
  resolved_path: string | null;
}

export interface DetectedClientSecret {
  filename: string;
  client_id: string;
  client_secret: string;
}

export type Preset = "mixed" | "images" | "videos";

export type ThreadCount = 2 | 4 | 6 | 8;

export type BandwidthLimit = "" | "10M" | "20M" | "50M";

export interface AppSettings {
  last_remote: string | null;
  default_preset: Preset;
  custom_rclone_path: string | null;
  last_base_folder?: string | null;
  transfers?: ThreadCount;
  bwlimit?: string | null;
  notify_on_complete?: boolean;
  sound_on_complete?: boolean;
}

export interface QuotaStatus {
  uploaded_bytes_24h: number;
  limit_bytes: number;
  status: "ok" | "warn" | "limit";
}

export interface FolderScanSummary {
  is_file: boolean;
  total_files: number;
  total_bytes: number;
  image_count: number;
  video_count: number;
  other_count: number;
}

export interface ScanProgress {
  item_id: string;
  summary: FolderScanSummary;
}

export type QueueItemStatus = "pending" | "running" | "done" | "error" | "stopped";

export interface QueueItem {
  id: string;
  localPath: string;
  folderName: string;
  isFile: boolean;
  remoteFolder: string;
  userEditedDest?: boolean;
  scan: FolderScanSummary | null;
  scanning: boolean;
  scanError: string | null;
  status: QueueItemStatus;
  subPhase: string | null;
  message: string | null;
  uploadedBytes: number;
}

export interface QueueJobInput {
  id: string;
  local_path: string;
  remote_folder: string;
}

export interface QueueJobUpdate {
  job_id: string;
  status: QueueItemStatus;
  sub_phase: string | null;
  message: string | null;
  uploaded_bytes: number;
}

export interface TransferFile {
  name: string;
  percent: number;
  speed_mbps: number;
  size_bytes: number;
}

export interface CompletedFileEvent {
  job_id: string;
  name: string;
  size_bytes: number;
}

export interface CompletedFileItem {
  id: number;
  jobId: string;
  name: string;
  sizeBytes: number;
  completedAt: string;
}

export interface UploadProgress {
  job_id?: string | null;
  sub_phase?: string | null;
  bytes: number;
  total_bytes: number;
  speed_mbps: number;
  eta_seconds: number | null;
  percent: number;
  transferred_files: number;
  total_files: number;
  active_transfers: TransferFile[];
  warning_or_error: string | null;
  limit_reached: boolean;
  auth_expired: boolean;
}

export type JobStatus = "idle" | "uploading" | "completed" | "cancelled" | "error";

export interface UploadFinished {
  status: "completed" | "cancelled" | "error";
  exit_code: number | null;
  message: string | null;
  limit_reached: boolean;
  auth_expired: boolean;
}

export interface LogItem {
  id: number;
  time: string;
  level: "warning" | "error";
  message: string;
}
