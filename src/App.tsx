import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  File,
  FilePlus,
  Film,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Image as ImageIcon,
  Layers,
  Loader2,
  LogIn,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import appLogo from "./assets/logo.png";
import { CloseConfirmModal } from "./components/CloseConfirmModal";
import { OnboardingModal } from "./components/OnboardingModal";
import { RemoteFolderPickerModal } from "./components/RemoteFolderPickerModal";
import { SettingsModal } from "./components/SettingsModal";
import { playCompletionChime, sendDesktopNotification } from "./utils/notify";
import type {
  AppSettings,
  BandwidthLimit,
  CompletedFileEvent,
  CompletedFileItem,
  FolderScanSummary,
  JobStatus,
  LogItem,
  Preset,
  QueueItem,
  QueueItemStatus,
  QueueJobUpdate,
  QuotaStatus,
  RcloneStatus,
  ScanProgress,
  ThreadCount,
  UploadFinished,
  UploadProgress,
} from "./types";

const THREAD_OPTIONS: readonly ThreadCount[] = [2, 4, 6, 8];
const BWLIMIT_OPTIONS: readonly { value: BandwidthLimit; label: string }[] = [
  { value: "", label: "Tối đa" },
  { value: "10M", label: "10M" },
  { value: "20M", label: "20M" },
  { value: "50M", label: "50M" },
];

const BYTES_PER_GB = 1_073_741_824;
const BYTES_PER_MB = 1_048_576;

const INITIAL_PROGRESS: UploadProgress = {
  job_id: null,
  sub_phase: null,
  bytes: 0,
  total_bytes: 0,
  speed_mbps: 0,
  eta_seconds: null,
  percent: 0,
  transferred_files: 0,
  total_files: 0,
  active_transfers: [],
  warning_or_error: null,
  limit_reached: false,
  auth_expired: false,
};

const DEFAULT_QUOTA: QuotaStatus = {
  uploaded_bytes_24h: 0,
  limit_bytes: 750 * BYTES_PER_GB,
  status: "ok",
};

function formatGB(bytes: number, decimals = 2): string {
  return (bytes / BYTES_PER_GB).toFixed(decimals);
}

function formatCompactSize(bytes: number): string {
  if (bytes >= BYTES_PER_GB) {
    return `${(bytes / BYTES_PER_GB).toFixed(1)} GB`;
  }
  if (bytes >= BYTES_PER_MB) {
    return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
  }
  if (bytes > 0) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return "0 MB";
}

function formatFileSize(bytes: number): string {
  if (bytes >= BYTES_PER_GB) {
    return `${(bytes / BYTES_PER_GB).toFixed(2)} GB`;
  }
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "--:--";
  }
  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

