import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Download,
  FolderOpen,
  Loader2,
  RefreshCw,
  RotateCcw,
  Settings,
  Terminal,
  Volume2,
  X,
} from "lucide-react";
import type {
  AppSettings,
  BandwidthLimit,
  Preset,
  RcloneStatus,
  ThreadCount,
} from "../types";
import { playCompletionChime } from "../utils/notify";

interface SettingsModalProps {
  isOpen: boolean;
  appVersion: string;
  isUploading: boolean;
  currentRemote: string;
  currentPreset: Preset;
  currentBaseFolder: string;
  currentTransfers: ThreadCount;
  currentBwlimit: BandwidthLimit;
  notifyOnComplete: boolean;
  soundOnComplete: boolean;
  customRclonePath: string | null;
  rcloneStatus: RcloneStatus | null;
  onClose: () => void;
  onSaved: (newCustomPath: string | null) => void;
  onNotificationPrefsChange: (notify: boolean, sound: boolean) => void;
}

export function SettingsModal({
  isOpen,
  appVersion,
  isUploading,
  currentRemote,
  currentPreset,
  currentBaseFolder,
  currentTransfers,
  currentBwlimit,
  notifyOnComplete,
  soundOnComplete,
  customRclonePath,
  rcloneStatus,
  onClose,
  onSaved,
  onNotificationPrefsChange,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<"rclone" | "notify" | "update">(
    "rclone",
  );
  const [pathInput, setPathInput] = useState<string>("");
  const [testResult, setTestResult] = useState<RcloneStatus | null>(null);
  const [testing, setTesting] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-update state
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [updateStatusMsg, setUpdateStatusMsg] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState<boolean>(false);
  const [downloadPercent, setDownloadPercent] = useState<number>(0);

  useEffect(() => {
    if (isOpen) {
      setPathInput(customRclonePath ?? "");
      setTestResult(rcloneStatus);
      setError(null);
      setUpdateError(null);
    }
  }, [isOpen, customRclonePath, rcloneStatus]);

  if (!isOpen) return null;

  const handleBrowseBinary = async () => {
    try {
      const picked = await open({
        directory: false,
        multiple: false,
        title: "Chọn tệp thực thi rclone (rclone.exe / rclone)",
      });
      if (typeof picked === "string" && picked.trim().length > 0) {
        setPathInput(picked);
        setError(null);
      }
    } catch (err) {
      setError(
        typeof err === "string" ? err : "Không thể mở hộp thoại chọn tệp.",
      );
    }
  };

  const handleTestBinary = async () => {
    setTesting(true);
    setError(null);
    try {
      const trimmed = pathInput.trim();
      const status = await invoke<RcloneStatus>("check_rclone_status", {
        customPath: trimmed.length > 0 ? trimmed : null,
      });
      setTestResult(status);
      if (!status.installed) {
        setError("Không thể thực thi rclone từ đường dẫn này.");
      }
    } catch (err) {
      setError(
        typeof err === "string" ? err : "Lỗi khi kiểm tra tệp thực thi rclone.",
      );
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    const normalized = pathInput.trim().length > 0 ? pathInput.trim() : null;
    try {
      const payload: AppSettings = {
        last_remote: currentRemote || null,
        default_preset: currentPreset,
        custom_rclone_path: normalized,
        last_base_folder: currentBaseFolder.trim() || null,
        transfers: currentTransfers,
        bwlimit: currentBwlimit || null,
        notify_on_complete: notifyOnComplete,
        sound_on_complete: soundOnComplete,
      };
      await invoke("save_settings", { settings: payload });
      onSaved(normalized);
      onClose();
    } catch (err) {
      setError(
        typeof err === "string" ? err : "Không thể lưu cài đặt ứng dụng.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (checkingUpdate || installingUpdate) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    setUpdateStatusMsg(null);
    setAvailableUpdate(null);

    try {
      const update = await check();
      if (update) {
        setAvailableUpdate(update);
        setUpdateStatusMsg(`Phát hiện phiên bản mới v${update.version}!`);
      } else {
        setUpdateStatusMsg("Bạn đang sử dụng phiên bản mới nhất.");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateError(
        msg.includes("pubkey") || msg.includes("endpoint") || msg.includes("404")
          ? "Chưa cấu hình máy chủ phát hành (GitHub Releases / pubkey) hoặc chưa có bản phát hành."
          : `Không thể kiểm tra cập nhật: ${msg}`,
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!availableUpdate || installingUpdate || isUploading) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    setDownloadPercent(0);

    try {
      let downloaded = 0;
      let total = 0;
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total > 0) {
            setDownloadPercent(Math.min(100, (downloaded / total) * 100));
          }
        } else if (event.event === "Finished") {
          setDownloadPercent(100);
        }
      });
      await relaunch();
    } catch (err) {
      setInstallingUpdate(false);
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateError(`Cài đặt bản cập nhật thất bại: ${msg}`);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
      <div className="flex w-full max-w-[500px] flex-col overflow-hidden rounded-lg border border-[#232730] bg-[#15181e] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#232730] px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
              <Settings className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Cài đặt ứng dụng
            </h2>
          </div>
          <button
            type="button"
            disabled={installingUpdate}
            onClick={onClose}
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-[#0d0f12] hover:text-zinc-100 disabled:opacity-40"
            aria-label="Đóng"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Settings Tab Bar */}
        <div className="flex border-b border-[#232730] bg-[#0d0f12] px-4">
          <button
            type="button"
            onClick={() => setActiveTab("rclone")}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === "rclone"
                ? "border-cyan-400 text-cyan-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            Rclone Engine
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("notify")}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === "notify"
                ? "border-cyan-400 text-cyan-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Bell className="h-3.5 w-3.5" />
            Thông báo
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("update")}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === "update"
                ? "border-cyan-400 text-cyan-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            Cập nhật
          </button>
        </div>

        {/* Body */}
        {activeTab === "rclone" ? (
          <>
            <div className="space-y-3.5 p-4">
              <div>
                <label
                  htmlFor="custom-rclone-path"
                  className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
                >
                  Đường dẫn tệp thực thi rclone tùy chỉnh (Tùy chọn)
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="custom-rclone-path"
                    type="text"
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    placeholder="Để trống để tự động dùng sidecar hoặc PATH hệ thống"
                    className="min-w-0 flex-1 rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 outline-none focus:border-cyan-500/60 select-text"
                  />
                  <button
                    type="button"
                    onClick={() => void handleBrowseBinary()}
                    className="inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-cyan-400" />
                    Chọn tệp
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">
                  Thứ tự ưu tiên: Đường dẫn tùy chỉnh → Sidecar đi kèm ứng dụng →{" "}
                  <span className="font-mono text-zinc-400">rclone</span> trong PATH
                  hệ thống.
                </p>
              </div>

              {/* Test & Reset Controls */}
              <div className="flex items-center justify-between gap-2 rounded-md border border-[#232730] bg-[#0d0f12] px-3 py-2.5">
                <div className="min-w-0 flex-1 text-xs">
                  <div className="flex items-center gap-1.5">
                    {testResult?.installed ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    )}
                    <span className="font-mono font-medium text-zinc-200">
                      {testResult?.installed
                        ? `rclone ${testResult.version ?? "đã sẵn sàng"}`
                        : "Chưa tìm thấy rclone"}
                    </span>
                  </div>
                  {testResult?.resolved_path && (
                    <p
                      className="mt-0.5 truncate font-mono text-[11px] text-zinc-500"
                      title={testResult.resolved_path}
                    >
                      {testResult.resolved_path}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {pathInput.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPathInput("")}
                      className="inline-flex items-center gap-1 rounded border border-[#232730] bg-[#15181e] px-2 py-1 text-[11px] text-zinc-300 hover:border-zinc-600"
                      title="Quay lại phát hiện tự động"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Mặc định
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleTestBinary()}
                    className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
                  >
                    {testing && <Loader2 className="h-3 w-3 animate-spin" />}
                    Kiểm tra
                  </button>
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#232730] px-4 py-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#232730] bg-[#0d0f12] px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Lưu cài đặt
              </button>
            </div>
          </>
        ) : activeTab === "notify" ? (
          <div className="space-y-3 p-4">
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-[#232730] bg-[#0d0f12] px-3.5 py-3">
              <div className="flex items-start gap-2.5">
                <Bell className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
                <div>
                  <div className="text-xs font-semibold text-zinc-100">
                    Thông báo Desktop khi tải xong
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Hiển thị thông báo hệ thống khi toàn bộ hàng đợi tải lên hoàn tất.
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={notifyOnComplete}
                onChange={(e) =>
                  onNotificationPrefsChange(e.target.checked, soundOnComplete)
                }
                className="h-4 w-4 accent-cyan-400"
              />
            </label>

            <div className="flex items-center justify-between gap-3 rounded-md border border-[#232730] bg-[#0d0f12] px-3.5 py-3">
              <label className="flex flex-1 cursor-pointer items-start gap-2.5">
                <Volume2 className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
                <div>
                  <div className="text-xs font-semibold text-zinc-100">
                    Phát âm thanh báo hoàn tất
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Phát chuông nhẹ khi quá trình tải lên hoàn tất.
                  </div>
                </div>
              </label>
              <div className="flex shrink-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => playCompletionChime()}
                  className="rounded border border-[#232730] bg-[#15181e] px-2 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-cyan-500/50 hover:text-cyan-300"
                >
                  Nghe thử
                </button>
                <input
                  type="checkbox"
                  checked={soundOnComplete}
                  onChange={(e) =>
                    onNotificationPrefsChange(notifyOnComplete, e.target.checked)
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
              </div>
            </div>

            <div className="flex justify-end border-t border-[#232730] pt-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md bg-cyan-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400"
              >
                Xong
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3.5 p-4">
            <div className="flex items-center justify-between rounded-md border border-[#232730] bg-[#0d0f12] px-3.5 py-3">
              <div>
                <div className="text-xs font-semibold text-zinc-100">
                  M26 Drive Uploader
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                  Phiên bản hiện tại: v{appVersion}
                </div>
              </div>
              <button
                type="button"
                disabled={checkingUpdate || installingUpdate}
                onClick={() => void handleCheckUpdate()}
                className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`}
                />
                {checkingUpdate ? "Đang kiểm tra..." : "Kiểm tra cập nhật"}
              </button>
            </div>

            {availableUpdate && (
              <div className="space-y-2.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-300">
                    Bản mới v{availableUpdate.version} đã sẵn sàng
                  </span>
                  <button
                    type="button"
                    disabled={installingUpdate || isUploading}
                    onClick={() => void handleInstallUpdate()}
                    className="inline-flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1 text-xs font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {installingUpdate ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Đang tải ({Math.round(downloadPercent)}%)
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        Tải &amp; Cài đặt ngay
                      </>
                    )}
                  </button>
                </div>

                {availableUpdate.body && (
                  <p className="max-h-24 overflow-y-auto whitespace-pre-wrap text-[11px] leading-relaxed text-zinc-300">
                    {availableUpdate.body}
                  </p>
                )}

                {installingUpdate && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0d0f12]">
                    <div
                      className="h-full bg-emerald-400 transition-all duration-200"
                      style={{ width: `${downloadPercent}%` }}
                    />
                  </div>
                )}

                {isUploading && (
                  <p className="text-[11px] text-amber-300">
                    Vui lòng dừng tiến trình tải lên trước khi cài bản cập nhật.
                  </p>
                )}
              </div>
            )}

            {updateStatusMsg && !availableUpdate && (
              <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{updateStatusMsg}</span>
              </div>
            )}

            {updateError && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{updateError}</span>
              </div>
            )}

            <div className="flex justify-end border-t border-[#232730] pt-3">
              <button
                type="button"
                disabled={installingUpdate}
                onClick={onClose}
                className="rounded-md border border-[#232730] bg-[#0d0f12] px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-40"
              >
                Đóng
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
