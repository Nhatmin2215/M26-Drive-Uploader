import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Loader2, Power } from "lucide-react";

interface CloseConfirmModalProps {
  isOpen: boolean;
  onKeepUploading: () => void;
}

export function CloseConfirmModal({
  isOpen,
  onKeepUploading,
}: CloseConfirmModalProps) {
  const [quitting, setQuitting] = useState<boolean>(false);

  if (!isOpen) return null;

  const handleForceQuit = async () => {
    if (quitting) return;
    setQuitting(true);
    try {
      await invoke("force_quit_app");
    } catch {
      setQuitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-[420px] overflow-hidden rounded-lg border border-amber-500/40 bg-[#15181e] shadow-2xl">
        <div className="flex items-start gap-3 border-b border-[#232730] px-4 py-3.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/15 text-amber-400">
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Đang có tiến trình tải lên hoạt động
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Nếu thoát ngay bây giờ, ứng dụng sẽ dừng an toàn tiến trình{" "}
              <span className="font-mono text-zinc-300">rclone</span> đang chạy. Các tệp
              đã tải xong vẫn được giữ nguyên trên Google Drive và bạn có thể bấm{" "}
              <span className="text-zinc-200">Tiếp tục (Resume)</span> sau.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 bg-[#0d0f12]/60 px-4 py-3">
          <button
            type="button"
            disabled={quitting}
            onClick={onKeepUploading}
            className="rounded-md bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:opacity-50"
          >
            Tiếp tục tải
          </button>
          <button
            type="button"
            disabled={quitting}
            onClick={() => void handleForceQuit()}
            className="inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/15 px-3.5 py-1.5 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/25 disabled:opacity-50"
          >
            {quitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Đang dừng &amp; thoát...
              </>
            ) : (
              <>
                <Power className="h-3.5 w-3.5" />
                Dừng &amp; Thoát
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