function extractFolderName(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function normalizeRemoteFolder(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function buildAutoRemoteDest(baseFolder: string, folderName: string): string {
  const cleanBase = normalizeRemoteFolder(baseFolder);
  const cleanName = normalizeRemoteFolder(folderName);
  if (!cleanBase) return cleanName;
  if (!cleanName) return cleanBase;
  return `${cleanBase}/${cleanName}`;
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString("vi-VN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const QUEUE_STATUS_META: Record<
  QueueItemStatus,
  { label: string; badgeClass: string }
> = {
  pending: {
    label: "Chờ tải",
    badgeClass: "border-[#232730] bg-[#15181e] text-zinc-400",
  },
  running: {
    label: "Đang tải",
    badgeClass: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
  },
  done: {
    label: "Hoàn tất",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  },
  error: {
    label: "Lỗi",
    badgeClass: "border-red-500/40 bg-red-500/15 text-red-300",
  },
  stopped: {
    label: "Đã dừng",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  },
};

export function App() {
  const [rcloneStatus, setRcloneStatus] = useState<RcloneStatus | null>(null);
  const [appVersion, setAppVersion] = useState<string>("0.1.0");
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState<boolean>(false);
  const [updateProgressPct, setUpdateProgressPct] = useState<number>(0);
  const [remotes, setRemotes] = useState<string[]>([]);
  const [quota, setQuota] = useState<QuotaStatus>(DEFAULT_QUOTA);
  const [customRclonePath, setCustomRclonePath] = useState<string | null>(null);
  const [envLoading, setEnvLoading] = useState<boolean>(true);

  // Configuration & queue state
  const [selectedRemote, setSelectedRemote] = useState<string>("");
  const [baseRemoteFolder, setBaseRemoteFolder] = useState<string>("");
  const [preset, setPreset] = useState<Preset>("mixed");
  const [transfers, setTransfers] = useState<ThreadCount>(8);
  const [bwlimit, setBwlimit] = useState<BandwidthLimit>("");
  const [notifyOnComplete, setNotifyOnComplete] = useState<boolean>(true);
  const [soundOnComplete, setSoundOnComplete] = useState<boolean>(true);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [selectedQueueIds, setSelectedQueueIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [copiedLogs, setCopiedLogs] = useState<boolean>(false);

  // Active job & telemetry state
  const [jobStatus, setJobStatus] = useState<JobStatus>("idle");
  const [activeSubPhase, setActiveSubPhase] = useState<string | null>(null);
  const [activeQueueJobId, setActiveQueueJobId] = useState<string | null>(null);
  const [isStopping, setIsStopping] = useState<boolean>(false);
  const [progress, setProgress] = useState<UploadProgress>(INITIAL_PROGRESS);
  const [transferTab, setTransferTab] = useState<"active" | "completed">("active");
  const [completedFiles, setCompletedFiles] = useState<CompletedFileItem[]>([]);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [logsOpen, setLogsOpen] = useState<boolean>(false);

  // Modals & Phase 4 resilience banners state
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState<boolean>(false);
  const [authExpiredBanner, setAuthExpiredBanner] = useState<boolean>(false);
  const [reconnecting, setReconnecting] = useState<boolean>(false);
  const [quotaLimitBanner, setQuotaLimitBanner] = useState<boolean>(false);
  const [folderPickerTarget, setFolderPickerTarget] = useState<
    { mode: "base" } | { mode: "item"; itemId: string; currentPath: string } | null
  >(null);
  const [deletingRemote, setDeletingRemote] = useState<boolean>(false);

  const hasAutoOpenedOnboardingRef = useRef<boolean>(false);
  const settingsLoadedRef = useRef<boolean>(false);
  const baseRemoteFolderRef = useRef<string>("");
  baseRemoteFolderRef.current = baseRemoteFolder;
  const queueRef = useRef<QueueItem[]>([]);
  queueRef.current = queue;
  const lastSelectedIndexRef = useRef<number | null>(null);
  const transfersRef = useRef<ThreadCount>(8);
  transfersRef.current = transfers;
  const bwlimitRef = useRef<BandwidthLimit>("");
  bwlimitRef.current = bwlimit;
  const notifyOnCompleteRef = useRef<boolean>(true);
  notifyOnCompleteRef.current = notifyOnComplete;
  const soundOnCompleteRef = useRef<boolean>(true);
  soundOnCompleteRef.current = soundOnComplete;

  const logIdRef = useRef<number>(0);
  const completedFileIdRef = useRef<number>(0);
  const queueIdSeqRef = useRef<number>(0);
  const presetRef = useRef<Preset>("mixed");
  presetRef.current = preset;
  const jobBaselineRef = useRef<
    Record<string, { totalFiles: number; totalBytes: number }>
  >({});
  const isUploading = jobStatus === "uploading";
  const isUploadingRef = useRef<boolean>(false);
  isUploadingRef.current = isUploading;

  const appendLog = useCallback(
    (level: "warning" | "error", message: string, autoExpand = false) => {
      const clean = message.trim();
      if (!clean) return;
      logIdRef.current += 1;
      const entry: LogItem = {
        id: logIdRef.current,
        time: nowTimeLabel(),
        level,
        message: clean,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 100));
      if (autoExpand) {
        setLogsOpen(true);
      }
    },
    [],
  );

  const persistSettings = useCallback(
    async (
      nextRemote: string | null,
      nextPreset: Preset,
      nextCustomPath: string | null,
      nextBaseFolder?: string,
      nextTransfers?: ThreadCount,
      nextBwlimit?: BandwidthLimit,
      nextNotify?: boolean,
      nextSound?: boolean,
    ) => {
      if (!settingsLoadedRef.current) return;
      try {
        const effectiveBase =
          nextBaseFolder !== undefined
            ? nextBaseFolder
            : baseRemoteFolderRef.current;
        const effectiveBwlimit =
          nextBwlimit !== undefined ? nextBwlimit : bwlimitRef.current;
        const payload: AppSettings = {
          last_remote: nextRemote || null,
          default_preset: nextPreset,
          custom_rclone_path: nextCustomPath,
          last_base_folder: effectiveBase.trim() || null,
          transfers: nextTransfers ?? transfersRef.current,
          bwlimit: effectiveBwlimit || null,
          notify_on_complete: nextNotify ?? notifyOnCompleteRef.current,
          sound_on_complete: nextSound ?? soundOnCompleteRef.current,
        };
        await invoke("save_settings", { settings: payload });
      } catch {
        // Non-fatal persistence failure
      }
    },
    [],
  );

  const refreshEnvironment = useCallback(async () => {
    setEnvLoading(true);
    try {
      let savedSettings: AppSettings | null = null;
      try {
        savedSettings = await invoke<AppSettings>("get_settings");
        if (!settingsLoadedRef.current && savedSettings) {
          setPreset(savedSettings.default_preset ?? "mixed");
          setCustomRclonePath(savedSettings.custom_rclone_path ?? null);
          if (savedSettings.last_base_folder) {
            setBaseRemoteFolder(savedSettings.last_base_folder);
            baseRemoteFolderRef.current = savedSettings.last_base_folder;
          }
          if (
            savedSettings.transfers &&
            THREAD_OPTIONS.includes(savedSettings.transfers)
          ) {
            setTransfers(savedSettings.transfers);
            transfersRef.current = savedSettings.transfers;
          }
          const savedBw = savedSettings.bwlimit;
          if (
            savedBw &&
            BWLIMIT_OPTIONS.some((o) => o.value === savedBw)
          ) {
            const bw = savedBw as BandwidthLimit;
            setBwlimit(bw);
            bwlimitRef.current = bw;
          }
          if (typeof savedSettings.notify_on_complete === "boolean") {
            setNotifyOnComplete(savedSettings.notify_on_complete);
            notifyOnCompleteRef.current = savedSettings.notify_on_complete;
          }
          if (typeof savedSettings.sound_on_complete === "boolean") {
            setSoundOnComplete(savedSettings.sound_on_complete);
            soundOnCompleteRef.current = savedSettings.sound_on_complete;
          }
          settingsLoadedRef.current = true;
        }
      } catch {
        settingsLoadedRef.current = true;
      }

      try {
        const quotaSnap = await invoke<QuotaStatus>("get_quota_status");
        setQuota(quotaSnap);
      } catch {
        // Keep previous quota snapshot
      }

      const status = await invoke<RcloneStatus>("check_rclone_status", {
        customPath: savedSettings?.custom_rclone_path ?? null,
      });
      setRcloneStatus(status);

      if (status.installed) {
        try {
          const remoteList = await invoke<string[]>("list_remotes");
          setRemotes(remoteList);
          setSelectedRemote((curr) => {
            if (curr && remoteList.includes(curr)) return curr;
            const preferred = savedSettings?.last_remote;
            if (preferred && remoteList.includes(preferred)) return preferred;
            return remoteList[0] ?? "";
          });
          if (remoteList.length === 0 && !hasAutoOpenedOnboardingRef.current) {
            hasAutoOpenedOnboardingRef.current = true;
            setOnboardingOpen(true);
          }
        } catch (err) {
          setRemotes([]);
          appendLog(
            "error",
            typeof err === "string" ? err : "Không thể tải danh sách remote.",
          );
        }
      } else {
        setRemotes([]);
      }
    } catch (err) {
      setRcloneStatus({
        installed: false,
        version: null,
        resolved_path: null,
      });
      setRemotes([]);
      appendLog(
        "error",
        typeof err === "string"
          ? err
          : "Không thể kiểm tra trạng thái rclone.",
      );
    } finally {
      setEnvLoading(false);
    }
  }, [appendLog]);

  useEffect(() => {
    void refreshEnvironment();
    void getVersion()
      .then((v) => setAppVersion(v))
      .catch(() => {});

    // Silent background auto-update check 2.5s after launch
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const update = await check();
          if (update) {
            setPendingUpdate(update);
          }
        } catch {
          // Silently ignore when offline or before GitHub Releases endpoint/pubkey is configured
        }
      })();
    }, 2500);

    return () => window.clearTimeout(timer);
  }, [refreshEnvironment]);

  const handleInstallBannerUpdate = async () => {
    if (!pendingUpdate || installingUpdate || isUploading) return;
    setInstallingUpdate(true);
    setUpdateProgressPct(0);
    try {
      let downloaded = 0;
      let total = 0;
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total > 0) {
            setUpdateProgressPct(Math.min(100, (downloaded / total) * 100));
          }
        } else if (event.event === "Finished") {
          setUpdateProgressPct(100);
        }
      });
      await relaunch();
    } catch (err) {
      setInstallingUpdate(false);
      appendLog(
        "warning",
        `Không thể cài bản cập nhật v${pendingUpdate.version}: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
  };

  const addItemsToQueue = useCallback(
    (rawPaths: string[], kindHint?: "file" | "folder") => {
      const cleanedPaths = rawPaths
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      if (cleanedPaths.length === 0) return;

      const baseAtAdd = normalizeRemoteFolder(baseRemoteFolderRef.current);
      const existingPaths = new Set(
        queueRef.current.map((item) => item.localPath.toLowerCase()),
      );
      const createdItems: QueueItem[] = [];

      for (const p of cleanedPaths) {
        if (existingPaths.has(p.toLowerCase())) {
          continue;
        }
        existingPaths.add(p.toLowerCase());
        queueIdSeqRef.current += 1;
        const id = `q-${Date.now()}-${queueIdSeqRef.current}`;
        const folderName = extractFolderName(p);
        const initialIsFile = kindHint === "file";
        createdItems.push({
          id,
          localPath: p,
          folderName,
          isFile: initialIsFile,
          remoteFolder: initialIsFile
            ? baseAtAdd
            : buildAutoRemoteDest(baseAtAdd, folderName),
          userEditedDest: false,
          scan: null,
          scanning: true,
          scanError: null,
          status: "pending",
          subPhase: null,
          message: null,
          uploadedBytes: 0,
        });
      }

      if (createdItems.length === 0) return;

      queueRef.current = [...queueRef.current, ...createdItems];
      setQueue((prev) => {
        const prevPaths = new Set(prev.map((i) => i.localPath.toLowerCase()));
        const uniqueNew = createdItems.filter(
          (i) => !prevPaths.has(i.localPath.toLowerCase()),
        );
        return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : prev;
      });

      // Trigger non-blocking parallel pre-scan immediately for every newly added item
      for (const item of createdItems) {
        void (async () => {
          try {
            const summary = await invoke<FolderScanSummary>("scan_local_folder", {
              path: item.localPath,
              itemId: item.id,
            });
            setQueue((prev) =>
              prev.map((q) => {
                if (q.id !== item.id) return q;
                const nextIsFile = summary.is_file;
                const currentBase = normalizeRemoteFolder(
                  baseRemoteFolderRef.current,
                );
                const nextRemoteFolder = !q.userEditedDest
                  ? nextIsFile
                    ? currentBase
                    : buildAutoRemoteDest(currentBase, q.folderName)
                  : q.remoteFolder;
                return {
                  ...q,
                  isFile: nextIsFile,
                  remoteFolder: nextRemoteFolder,
                  scan: summary,
                  scanning: false,
                  scanError: null,
                };
              }),
            );
          } catch (err) {
            const errMsg =
              typeof err === "string" ? err : "Không thể quét đường dẫn.";
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? { ...q, scanning: false, scanError: errMsg }
                  : q,
              ),
            );
            appendLog("warning", `${item.folderName}: ${errMsg}`);
          }
        })();
      }
    },
    [appendLog],
  );

  // Smooth 1-second ETA countdown tick between 500ms rclone stats updates
  useEffect(() => {
    if (!isUploading) return;
    const timer = window.setInterval(() => {
      setProgress((prev) => {
        if (
          prev.eta_seconds === null ||
          prev.eta_seconds <= 1 ||
          prev.speed_mbps <= 0
        ) {
          return prev;
        }
        return { ...prev, eta_seconds: prev.eta_seconds - 1 };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isUploading]);

  // Subscribe to Tauri events & native folder drag-drop
  useEffect(() => {
    let unlistenProgress: (() => void) | undefined;
    let unlistenFileCompleted: (() => void) | undefined;
    let unlistenScanProgress: (() => void) | undefined;
    let unlistenJobUpdate: (() => void) | undefined;
    let unlistenQuota: (() => void) | undefined;
    let unlistenAuthExpired: (() => void) | undefined;
    let unlistenQuotaLimit: (() => void) | undefined;
    let unlistenConfirmClose: (() => void) | undefined;
    let unlistenFinished: (() => void) | undefined;
    let unlistenDragDrop: (() => void) | undefined;
    let disposed = false;

    const setupListeners = async () => {
      try {
        const uProg = await listen<UploadProgress>("upload-progress", (event) => {
          const payload = event.payload;
          const jobId = payload.job_id ?? null;

          if (jobId) {
            setActiveQueueJobId(jobId);
          }
          if (payload.sub_phase !== undefined) {
            setActiveSubPhase(payload.sub_phase ?? null);
          }
          if (payload.auth_expired) {
            setAuthExpiredBanner(true);
          }
          if (payload.limit_reached) {
            setQuotaLimitBanner(true);
          }
          if (payload.warning_or_error) {
            const isFatal = payload.limit_reached || payload.auth_expired;
            appendLog(
              isFatal ? "error" : "warning",
              payload.warning_or_error,
              isFatal,
            );
          }

          // Compute cumulative progress against original job total so Resume continues from e.g. 45/100 instead of 0/55
          setProgress((prev) => {
            const sameJob = jobId !== null && prev.job_id === jobId;

            // If rclone hasn't finished enumerating yet (0/0), preserve previous cumulative numbers on resume
            if (payload.total_files === 0 && payload.total_bytes === 0 && sameJob) {
              return {
                ...prev,
                sub_phase: payload.sub_phase ?? prev.sub_phase,
                active_transfers: payload.active_transfers,
                speed_mbps: payload.speed_mbps,
                warning_or_error: payload.warning_or_error,
                limit_reached: prev.limit_reached || payload.limit_reached,
                auth_expired: prev.auth_expired || payload.auth_expired,
              };
            }

            const qItem = jobId
              ? queueRef.current.find((q) => q.id === jobId)
              : undefined;
            const prevBase = jobId ? jobBaselineRef.current[jobId] : undefined;

            const knownTotalFiles = Math.max(
              qItem?.scan?.total_files ?? 0,
              prevBase?.totalFiles ?? 0,
              payload.total_files,
            );
            const knownTotalBytes = Math.max(
              qItem?.scan?.total_bytes ?? 0,
              prevBase?.totalBytes ?? 0,
              payload.total_bytes,
            );

            if (jobId && (knownTotalFiles > 0 || knownTotalBytes > 0)) {
              jobBaselineRef.current[jobId] = {
                totalFiles: knownTotalFiles,
                totalBytes: knownTotalBytes,
              };
            }

            let displayTransferredFiles = payload.transferred_files;
            let displayTotalFiles =
              knownTotalFiles > 0 ? knownTotalFiles : payload.total_files;

            if (
              presetRef.current === "mixed" &&
              qItem?.scan &&
              !qItem.isFile &&
              payload.sub_phase
            ) {
              const batch1Expected =
                qItem.scan.image_count + qItem.scan.other_count;
              const batch2Expected = qItem.scan.video_count;
              if (payload.sub_phase.includes("1/2")) {
                const batch1Skipped = Math.max(
                  0,
                  batch1Expected - payload.total_files,
                );
                displayTransferredFiles = Math.min(
                  displayTotalFiles,
                  batch1Skipped + payload.transferred_files,
                );
              } else if (payload.sub_phase.includes("2/2")) {
                const batch2Skipped = Math.max(
                  0,
                  batch2Expected - payload.total_files,
                );
                displayTransferredFiles = Math.min(
                  displayTotalFiles,
                  batch1Expected + batch2Skipped + payload.transferred_files,
                );
              }
            } else if (displayTotalFiles > payload.total_files) {
              const skippedFiles = displayTotalFiles - payload.total_files;
              displayTransferredFiles = Math.min(
                displayTotalFiles,
                skippedFiles + payload.transferred_files,
              );
            }

            let displayBytes = payload.bytes;
            let displayTotalBytes =
              knownTotalBytes > 0 ? knownTotalBytes : payload.total_bytes;
            if (
              presetRef.current !== "mixed" &&
              displayTotalBytes > payload.total_bytes &&
              payload.total_bytes > 0
            ) {
              const skippedBytes = displayTotalBytes - payload.total_bytes;
              displayBytes = Math.min(
                displayTotalBytes,
                skippedBytes + payload.bytes,
              );
            } else if (
              presetRef.current === "mixed" &&
              qItem?.scan &&
              !qItem.isFile &&
              displayTotalBytes > payload.total_bytes &&
              payload.total_bytes > 0
            ) {
              // In mixed mode, keep total_bytes anchored to full folder size when available
              const skippedOrOtherBatchBytes = Math.max(
                0,
                displayTotalBytes - payload.total_bytes,
              );
              const isBatch2 = Boolean(payload.sub_phase?.includes("2/2"));
              displayBytes = isBatch2
                ? Math.min(displayTotalBytes, skippedOrOtherBatchBytes + payload.bytes)
                : Math.min(displayTotalBytes, payload.bytes);
            }

            const displayPercent =
              displayTotalBytes > 0
                ? Math.min(100, (displayBytes / displayTotalBytes) * 100)
                : displayTotalFiles > 0
                  ? Math.min(100, (displayTransferredFiles / displayTotalFiles) * 100)
                  : payload.percent;

            // Keep previous ETA briefly if rclone reports null mid-transfer
            const smoothEta =
              payload.eta_seconds !== null
                ? payload.eta_seconds
                : sameJob && payload.speed_mbps > 0
                  ? prev.eta_seconds
                  : null;

            return {
              ...payload,
              bytes: displayBytes,
              total_bytes: displayTotalBytes,
              percent: displayPercent,
              transferred_files: displayTransferredFiles,
              total_files: displayTotalFiles,
              eta_seconds: smoothEta,
            };
          });
        });

        const uFileDone = await listen<CompletedFileEvent>(
          "upload-file-completed",
          (event) => {
            const f = event.payload;
            completedFileIdRef.current += 1;
            const entry: CompletedFileItem = {
              id: completedFileIdRef.current,
              jobId: f.job_id,
              name: f.name,
              sizeBytes: f.size_bytes,
              completedAt: nowTimeLabel(),
            };
            setCompletedFiles((prev) => [entry, ...prev].slice(0, 500));
          },
        );

        const uScanProg = await listen<ScanProgress>("scan-progress", (event) => {
          const { item_id, summary } = event.payload;
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item_id && q.scanning ? { ...q, scan: summary } : q,
            ),
          );
        });

        const uAuthExpired = await listen<string>("auth-expired", (event) => {
          setAuthExpiredBanner(true);
          if (event.payload) {
            appendLog("error", event.payload, true);
          }
        });

        const uQuotaLimit = await listen<string>("quota-limit", (event) => {
          setQuotaLimitBanner(true);
          if (event.payload) {
            appendLog("error", event.payload, true);
          }
        });

        const uConfirmClose = await listen("confirm-close-while-uploading", () => {
          setCloseConfirmOpen(true);
        });

        const uJob = await listen<QueueJobUpdate>("queue-job-updated", (event) => {
          const upd = event.payload;
          if (upd.status === "running") {
            setActiveQueueJobId(upd.job_id);
            setActiveSubPhase(upd.sub_phase ?? null);
            // Only reset progress numbers when transitioning to a DIFFERENT job (preserve 45/100 on Resume of same job!)
            setProgress((prev) => {
              if (prev.job_id === upd.job_id) {
                return {
                  ...prev,
                  sub_phase: upd.sub_phase,
                };
              }
              const qItem = queueRef.current.find((q) => q.id === upd.job_id);
              return {
                ...INITIAL_PROGRESS,
                job_id: upd.job_id,
                sub_phase: upd.sub_phase,
                total_files: qItem?.scan?.total_files ?? 0,
                total_bytes: qItem?.scan?.total_bytes ?? 0,
              };
            });
          } else if (upd.status === "error" && upd.message) {
            appendLog("error", upd.message, true);
          }

          setQueue((prev) =>
            prev.map((item) =>
              item.id === upd.job_id
                ? {
                    ...item,
                    status: upd.status,
                    subPhase: upd.sub_phase,
                    message: upd.message,
                    uploadedBytes: upd.uploaded_bytes,
                  }
                : item,
            ),
          );
        });

        const uQuota = await listen<QuotaStatus>("quota-updated", (event) => {
          setQuota(event.payload);
        });

        const uFin = await listen<UploadFinished>("upload-finished", (event) => {
          const fin = event.payload;
          setIsStopping(false);
          setJobStatus(fin.status);
          setActiveSubPhase(null);

          setProgress((prev) => ({
            ...prev,
            speed_mbps: 0,
            eta_seconds: null,
            percent:
              fin.status === "completed" &&
              (prev.total_bytes > 0 || prev.total_files > 0)
                ? 100
                : prev.percent,
            bytes:
              fin.status === "completed" && prev.total_bytes > 0
                ? prev.total_bytes
                : prev.bytes,
            transferred_files:
              fin.status === "completed" && prev.total_files > 0
                ? prev.total_files
                : prev.transferred_files,
            active_transfers: [],
            limit_reached: prev.limit_reached || fin.limit_reached,
            auth_expired: prev.auth_expired || fin.auth_expired,
          }));

          if (fin.auth_expired) {
            setAuthExpiredBanner(true);
          }
          if (fin.limit_reached) {
            setQuotaLimitBanner(true);
          }
          if (fin.status === "completed") {
            if (soundOnCompleteRef.current) {
              playCompletionChime();
            }
            if (notifyOnCompleteRef.current) {
              void sendDesktopNotification(
                "M26 Drive Uploader",
                "Đã tải lên hoàn tất toàn bộ hàng đợi lên Google Drive!",
              );
            }
          }
          if (fin.status === "error" && fin.message) {
            appendLog("error", fin.message, true);
          }
        });

        const uDrop = await getCurrentWebview().onDragDropEvent((event) => {
          if (isUploadingRef.current) {
            setIsDraggingOver(false);
            return;
          }
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setIsDraggingOver(true);
          } else if (payload.type === "leave") {
            setIsDraggingOver(false);
          } else if (payload.type === "drop") {
            setIsDraggingOver(false);
            if (payload.paths.length > 0) {
              addItemsToQueue(payload.paths);
            }
          }
        });

        if (disposed) {
          uProg();
          uFileDone();
          uScanProg();
          uJob();
          uQuota();
          uAuthExpired();
          uQuotaLimit();
          uConfirmClose();
          uFin();
          uDrop();
        } else {
          unlistenProgress = uProg;
          unlistenFileCompleted = uFileDone;
          unlistenScanProgress = uScanProg;
          unlistenJobUpdate = uJob;
          unlistenQuota = uQuota;
          unlistenAuthExpired = uAuthExpired;
          unlistenQuotaLimit = uQuotaLimit;
          unlistenConfirmClose = uConfirmClose;
          unlistenFinished = uFin;
          unlistenDragDrop = uDrop;
        }
      } catch {
        // Ignore if running outside Tauri webview context
      }
    };

    void setupListeners();

    return () => {
      disposed = true;
      unlistenProgress?.();
      unlistenFileCompleted?.();
      unlistenScanProgress?.();
      unlistenJobUpdate?.();
      unlistenQuota?.();
      unlistenAuthExpired?.();
      unlistenQuotaLimit?.();
      unlistenConfirmClose?.();
      unlistenFinished?.();
      unlistenDragDrop?.();
    };
  }, [addItemsToQueue, appendLog]);

  const handleRemoteChange = (nextRemote: string) => {
    setSelectedRemote(nextRemote);
    void persistSettings(nextRemote, preset, customRclonePath);
  };

  const handlePresetChange = (nextPreset: Preset) => {
    setPreset(nextPreset);
    void persistSettings(selectedRemote, nextPreset, customRclonePath);
  };

  const handleTransfersChange = (nextTransfers: ThreadCount) => {
    setTransfers(nextTransfers);
    transfersRef.current = nextTransfers;
    void persistSettings(
      selectedRemote,
      preset,
      customRclonePath,
      undefined,
      nextTransfers,
    );
  };

  const handleBwlimitChange = (nextBwlimit: BandwidthLimit) => {
    setBwlimit(nextBwlimit);
    bwlimitRef.current = nextBwlimit;
    void persistSettings(
      selectedRemote,
      preset,
      customRclonePath,
      undefined,
      undefined,
      nextBwlimit,
    );
  };

  const handleNotificationPrefsChange = (notify: boolean, sound: boolean) => {
    setNotifyOnComplete(notify);
    notifyOnCompleteRef.current = notify;
    setSoundOnComplete(sound);
    soundOnCompleteRef.current = sound;
    void persistSettings(
      selectedRemote,
      preset,
      customRclonePath,
      undefined,
      undefined,
      undefined,
      notify,
      sound,
    );
  };

  const handleSelectQueueItem = (
    e: React.MouseEvent,
    item: QueueItem,
    index: number,
  ) => {
    if (isUploading) return;

    if (e.shiftKey && lastSelectedIndexRef.current !== null) {
      const start = Math.min(lastSelectedIndexRef.current, index);
      const end = Math.max(lastSelectedIndexRef.current, index);
      const rangeIds = queue.slice(start, end + 1).map((q) => q.id);
      setSelectedQueueIds((prev) => {
        const next = e.ctrlKey || e.metaKey ? new Set(prev) : new Set<string>();
        for (const id of rangeIds) {
          next.add(id);
        }
        return next;
      });
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      setSelectedQueueIds((prev) => {
        const next = new Set(prev);
        if (next.has(item.id)) {
          next.delete(item.id);
        } else {
          next.add(item.id);
        }
        return next;
      });
      lastSelectedIndexRef.current = index;
      return;
    }

    // Plain click: toggle single selection
    setSelectedQueueIds((prev) => {
      if (prev.size === 1 && prev.has(item.id)) {
        lastSelectedIndexRef.current = null;
        return new Set();
      }
      lastSelectedIndexRef.current = index;
      return new Set([item.id]);
    });
  };

  const handleClearSelection = () => {
    setSelectedQueueIds(new Set());
    lastSelectedIndexRef.current = null;
  };

  const handleCopyLogs = async () => {
    if (logs.length === 0) return;
    const text = logs
      .map((l) => `[${l.time}] [${l.level.toUpperCase()}] ${l.message}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLogs(true);
      window.setTimeout(() => setCopiedLogs(false), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleBaseRemoteFolderChange = (nextBase: string) => {
    setBaseRemoteFolder(nextBase);
    baseRemoteFolderRef.current = nextBase;
    const cleanBase = normalizeRemoteFolder(nextBase);

    // Sync destination subfolder for all non-completed queue items that weren't manually overridden
    setQueue((prev) =>
      prev.map((item) => {
        if (item.userEditedDest || item.status === "done") {
          return item;
        }
        return {
          ...item,
          remoteFolder: item.isFile
            ? cleanBase
            : buildAutoRemoteDest(cleanBase, item.folderName),
        };
      }),
    );

    void persistSettings(selectedRemote, preset, customRclonePath, nextBase);
  };

  const handlePickFolders = async () => {
    if (isUploading) return;
    try {
      const picked = await open({
        directory: true,
        multiple: true,
        title: "Chọn một hoặc nhiều thư mục cần tải lên Google Drive",
      });
      if (Array.isArray(picked) && picked.length > 0) {
        addItemsToQueue(picked, "folder");
      }
    } catch (err) {
      appendLog(
        "error",
        typeof err === "string" ? err : "Không thể mở hộp thoại chọn thư mục.",
        true,
      );
    }
  };

  const handlePickFiles = async () => {
    if (isUploading) return;
    try {
      const picked = await open({
        directory: false,
        multiple: true,
        title: "Chọn một hoặc nhiều tệp lẻ cần tải lên Google Drive",
      });
      if (Array.isArray(picked) && picked.length > 0) {
        addItemsToQueue(picked, "file");
      }
    } catch (err) {
      appendLog(
        "error",
        typeof err === "string" ? err : "Không thể mở hộp thoại chọn tệp.",
        true,
      );
    }
  };

  const handleMoveQueueItem = (index: number, direction: -1 | 1) => {
    if (isUploading) return;
    const targetIndex = index + direction;
    setQueue((prev) => {
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, moved);
      return copy;
    });
  };

  const handleRemoveQueueItem = (id: string) => {
    if (isUploading) return;
    setQueue((prev) => prev.filter((item) => item.id !== id));
    setSelectedQueueIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleClearCompleted = () => {
    if (isUploading) return;
    setQueue((prev) => {
      const remaining = prev.filter((item) => item.status !== "done");
      const remainingIds = new Set(remaining.map((i) => i.id));
      setSelectedQueueIds((sel) => {
        const next = new Set<string>();
        for (const id of sel) {
          if (remainingIds.has(id)) next.add(id);
        }
        return next;
      });
      return remaining;
    });
  };

  const handleUpdateItemDest = (id: string, nextRemoteFolder: string) => {
    if (isUploading) return;
    setQueue((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, remoteFolder: nextRemoteFolder, userEditedDest: true }
          : item,
      ),
    );
  };

  const handleDeleteSelectedRemote = async () => {
    if (!selectedRemote || isUploading || deletingRemote) return;
    const confirmed = await ask(
      `Bạn có chắc muốn xóa tài khoản "${selectedRemote}" khỏi cấu hình rclone? (Dữ liệu trên Google Drive sẽ không bị ảnh hưởng.)`,
      {
        title: "Xác nhận xóa tài khoản",
        kind: "warning",
        okLabel: "Xóa",
        cancelLabel: "Hủy",
      },
    );
    if (!confirmed) return;

    setDeletingRemote(true);
    try {
      await invoke("delete_remote", { remoteName: selectedRemote });
      await refreshEnvironment();
    } catch (err) {
      appendLog(
        "error",
        typeof err === "string" ? err : "Không thể xóa tài khoản đã chọn.",
        true,
      );
    } finally {
      setDeletingRemote(false);
    }
  };

  const handleOnboardingSuccess = async (createdRemoteName: string) => {
    setOnboardingOpen(false);
    setAuthExpiredBanner(false);
    await refreshEnvironment();
    setSelectedRemote(createdRemoteName);
    void persistSettings(createdRemoteName, preset, customRclonePath);
  };

  const handleReconnectRemote = async () => {
    if (!selectedRemote || reconnecting) return;
    setReconnecting(true);
    try {
      await invoke("reconnect_remote", { remoteName: selectedRemote });
      setAuthExpiredBanner(false);
      await refreshEnvironment();
    } catch (err) {
      appendLog(
        "error",
        typeof err === "string"
          ? err
          : "Không thể đăng nhập lại tài khoản Google Drive.",
        true,
      );
    } finally {
      setReconnecting(false);
    }
  };

  const handleCancelReconnect = async () => {
    try {
      await invoke("cancel_onboarding");
    } catch {
      // Best-effort abort
    }
    setReconnecting(false);
  };

  const handleSettingsSaved = async (nextCustomPath: string | null) => {
    setCustomRclonePath(nextCustomPath);
    await refreshEnvironment();
  };

  const handleStartUpload = async () => {
    if (isUploading) return;
    if (!rcloneStatus?.installed) {
      appendLog("error", "Chưa tìm thấy rclone trên hệ thống.", true);
      return;
    }
    if (!selectedRemote) {
      appendLog("error", "Vui lòng chọn tài khoản Google Drive (Remote).", true);
      return;
    }
    if (queue.length === 0) {
      appendLog("error", "Vui lòng thêm ít nhất một thư mục vào hàng đợi.", true);
      return;
    }

    const selectedValidItems = queue.filter(
      (item) => selectedQueueIds.has(item.id) && !item.scanError,
    );

    const targetItems =
      selectedValidItems.length > 0
        ? selectedValidItems
        : (() => {
            const runnableItems = queue.filter(
              (item) => item.status !== "done" && !item.scanError,
            );
            return runnableItems.length > 0
              ? runnableItems
              : queue.filter((item) => !item.scanError);
          })();

    if (targetItems.length === 0) {
      appendLog(
        "error",
        "Không có mục hợp lệ nào trong hàng đợi để tải lên.",
        true,
      );
      return;
    }

    const targetIds = new Set(targetItems.map((i) => i.id));
    setQueue((prev) =>
      prev.map((item) =>
        targetIds.has(item.id)
          ? { ...item, status: "pending", subPhase: null, message: null }
          : item,
      ),
    );

    const firstTarget = targetItems[0];
    const isResumingSameJob =
      firstTarget !== undefined &&
      progress.job_id === firstTarget.id &&
      (firstTarget.status === "stopped" || firstTarget.status === "error");

    if (!isResumingSameJob) {
      setProgress({
        ...INITIAL_PROGRESS,
        job_id: firstTarget?.id ?? null,
        total_files: firstTarget?.scan?.total_files ?? 0,
        total_bytes: firstTarget?.scan?.total_bytes ?? 0,
      });
    }
    setActiveSubPhase(null);
    setActiveQueueJobId(firstTarget?.id ?? null);
    setQuotaLimitBanner(false);
    setJobStatus("uploading");
    setIsStopping(false);

    try {
      await invoke("start_queue_upload", {
        jobs: targetItems.map((item) => ({
          id: item.id,
          local_path: item.localPath,
          remote_folder: item.remoteFolder.trim(),
        })),
        remoteName: selectedRemote,
        preset,
        transfers,
        bwlimit: bwlimit || null,
      });
    } catch (err) {
      setJobStatus("error");
      appendLog(
        "error",
        typeof err === "string" ? err : "Không thể bắt đầu hàng đợi tải lên.",
        true,
      );
    }
  };

  const handleStopUpload = async () => {
    if (!isUploading || isStopping) return;
    setIsStopping(true);
    try {
      await invoke("stop_upload");
    } catch (err) {
      setIsStopping(false);
      appendLog(
        "error",
        typeof err === "string" ? err : "Không thể dừng tiến trình tải lên.",
        true,
      );
    }
  };

  const rcloneTooltip = envLoading
    ? "Đang kiểm tra rclone..."
    : rcloneStatus?.installed
      ? `rclone ${rcloneStatus.version ?? "đã sẵn sàng"}${rcloneStatus.resolved_path ? ` · ${rcloneStatus.resolved_path}` : ""}`
      : "Chưa tìm thấy rclone trên hệ thống (mở Cài đặt để chọn đường dẫn)";

  const quotaUsedGB = formatGB(quota.uploaded_bytes_24h, 1);
  const quotaPct =
    quota.limit_bytes > 0
      ? Math.min(100, (quota.uploaded_bytes_24h / quota.limit_bytes) * 100)
      : 0;

  const quotaStyle =
    quota.status === "limit"
      ? {
          box: "border-red-500/40 bg-red-500/10 text-red-300",
          bar: "bg-red-400",
          icon: "text-red-400",
        }
      : quota.status === "warn"
        ? {
            box: "border-amber-500/40 bg-amber-500/10 text-amber-300",
            bar: "bg-amber-400",
            icon: "text-amber-400",
          }
        : {
            box: "border-[#232730] bg-[#0d0f12] text-zinc-200",
            bar: "bg-cyan-400",
            icon: "text-cyan-400",
          };

  const selectedValidCount = queue.filter(
    (q) => selectedQueueIds.has(q.id) && !q.scanError,
  ).length;
  const pendingOrRetryCount = queue.filter(
    (q) => q.status !== "done" && !q.scanError,
  ).length;
  const resumableCount = queue.filter(
    (q) => (q.status === "stopped" || q.status === "error") && !q.scanError,
  ).length;
  const validCount = queue.filter((q) => !q.scanError).length;

  const canStart =
    !isUploading &&
    Boolean(rcloneStatus?.installed) &&
    Boolean(selectedRemote) &&
    (selectedValidCount > 0 || validCount > 0);

  const activeQueueItem =
    queue.find((q) => q.id === activeQueueJobId) ??
    queue.find((q) => q.status === "running") ??
    null;

  const displaySubPhase =
    activeSubPhase ?? progress.sub_phase ?? activeQueueItem?.subPhase ?? null;

  const activeThreadMax = transfers;

  const statusMeta: Record<
    JobStatus,
    { label: string; badgeClass: string; barClass: string }
  > = {
    idle: {
      label: "Sẵn sàng",
      badgeClass: "border-[#232730] bg-[#0d0f12] text-zinc-400",
      barClass: "bg-cyan-500",
    },
    uploading: {
      label: isStopping ? "Đang dừng..." : "Đang tải lên",
      badgeClass: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
      barClass: "bg-cyan-400",
    },
    completed: {
      label: "Hoàn tất",
      badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
      barClass: "bg-emerald-400",
    },
    cancelled: {
      label: "Đã dừng",
      badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-300",
      barClass: "bg-amber-400",
    },
    error: {
      label: "Gián đoạn / Lỗi",
      badgeClass: "border-red-500/30 bg-red-500/10 text-red-300",
      barClass: "bg-red-400",
    },
  };

  const currentStatus = statusMeta[jobStatus];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0d0f12] text-zinc-100 select-none">
      {/* Top Studio Header Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#232730] bg-[#15181e] px-3.5">
        <div className="flex items-center gap-2">
          <img
            src={appLogo}
            alt="M26 Drive Uploader"
            className="h-7 w-7 rounded-md object-cover"
          />
          <div className="flex items-baseline gap-2">
            <h1 className="text-sm font-semibold tracking-tight text-zinc-100">
              M26 Drive Uploader
            </h1>
            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
              v{appVersion}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* 24h Rolling Google Quota Meter */}
          <div
            className={`flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs ${quotaStyle.box}`}
            title="Hạn mức tải lên Google Drive trong 24 giờ gần nhất (cảnh báo từ 650 GB, giới hạn an toàn 740/750 GB)"
          >
            <ShieldCheck className={`h-3.5 w-3.5 shrink-0 ${quotaStyle.icon}`} />
            <span className="text-[11px] text-zinc-400">24h:</span>
            <span className="font-mono text-xs font-semibold tabular-nums">
              {quotaUsedGB} / 750 GB
            </span>
            <div className="h-1.5 w-14 overflow-hidden rounded-full bg-[#15181e]">
              <div
                className={`h-full transition-all duration-300 ${quotaStyle.bar}`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>
          </div>

          {/* Compact Engine Status Pill (hover for rclone version & path) */}
          <div
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${
              envLoading
                ? "border-[#232730] bg-[#0d0f12] text-zinc-400"
                : rcloneStatus?.installed
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-300"
            }`}
            title={rcloneTooltip}
          >
            {rcloneStatus?.installed ? (
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span>
              {envLoading
                ? "Đang kiểm tra..."
                : rcloneStatus?.installed
                  ? "Sẵn sàng"
                  : "Thiếu rclone"}
            </span>
          </div>

          {/* Add Account Button */}
          <button
            type="button"
            onClick={() => setOnboardingOpen(true)}
            disabled={isUploading}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            Thêm tài khoản
          </button>

          {/* Settings Button */}
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            disabled={isUploading}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[#232730] bg-[#0d0f12] text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-40"
            title="Cài đặt (Đường dẫn rclone tùy chỉnh)"
            aria-label="Cài đặt"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          {/* Refresh Environment Button */}
          <button
            type="button"
            onClick={() => void refreshEnvironment()}
            disabled={envLoading || isUploading}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[#232730] bg-[#0d0f12] text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-40"
            title="Làm mới trạng thái rclone, hạn mức và danh sách remote"
            aria-label="Làm mới"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${envLoading ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </header>

      {/* Auto-Update Available Banner */}
      {pendingUpdate && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-cyan-500/40 bg-cyan-500/15 px-4 py-2 text-xs text-cyan-100">
          <div className="flex min-w-0 items-center gap-2">
            <Download className="h-4 w-4 shrink-0 text-cyan-300" />
            <span className="truncate font-medium">
              Đã có phiên bản mới{" "}
              <span className="font-mono font-bold text-cyan-200">
                v{pendingUpdate.version}
              </span>
              {installingUpdate
                ? ` — Đang tải về (${Math.round(updateProgressPct)}%)...`
                : " — Bấm cập nhật để nâng cấp tự động."}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={installingUpdate || isUploading}
              onClick={() => void handleInstallBannerUpdate()}
              title={
                isUploading
                  ? "Vui lòng dừng tiến trình tải lên trước khi cập nhật"
                  : undefined
              }
              className="inline-flex items-center gap-1.5 rounded bg-cyan-400 px-3 py-1 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-300 disabled:opacity-50"
            >
              {installingUpdate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {installingUpdate ? "Đang cài đặt..." : "Cập nhật ngay"}
            </button>
            {!installingUpdate && (
              <button
                type="button"
                onClick={() => setPendingUpdate(null)}
                className="rounded p-0.5 text-cyan-300/70 hover:text-cyan-100"
                aria-label="Để sau"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Resilience Alert Banners (Auth Expired 1-Click Reconnect & 750GB Quota Limit) */}
      {authExpiredBanner && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/15 px-4 py-2 text-xs text-amber-200">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="truncate font-medium">
              Phiên đăng nhập Google đã hết hạn sau 7 ngày
              {selectedRemote ? ` (${selectedRemote})` : ""}. Bấm để làm mới token mà
              không cần nhập lại Client ID.
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {reconnecting ? (
              <>
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-amber-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Đang chờ trình duyệt...
                </span>
                <button
                  type="button"
                  onClick={() => void handleCancelReconnect()}
                  className="rounded border border-amber-500/40 bg-[#0d0f12]/70 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-[#0d0f12]"
                >
                  Hủy
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={!selectedRemote}
                onClick={() => void handleReconnectRemote()}
                className="inline-flex items-center gap-1.5 rounded bg-amber-400 px-3 py-1 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
              >
                <LogIn className="h-3.5 w-3.5" />
                Đăng nhập lại
              </button>
            )}
            <button
              type="button"
              onClick={() => setAuthExpiredBanner(false)}
              className="rounded p-0.5 text-amber-300/70 hover:text-amber-100"
              aria-label="Đóng thông báo"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {quotaLimitBanner && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-red-500/40 bg-red-500/15 px-4 py-2 text-xs text-red-200">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-red-400" />
            <span className="truncate font-medium">
              Google Drive đã chạm ngưỡng 750GB/ngày, vui lòng đợi 24h. Các thư mục còn
              lại trong hàng đợi đã được tạm dừng an toàn.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setQuotaLimitBanner(false)}
            className="shrink-0 rounded p-0.5 text-red-300/70 hover:text-red-100"
            aria-label="Đóng thông báo"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* STEP 1: Horizontal Destination Bar (Account + Drive Folder) */}
      <section className="flex shrink-0 items-center gap-3 border-b border-[#232730] bg-[#15181e]/90 px-3.5 py-2">
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
            BƯỚC 1
          </span>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Nơi lưu
          </span>
        </div>

        <div className="h-4 w-px shrink-0 bg-[#232730]" />

        {/* Account Selector */}
        <div className="flex w-[240px] shrink-0 items-center gap-1.5">
          <label
            htmlFor="remote-select"
            className="shrink-0 text-xs text-zinc-400"
          >
            Tài khoản:
          </label>
          <select
            id="remote-select"
            value={selectedRemote}
            onChange={(e) => handleRemoteChange(e.target.value)}
            disabled={isUploading || remotes.length === 0}
            className="min-w-0 flex-1 rounded border border-[#232730] bg-[#0d0f12] px-2 py-1 text-xs font-medium text-zinc-100 outline-none transition-colors focus:border-cyan-500/60 disabled:opacity-50"
          >
            {remotes.length === 0 ? (
              <option value="">Chưa kết nối tài khoản</option>
            ) : (
              remotes.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))
            )}
          </select>
          {selectedRemote && (
            <button
              type="button"
              onClick={() => void handleDeleteSelectedRemote()}
              disabled={isUploading || deletingRemote}
              className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded border border-[#232730] bg-[#0d0f12] text-zinc-500 transition-colors hover:border-red-500/40 hover:text-red-400 disabled:opacity-40"
              title={`Xóa tài khoản ${selectedRemote}`}
              aria-label={`Xóa tài khoản ${selectedRemote}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Base Drive Destination Folder */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <label
            htmlFor="base-remote-folder"
            className="shrink-0 text-xs text-zinc-400"
          >
            Thư mục trên Drive:
          </label>
          <input
            id="base-remote-folder"
            type="text"
            value={baseRemoteFolder}
            onChange={(e) => handleBaseRemoteFolderChange(e.target.value)}
            disabled={isUploading}
            placeholder="Để trống = My Drive (hoặc bấm Duyệt)"
            className="min-w-0 flex-1 rounded border border-[#232730] bg-[#0d0f12] px-2.5 py-1 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 outline-none transition-colors focus:border-cyan-500/60 disabled:opacity-50 select-text"
          />
          <button
            type="button"
            onClick={() => setFolderPickerTarget({ mode: "base" })}
            disabled={
              isUploading || !selectedRemote || !rcloneStatus?.installed
            }
            className="inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded border border-[#232730] bg-[#0d0f12] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-40"
            title="Duyệt chọn thư mục đích trên Google Drive"
          >
            <FolderSearch className="h-3.5 w-3.5 text-cyan-400" />
            Duyệt Drive
          </button>
        </div>
      </section>

      {/* Main Two-Column Studio Workspace (Step 2 Left | Step 3 Right) */}
      <main className="flex min-h-0 flex-1 gap-3 p-3">
        {/* STEP 2 — Left Column: Dedicated Queue & Upload Actions */}
        <section className="flex w-[410px] shrink-0 flex-col rounded-lg border border-[#232730] bg-[#15181e] p-3">
          {/* Step 2 Header */}
          <div className="mb-2 flex shrink-0 items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                BƯỚC 2
              </span>
              <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                Chọn tệp / thư mục
              </span>
              <span className="rounded bg-[#0d0f12] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-cyan-300">
                {queue.length}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void handlePickFiles()}
                disabled={isUploading}
                className="inline-flex items-center gap-1 rounded border border-[#232730] bg-[#0d0f12] px-2 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-40"
              >
                <FilePlus className="h-3.5 w-3.5 text-cyan-400" />
                Tệp lẻ
              </button>
              <button
                type="button"
                onClick={() => void handlePickFolders()}
                disabled={isUploading}
                className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[11px] font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-40"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Thư mục
              </button>
            </div>
          </div>

          {/* Selection / Utility Sub-bar (shown when items selected or completed) */}
          {!isUploading &&
            (selectedValidCount > 0 || queue.some((q) => q.status === "done")) && (
              <div className="mb-1.5 flex shrink-0 items-center justify-between text-[11px]">
                {selectedValidCount > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium text-cyan-300">
                      Đang chọn {selectedValidCount} mục
                    </span>
                    <button
                      type="button"
                      onClick={handleClearSelection}
                      className="rounded border border-[#232730] bg-[#0d0f12] px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-zinc-100"
                    >
                      Bỏ chọn
                    </button>
                  </div>
                ) : (
                  <span className="text-[10px] text-zinc-500">
                    Mẹo: Ctrl / Shift + Click để chọn nhiều mục
                  </span>
                )}
                {queue.some((q) => q.status === "done") && (
                  <button
                    type="button"
                    onClick={handleClearCompleted}
                    className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[#0d0f12] hover:text-zinc-200"
                  >
                    Xóa mục đã xong
                  </button>
                )}
              </div>
            )}

          {/* Spacious Dropzone / Queue Items Container */}
          <div
            className={`min-h-0 flex-1 overflow-y-auto rounded-md border p-1.5 transition-colors ${
              isDraggingOver
                ? "border-dashed border-cyan-400 bg-cyan-500/10"
                : "border-[#232730] bg-[#0d0f12]"
            }`}
          >
            {queue.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center rounded border border-dashed border-[#232730] p-5 text-center">
                <FolderOpen className="mb-2.5 h-8 w-8 text-cyan-400/80" />
                <p className="text-xs font-semibold text-zinc-200">
                  Kéo thả thư mục hoặc tệp lẻ vào đây
                </p>
                <p className="mt-1 max-w-[260px] text-[11px] leading-relaxed text-zinc-500">
                  Tự động đếm số lượng Ảnh/Video, tính dung lượng và điền sẵn nơi lưu
                  trên Google Drive.
                </p>
                <div className="mt-3.5 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => void handlePickFolders()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-40"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    Chọn thư mục
                  </button>
                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => void handlePickFiles()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#232730] bg-[#15181e] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-40"
                  >
                    <FilePlus className="h-3.5 w-3.5 text-cyan-400" />
                    Chọn tệp lẻ
                  </button>
                </div>
              </div>
            ) : (
              <ul className="space-y-1.5">
                {queue.map((item, idx) => {
                  const badge = QUEUE_STATUS_META[item.status];
                  const isSelected = selectedQueueIds.has(item.id);
                  return (
                    <li
                      key={item.id}
                      onClick={(e) => handleSelectQueueItem(e, item, idx)}
                      className={`rounded border p-2 transition-all ${
                        !isUploading ? "cursor-pointer" : ""
                      } ${
                        item.status === "running"
                          ? "border-cyan-500/60 bg-[#15181e]"
                          : isSelected
                            ? "border-cyan-400 bg-cyan-500/12 ring-1 ring-cyan-400/35"
                            : "border-[#232730] bg-[#15181e]/75 hover:border-zinc-600/80"
                      }`}
                    >
                      {/* Row 1: Folder/File Name, Status Badge, Reorder & Remove */}
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          {isSelected && (
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-cyan-400 text-zinc-950">
                              <Check className="h-3 w-3 stroke-[3]" />
                            </span>
                          )}
                          {item.isFile ? (
                            item.scan?.video_count ? (
                              <Film className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                            ) : item.scan?.image_count ? (
                              <ImageIcon className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                            ) : (
                              <File className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                            )
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                          )}
                          <span
                            className={`truncate text-xs font-semibold ${
                              isSelected ? "text-cyan-100" : "text-zinc-100"
                            }`}
                            title={item.localPath}
                          >
                            {item.folderName}
                          </span>
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.badgeClass}`}
                            title={item.message ?? undefined}
                          >
                            {badge.label}
                          </span>

                          <button
                            type="button"
                            disabled={isUploading || idx === 0}
                            onClick={() => handleMoveQueueItem(idx, -1)}
                            className="rounded p-0.5 text-zinc-500 hover:bg-[#0d0f12] hover:text-zinc-200 disabled:opacity-25"
                            title="Đưa lên trên"
                            aria-label="Đưa lên trên"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={isUploading || idx === queue.length - 1}
                            onClick={() => handleMoveQueueItem(idx, 1)}
                            className="rounded p-0.5 text-zinc-500 hover:bg-[#0d0f12] hover:text-zinc-200 disabled:opacity-25"
                            title="Đưa xuống dưới"
                            aria-label="Đưa xuống dưới"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={isUploading}
                            onClick={() => handleRemoveQueueItem(item.id)}
                            className="rounded p-0.5 text-zinc-500 hover:bg-red-500/15 hover:text-red-400 disabled:opacity-25"
                            title="Xóa khỏi hàng đợi"
                            aria-label="Xóa khỏi hàng đợi"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Row 2: Pre-scanned Summary */}
                      <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                        {item.scanning ? (
                          <span className="inline-flex items-center gap-1 text-zinc-400">
                            <Loader2 className="h-3 w-3 animate-spin text-cyan-400" />
                            {item.scan && item.scan.total_files > 0
                              ? `Đang quét: ${item.scan.total_files.toLocaleString("vi-VN")} tệp · ${formatCompactSize(item.scan.total_bytes)}...`
                              : "Đang quét dung lượng..."}
                          </span>
                        ) : item.scanError ? (
                          <span className="truncate text-red-400">
                            {item.scanError}
                          </span>
                        ) : item.scan ? (
                          item.isFile ? (
                            <span className="truncate text-zinc-400">
                              {item.scan.video_count > 0
                                ? "Tệp Video"
                                : item.scan.image_count > 0
                                  ? "Tệp Ảnh"
                                  : "Tệp lẻ"}{" "}
                              ·{" "}
                              <span className="text-cyan-300">
                                {formatCompactSize(item.scan.total_bytes)}
                              </span>
                            </span>
                          ) : (
                            <span className="truncate text-zinc-400">
                              <span className="text-zinc-200">
                                {item.scan.image_count}
                              </span>{" "}
                              ảnh ·{" "}
                              <span className="text-zinc-200">
                                {item.scan.video_count}
                              </span>{" "}
                              video
                              {item.scan.other_count > 0
                                ? ` · ${item.scan.other_count} khác`
                                : ""}{" "}
                              ·{" "}
                              <span className="text-cyan-300">
                                {formatCompactSize(item.scan.total_bytes)}
                              </span>
                            </span>
                          )
                        ) : null}

                        {item.subPhase && item.status === "running" && (
                          <span className="shrink-0 text-[10px] font-medium text-cyan-300">
                            {item.subPhase}
                          </span>
                        )}
                      </div>

                      {/* Row 3: Individual Destination Subfolder Input */}
                      <div
                        className="mt-1.5 flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                          {selectedRemote ? `${selectedRemote}:` : "Đích:"}
                        </span>
                        <input
                          type="text"
                          value={item.remoteFolder}
                          onChange={(e) =>
                            handleUpdateItemDest(item.id, e.target.value)
                          }
                          disabled={isUploading}
                          placeholder="Thư mục gốc (My Drive)"
                          className="min-w-0 flex-1 rounded border border-[#232730] bg-[#0d0f12] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 outline-none focus:border-cyan-500/60 disabled:opacity-60 select-text"
                        />
                        <button
                          type="button"
                          disabled={
                            isUploading ||
                            !selectedRemote ||
                            !rcloneStatus?.installed
                          }
                          onClick={() =>
                            setFolderPickerTarget({
                              mode: "item",
                              itemId: item.id,
                              currentPath: item.remoteFolder,
                            })
                          }
                          className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded border border-[#232730] bg-[#0d0f12] text-zinc-400 hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-40"
                          title="Chọn thư mục đích trên Drive cho mục này"
                        >
                          <FolderSearch className="h-3 w-3" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Action Buttons */}
          <div className="mt-2.5 flex shrink-0 items-center gap-2 border-t border-[#232730] pt-2.5">
            {!isUploading && selectedValidCount > 0 ? (
              <button
                type="button"
                onClick={() => void handleStartUpload()}
                disabled={!canStart}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-cyan-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                title="Chỉ tải lên các mục đang được chọn trong hàng đợi"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Upload mục đã chọn
                <span className="font-mono text-[11px] tabular-nums">
                  ({selectedValidCount})
                </span>
              </button>
            ) : !isUploading && resumableCount > 0 ? (
              <button
                type="button"
                onClick={() => void handleStartUpload()}
                disabled={!canStart}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                title="Tự động bỏ qua các tệp đã tải lên trùng khớp trên Google Drive"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Tiếp tục (Resume)
                <span className="font-mono text-[11px] tabular-nums">
                  ({pendingOrRetryCount})
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleStartUpload()}
                disabled={!canStart}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-cyan-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Bắt đầu Upload
                {validCount > 0 && (
                  <span className="font-mono text-[11px] tabular-nums">
                    ({pendingOrRetryCount > 0 ? pendingOrRetryCount : validCount})
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleStopUpload()}
              disabled={!isUploading || isStopping}
              className="flex items-center justify-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/15 px-3.5 py-2 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/25 disabled:cursor-not-allowed disabled:border-[#232730] disabled:bg-[#0d0f12] disabled:text-zinc-600"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Dừng
            </button>
          </div>
        </section>

        {/* STEP 3 — Right Column: Speed Controls + Live Dashboard */}
        <section className="flex min-w-0 flex-1 flex-col gap-2.5">
          {/* Speed & Preset Controls Bar */}
          <div className="shrink-0 rounded-lg border border-[#232730] bg-[#15181e] p-2.5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                  BƯỚC 3
                </span>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                  Tốc độ &amp; Tiến độ
                </span>
              </div>
            </div>

            {/* 3-Column Segmented Preset Toggle */}
            <div className="grid grid-cols-3 gap-1 rounded-md border border-[#232730] bg-[#0d0f12] p-1">
              <button
                type="button"
                disabled={isUploading}
                onClick={() => handlePresetChange("mixed")}
                title="Hỗn hợp thông minh: Tự tách Ảnh RAW/JPG và Video thành 2 đợt tối ưu"
                className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                  preset === "mixed"
                    ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                    : "border border-transparent text-zinc-400 hover:bg-[#15181e] hover:text-zinc-200"
                } disabled:opacity-60`}
              >
                <Sparkles
                  className={`h-3.5 w-3.5 shrink-0 ${
                    preset === "mixed" ? "text-cyan-400" : "text-zinc-500"
                  }`}
                />
                <span className="truncate">Tự động (Ảnh+Video)</span>
              </button>

              <button
                type="button"
                disabled={isUploading}
                onClick={() => handlePresetChange("images")}
                title="Tối ưu cho Ảnh RAW/JPG (chunk 16MB)"
                className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                  preset === "images"
                    ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                    : "border border-transparent text-zinc-400 hover:bg-[#15181e] hover:text-zinc-200"
                } disabled:opacity-60`}
              >
                <ImageIcon
                  className={`h-3.5 w-3.5 shrink-0 ${
                    preset === "images" ? "text-cyan-400" : "text-zinc-500"
                  }`}
                />
                <span className="truncate">Ảnh RAW/JPG</span>
              </button>

              <button
                type="button"
                disabled={isUploading}
                onClick={() => handlePresetChange("videos")}
                title="Tối ưu cho Video 4K/FHD dung lượng lớn (chunk 64MB)"
                className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                  preset === "videos"
                    ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                    : "border border-transparent text-zinc-400 hover:bg-[#15181e] hover:text-zinc-200"
                } disabled:opacity-60`}
              >
                <Film
                  className={`h-3.5 w-3.5 shrink-0 ${
                    preset === "videos" ? "text-cyan-400" : "text-zinc-500"
                  }`}
                />
                <span className="truncate">Video 4K/FHD</span>
              </button>
            </div>
          </div>

          {/* Overall Progress & Telemetry Panel */}
          <div className="shrink-0 rounded-lg border border-[#232730] bg-[#15181e] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Tiến độ
                </span>
                <span
                  className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium ${currentStatus.badgeClass}`}
                >
                  {currentStatus.label}
                </span>
                {displaySubPhase && isUploading && (
                  <span className="truncate rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-cyan-300">
                    {displaySubPhase}
                  </span>
                )}
                {activeQueueItem && isUploading && (
                  <span
                    className="truncate text-xs text-zinc-400"
                    title={activeQueueItem.localPath}
                  >
                    · {activeQueueItem.folderName}
                  </span>
                )}
              </div>
              <span className="shrink-0 font-mono text-base font-bold tabular-nums text-cyan-300">
                {progress.percent.toFixed(1)}%
              </span>
            </div>

            {/* Overall Progress Bar */}
            <div className="mb-3 h-2.5 w-full overflow-hidden rounded-full border border-[#232730] bg-[#0d0f12]">
              <div
                className={`h-full transition-all duration-300 ${currentStatus.barClass}`}
                style={{
                  width: `${Math.min(100, Math.max(0, progress.percent))}%`,
                }}
              />
            </div>

            {/* Telemetry Stats Grid */}
            <div className="grid grid-cols-4 gap-2">
              <div className="rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Tốc độ
                </div>
                <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-cyan-300">
                  {progress.speed_mbps.toFixed(2)} MB/s
                </div>
              </div>

              <div className="rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Dung lượng (GB)
                </div>
                <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-zinc-100">
                  {formatGB(progress.bytes)} / {formatGB(progress.total_bytes)}
                </div>
              </div>

              <div className="rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Số tệp
                </div>
                <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-zinc-100">
                  {progress.transferred_files} / {progress.total_files}
                </div>
              </div>

              <div className="rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Thời gian còn lại
                </div>
                <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-zinc-100">
                  {formatEta(progress.eta_seconds)}
                </div>
              </div>
            </div>

            {/* Thread Count & Bandwidth Limit Bar */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Số luồng
                </span>
                <div className="flex items-center gap-1">
                  {THREAD_OPTIONS.map((count) => (
                    <button
                      key={count}
                      type="button"
                      disabled={isUploading}
                      onClick={() => handleTransfersChange(count)}
                      className={`min-w-[26px] rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                        transfers === count
                          ? "border border-cyan-500/50 bg-cyan-500/20 text-cyan-200"
                          : "border border-transparent bg-[#15181e] text-zinc-400 hover:text-zinc-100"
                      } disabled:opacity-50`}
                    >
                      {count}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Băng thông
                </span>
                <div className="flex items-center gap-1">
                  {BWLIMIT_OPTIONS.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      disabled={isUploading}
                      onClick={() => handleBwlimitChange(opt.value)}
                      title={
                        opt.value
                          ? `Giới hạn tốc độ tải lên tối đa ${opt.value}B/s (--bwlimit ${opt.value})`
                          : "Không giới hạn tốc độ mạng"
                      }
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                        bwlimit === opt.value
                          ? "border border-cyan-500/50 bg-cyan-500/20 text-cyan-200"
                          : "border border-transparent bg-[#15181e] text-zinc-400 hover:text-zinc-100"
                      } disabled:opacity-50`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Tabbed Transfer List: Active Uploads vs Completed Files */}
          <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-[#232730] bg-[#15181e] p-3">
            <div className="mb-2 flex shrink-0 items-center justify-between gap-2 border-b border-[#232730] pb-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setTransferTab("active")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    transferTab === "active"
                      ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                      : "border border-transparent text-zinc-400 hover:bg-[#0d0f12] hover:text-zinc-200"
                  }`}
                >
                  <Layers className="h-3.5 w-3.5 text-cyan-400" />
                  Tệp đang tải lên
                  <span className="rounded bg-[#0d0f12] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-cyan-300">
                    {progress.active_transfers.length}/{activeThreadMax}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setTransferTab("completed")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    transferTab === "completed"
                      ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                      : "border border-transparent text-zinc-400 hover:bg-[#0d0f12] hover:text-zinc-200"
                  }`}
                >
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  Tệp đã tải xong
                  <span className="rounded bg-[#0d0f12] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-emerald-300">
                    {completedFiles.length}
                  </span>
                </button>
              </div>

              {transferTab === "completed" && completedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCompletedFiles([])}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-[#0d0f12] hover:text-zinc-300"
                  title="Xóa danh sách tệp đã tải xong"
                >
                  <Trash2 className="h-3 w-3" />
                  Xóa
                </button>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
              {transferTab === "active" ? (
                progress.active_transfers.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
                    {isUploading ? (
                      <p>
                        {displaySubPhase
                          ? `${displaySubPhase} — Đang đối chiếu tệp với Drive...`
                          : "Đang kiểm tra tệp và khởi tạo luồng tải..."}
                      </p>
                    ) : jobStatus === "completed" ? (
                      <p className="text-emerald-400">
                        Tất cả mục đã chọn đã được tải lên thành công.
                      </p>
                    ) : jobStatus === "cancelled" ? (
                      <p className="text-amber-300/90">
                        Đã tạm dừng ở{" "}
                        <span className="font-mono font-semibold tabular-nums">
                          {progress.transferred_files} / {progress.total_files}
                        </span>{" "}
                        tệp. Bấm{" "}
                        <span className="text-emerald-300">Tiếp tục (Resume)</span>{" "}
                        để tải tiếp phần còn lại.
                      </p>
                    ) : (
                      <p>
                        Thêm tệp hoặc thư mục ở Bước 2 rồi bấm{" "}
                        <span className="text-zinc-300">Bắt đầu Upload</span>.
                      </p>
                    )}
                  </div>
                ) : (
                  <ul className="space-y-1.5">
                    {progress.active_transfers.map((file, idx) => (
                      <li
                        key={`${file.name}-${idx}`}
                        className="rounded border border-[#232730] bg-[#0d0f12] px-2.5 py-1.5"
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                          <span
                            className="min-w-0 flex-1 truncate font-medium text-zinc-200"
                            title={file.name}
                          >
                            {file.name}
                          </span>
                          <div className="flex shrink-0 items-center gap-2.5 font-mono text-[11px] tabular-nums">
                            <span className="text-zinc-500">
                              {formatFileSize(file.size_bytes)}
                            </span>
                            <span className="text-cyan-400">
                              {file.speed_mbps.toFixed(1)} MB/s
                            </span>
                            <span className="w-9 text-right text-zinc-200">
                              {Math.round(file.percent)}%
                            </span>
                          </div>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-[#15181e]">
                          <div
                            className="h-full bg-cyan-400 transition-all duration-300"
                            style={{
                              width: `${Math.min(100, Math.max(0, file.percent))}%`,
                            }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )
              ) : completedFiles.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
                  <p>Chưa có tệp nào hoàn tất trong phiên này.</p>
                </div>
              ) : (
                <ul className="space-y-1">
                  {completedFiles.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded border border-[#232730] bg-[#0d0f12] px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span
                          className="truncate font-medium text-zinc-200"
                          title={item.name}
                        >
                          {item.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5 font-mono text-[11px] tabular-nums">
                        <span className="text-zinc-400">
                          {formatFileSize(item.sizeBytes)}
                        </span>
                        <span className="text-zinc-500">{item.completedAt}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Compact Collapsible Log Drawer */}
          <div className="shrink-0 rounded-lg border border-[#232730] bg-[#15181e]">
            <div className="flex items-center justify-between px-3 py-2">
              <button
                type="button"
                onClick={() => setLogsOpen((prev) => !prev)}
                className="flex flex-1 items-center gap-2 text-left text-xs"
              >
                <AlertTriangle
                  className={`h-3.5 w-3.5 ${
                    logs.some((l) => l.level === "error")
                      ? "text-red-400"
                      : logs.length > 0
                        ? "text-amber-400"
                        : "text-zinc-500"
                  }`}
                />
                <span className="font-semibold text-zinc-300">
                  Nhật ký Cảnh báo &amp; Lỗi
                </span>
                <span className="rounded bg-[#0d0f12] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                  {logs.length}
                </span>
                {logsOpen ? (
                  <ChevronDown className="ml-auto h-3.5 w-3.5 text-zinc-400" />
                ) : (
                  <ChevronUp className="ml-auto h-3.5 w-3.5 text-zinc-400" />
                )}
              </button>

              {logs.length > 0 && (
                <div className="ml-2 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleCopyLogs()}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[#0d0f12] hover:text-zinc-200"
                    title="Sao chép nhật ký"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedLogs ? "Đã chép" : "Sao chép"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-[#0d0f12] hover:text-zinc-300"
                    title="Xoá nhật ký"
                  >
                    <Trash2 className="h-3 w-3" />
                    Xoá
                  </button>
                </div>
              )}
            </div>

            {logsOpen && (
              <div className="max-h-28 overflow-y-auto border-t border-[#232730] bg-[#0d0f12] px-3 py-2 font-mono text-[11px] select-text">
                {logs.length === 0 ? (
                  <p className="text-zinc-500">
                    Không có cảnh báo hoặc lỗi nào được ghi nhận.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {logs.map((item) => (
                      <li key={item.id} className="flex items-start gap-2">
                        <span className="shrink-0 tabular-nums text-zinc-500">
                          [{item.time}]
                        </span>
                        <span
                          className={
                            item.level === "error"
                              ? "break-all text-red-300"
                              : "break-all text-amber-300"
                          }
                        >
                          {item.message}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Modals */}
      <OnboardingModal
        isOpen={onboardingOpen}
        rcloneInstalled={Boolean(rcloneStatus?.installed)}
        onClose={() => setOnboardingOpen(false)}
        onSuccess={(createdRemoteName) =>
          void handleOnboardingSuccess(createdRemoteName)
        }
      />

      <RemoteFolderPickerModal
        isOpen={folderPickerTarget !== null}
        remoteName={selectedRemote}
        initialPath={
          folderPickerTarget?.mode === "item"
            ? folderPickerTarget.currentPath
            : baseRemoteFolder
        }
        onClose={() => setFolderPickerTarget(null)}
        onSelect={(pickedPath) => {
          if (folderPickerTarget?.mode === "item") {
            handleUpdateItemDest(folderPickerTarget.itemId, pickedPath);
          } else {
            handleBaseRemoteFolderChange(pickedPath);
          }
        }}
      />

      <SettingsModal
        isOpen={settingsOpen}
        appVersion={appVersion}
        isUploading={isUploading}
        currentRemote={selectedRemote}
        currentPreset={preset}
        currentBaseFolder={baseRemoteFolder}
        currentTransfers={transfers}
        currentBwlimit={bwlimit}
        notifyOnComplete={notifyOnComplete}
        soundOnComplete={soundOnComplete}
        customRclonePath={customRclonePath}
        rcloneStatus={rcloneStatus}
        onClose={() => setSettingsOpen(false)}
        onSaved={(nextPath) => void handleSettingsSaved(nextPath)}
        onNotificationPrefsChange={handleNotificationPrefsChange}
      />

      <CloseConfirmModal
        isOpen={closeConfirmOpen}
        onKeepUploading={() => setCloseConfirmOpen(false)}
      />
    </div>
  );
}

export default App;
