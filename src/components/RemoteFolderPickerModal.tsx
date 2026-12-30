import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  FolderPlus,
  Home,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";

interface RemoteFolderPickerModalProps {
  isOpen: boolean;
  remoteName: string;
  initialPath: string;
  onClose: () => void;
  onSelect: (path: string) => void;
}

function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
}

export function RemoteFolderPickerModal({
  isOpen,
  remoteName,
  initialPath,
  onClose,
  onSelect,
}: RemoteFolderPickerModalProps) {
  const [currentPath, setCurrentPath] = useState<string>("");
  const [folders, setFolders] = useState<string[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [dirNotFound, setDirNotFound] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [showNewFolder, setShowNewFolder] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>("");
  const [creating, setCreating] = useState<boolean>(false);

  const fetchFolders = useCallback(
    async (targetPath: string, forceRefresh = false) => {
      if (!remoteName) return;
      setLoading(true);
      setError(null);
      setDirNotFound(false);
      try {
        const list = await invoke<string[]>("list_remote_folders", {
          remoteName,
          path: targetPath,
          forceRefresh,
        });
        setFolders(list);
      } catch (err) {
        setFolders([]);
        if (err === "DIR_NOT_FOUND") {
          setDirNotFound(true);
        } else {
          setError(
            typeof err === "string"
              ? err
              : "Không thể tải danh sách thư mục trên Google Drive.",
          );
        }
      } finally {
        setLoading(false);
      }
    },
    [remoteName],
  );

  useEffect(() => {
    if (isOpen && remoteName) {
      const normalized = normalizePath(initialPath);
      setCurrentPath(normalized);
      setShowNewFolder(false);
      setNewFolderName("");
      void fetchFolders(normalized);
    }
  }, [isOpen, remoteName, initialPath, fetchFolders]);

  if (!isOpen) return null;

  const segments = currentPath ? currentPath.split("/").filter(Boolean) : [];

  const navigateTo = (nextPath: string) => {
    const clean = normalizePath(nextPath);
    setCurrentPath(clean);
    void fetchFolders(clean);
  };

  const handleGoBack = () => {
    if (segments.length === 0) return;
    const parentPath = segments.slice(0, -1).join("/");
    navigateTo(parentPath);
  };

  const handleOpenFolder = (folderName: string) => {
    const next = currentPath ? `${currentPath}/${folderName}` : folderName;
    navigateTo(next);
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newFolderName.trim().replace(/[\\/]+/g, "");
    if (!cleanName || creating) return;

    const fullPath = currentPath ? `${currentPath}/${cleanName}` : cleanName;
    setCreating(true);
    setError(null);
    try {
      await invoke("create_remote_folder", {
        remoteName,
        path: fullPath,
      });
      setNewFolderName("");
      setShowNewFolder(false);
      await fetchFolders(currentPath, true);
    } catch (err) {
      setError(
        typeof err === "string" ? err : "Không thể tạo thư mục mới trên Drive.",
      );
    } finally {
      setCreating(false);
    }
  };

  const handleCreateMissingCurrentPath = async () => {
    if (!currentPath || creating) return;
    setCreating(true);
    setError(null);
    try {
      await invoke("create_remote_folder", {
        remoteName,
        path: currentPath,
      });
      setDirNotFound(false);
      await fetchFolders(currentPath, true);
    } catch (err) {
      setError(
        typeof err === "string" ? err : "Không thể tạo thư mục trên Drive.",
      );
    } finally {
      setCreating(false);
    }
  };

  const currentFolderLeafName =
    segments.length > 0 ? segments[segments.length - 1] : currentPath;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
      <div className="flex h-[480px] w-full max-w-[520px] flex-col overflow-hidden rounded-lg border border-[#232730] bg-[#15181e] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#232730] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Chọn thư mục đích trên Drive
            </h2>
            <p className="font-mono text-[11px] text-cyan-400">
              {remoteName}:{currentPath || "/"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-[#0d0f12] hover:text-zinc-100"
            aria-label="Đóng"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Toolbar & Breadcrumbs */}
        <div className="flex shrink-0 items-center gap-1.5 border-b border-[#232730] bg-[#0d0f12] px-3 py-2">
          <button
            type="button"
            onClick={handleGoBack}
            disabled={segments.length === 0 || loading}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#232730] bg-[#15181e] text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-35"
            title="Quay lại thư mục cha"
            aria-label="Quay lại"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>

          {/* Breadcrumbs */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs">
            <button
              type="button"
              onClick={() => navigateTo("")}
              className={`shrink-0 rounded px-1.5 py-0.5 font-medium transition-colors ${
                segments.length === 0
                  ? "bg-cyan-500/15 text-cyan-300"
                  : "text-zinc-400 hover:bg-[#15181e] hover:text-zinc-100"
              }`}
            >
              My Drive
            </button>
            {segments.map((seg, idx) => {
              const target = segments.slice(0, idx + 1).join("/");
              const isLast = idx === segments.length - 1;
              return (
                <div key={target} className="flex shrink-0 items-center gap-1">
                  <ChevronRight className="h-3 w-3 text-zinc-600" />
                  <button
                    type="button"
                    onClick={() => navigateTo(target)}
                    className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                      isLast
                        ? "bg-cyan-500/15 text-cyan-300"
                        : "text-zinc-400 hover:bg-[#15181e] hover:text-zinc-100"
                    }`}
                  >
                    {seg}
                  </button>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowNewFolder((prev) => !prev)}
            disabled={loading}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-[#232730] bg-[#15181e] px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-40"
          >
            <FolderPlus className="h-3.5 w-3.5 text-cyan-400" />
            Tạo thư mục mới
          </button>

          <button
            type="button"
            onClick={() => void fetchFolders(currentPath, true)}
            disabled={loading}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#232730] bg-[#15181e] text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-40"
            title="Tải lại từ Google Drive (bỏ qua cache)"
            aria-label="Tải lại"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Inline Create Folder Bar */}
        {showNewFolder && (
          <form
            onSubmit={(e) => void handleCreateFolder(e)}
            className="flex shrink-0 items-center gap-2 border-b border-[#232730] bg-[#15181e] px-3 py-2"
          >
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              disabled={creating}
              placeholder="Nhập tên thư mục mới (vd: Event_2026)..."
              autoFocus
              className="min-w-0 flex-1 rounded border border-[#232730] bg-[#0d0f12] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 outline-none focus:border-cyan-500/60 select-text"
            />
            <button
              type="submit"
              disabled={creating || !newFolderName.trim()}
              className="inline-flex items-center gap-1 rounded bg-cyan-500 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500"
            >
              {creating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              Tạo
            </button>
            <button
              type="button"
              onClick={() => {
                setShowNewFolder(false);
                setNewFolderName("");
              }}
              className="rounded border border-[#232730] bg-[#0d0f12] px-2 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
            >
              Hủy
            </button>
          </form>
        )}

        {/* Folder List Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {error && (
            <div className="mb-2.5 flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
              <span className="break-words">{error}</span>
            </div>
          )}

          {loading ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
              <span>Đang tải danh sách thư mục...</span>
            </div>
          ) : dirNotFound ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center">
              <Folder className="mb-2.5 h-8 w-8 text-amber-400/80" />
              <p className="text-xs font-medium text-zinc-200">
                Thư mục{" "}
                <span className="font-mono text-cyan-300">"{currentPath}"</span>{" "}
                chưa tồn tại trên Google Drive
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                Bạn có thể quay về thư mục gốc hoặc tạo ngay thư mục này.
              </p>
              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => navigateTo("")}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#232730] bg-[#0d0f12] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-50"
                >
                  <Home className="h-3.5 w-3.5 text-zinc-400" />
                  Quay về My Drive
                </button>
                <button
                  type="button"
                  disabled={creating || !currentPath}
                  onClick={() => void handleCreateMissingCurrentPath()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:opacity-50"
                >
                  {creating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderPlus className="h-3.5 w-3.5" />
                  )}
                  Tạo thư mục &quot;{currentFolderLeafName}&quot;
                </button>
              </div>
            </div>
          ) : folders.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
              <Folder className="mb-2 h-7 w-7 text-zinc-600" />
              <p>Thư mục này chưa có thư mục con nào.</p>
              <p className="mt-0.5 text-[11px] text-zinc-600">
                Bạn có thể chọn trực tiếp thư mục này hoặc bấm "+ Tạo thư mục mới".
              </p>
            </div>
          ) : (
            <ul className="space-y-1">
              {folders.map((folder) => (
                <li key={folder}>
                  <button
                    type="button"
                    onClick={() => handleOpenFolder(folder)}
                    className="flex w-full items-center gap-2.5 rounded-md border border-transparent px-2.5 py-2 text-left text-xs text-zinc-200 transition-colors hover:border-[#232730] hover:bg-[#0d0f12]"
                  >
                    <Folder className="h-4 w-4 shrink-0 text-cyan-400" />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {folder}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-[#232730] px-4 py-3">
          <span className="truncate font-mono text-[11px] text-zinc-400">
            {currentPath ? `Đích: ${currentPath}` : "Đích: Thư mục gốc (My Drive)"}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#232730] bg-[#0d0f12] px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={() => {
                onSelect(currentPath);
                onClose();
              }}
              className="rounded-md bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400"
            >
              Chọn thư mục này
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
