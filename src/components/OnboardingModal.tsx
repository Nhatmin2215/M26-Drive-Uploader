import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FileJson,
  KeyRound,
  Loader2,
  X,
  Zap,
} from "lucide-react";
import type { DetectedClientSecret } from "../types";

interface OnboardingModalProps {
  isOpen: boolean;
  rcloneInstalled: boolean;
  onClose: () => void;
  onSuccess: (createdRemoteName: string) => void;
}

type OnboardingTab = "quick" | "advanced";

function sanitizeRemoteName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .replace(/^-+/, "");
}

export function OnboardingModal({
  isOpen,
  rcloneInstalled,
  onClose,
  onSuccess,
}: OnboardingModalProps) {
  const [activeTab, setActiveTab] = useState<OnboardingTab>("quick");
  const [remoteName, setRemoteName] = useState<string>("gdrive");
  const [clientId, setClientId] = useState<string>("");
  const [clientSecret, setClientSecret] = useState<string>("");
  const [detectedSecret, setDetectedSecret] =
    useState<DetectedClientSecret | null>(null);
  const [showSecret, setShowSecret] = useState<boolean>(false);
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [connectedRemoteName, setConnectedRemoteName] = useState<string | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [jsonImportNotice, setJsonImportNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const successTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen) {
      if (successTimerRef.current !== null) {
        window.clearTimeout(successTimerRef.current);
        successTimerRef.current = null;
      }
      setActiveTab("quick");
      setError(null);
      setJsonImportNotice(null);
      setShowSecret(false);
      setClientId("");
      setClientSecret("");
      setDetectedSecret(null);
      setConnectedRemoteName(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const detected = await invoke<DetectedClientSecret | null>(
          "detect_local_client_secret",
        );
        if (!cancelled && detected) {
          setDetectedSecret(detected);
          setClientId(detected.client_id);
          setClientSecret(detected.client_secret);
        }
      } catch {
        // Ignore detection errors
      }
    })();

    return () => {
      cancelled = true;
      if (successTimerRef.current !== null) {
        window.clearTimeout(successTimerRef.current);
        successTimerRef.current = null;
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleCancel = async () => {
    if (isConnecting) {
      try {
        await invoke("cancel_onboarding");
      } catch {
        // Best-effort abort
      }
      setIsConnecting(false);
    }
    setClientId("");
    setClientSecret("");
    setError(null);
    setJsonImportNotice(null);
    onClose();
  };

  const handleOpenConsole = async () => {
    try {
      await openUrl("https://console.cloud.google.com");
    } catch {
      setError("Không thể mở trình duyệt. Vui lòng truy cập console.cloud.google.com.");
    }
  };

  const handleJsonFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    // Reset input immediately so the same file can be re-picked if needed
    e.target.value = "";
    if (!file) return;

    setError(null);
    setJsonImportNotice(null);

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        installed?: { client_id?: unknown; client_secret?: unknown };
        web?: { client_id?: unknown; client_secret?: unknown };
      };

      const source = parsed.installed ?? parsed.web;
      const extractedId =
        typeof source?.client_id === "string" ? source.client_id.trim() : "";
      const extractedSecret =
        typeof source?.client_secret === "string"
          ? source.client_secret.trim()
          : "";

      if (!extractedId || !extractedSecret) {
        setError(
          "Tệp JSON không chứa installed.client_id / client_secret (hoặc web.*) hợp lệ.",
        );
        return;
      }

      setClientId(extractedId);
      setClientSecret(extractedSecret);
      setJsonImportNotice("Đã điền tự động Client ID & Client Secret từ tệp JSON.");
    } catch {
      setError("Không thể đọc tệp JSON. Vui lòng chọn đúng tệp client_secret.json từ Google Cloud.");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isConnecting) return;

    const cleanName = sanitizeRemoteName(remoteName);
    const cleanId = clientId.trim();
    const cleanSecret = clientSecret.trim();

    if (!rcloneInstalled) {
      setError("Chưa tìm thấy rclone trên hệ thống.");
      return;
    }
    if (!cleanName) {
      setError(
        "Tên gợi nhớ không hợp lệ. Vui lòng nhập ít nhất một chữ cái không dấu hoặc số.",
      );
      return;
    }

    if (activeTab === "advanced") {
      if (!cleanId) {
        setError("Vui lòng nhập Google Client ID.");
        return;
      }
      if (!cleanSecret) {
        setError("Vui lòng nhập Google Client Secret.");
        return;
      }
    }

    setError(null);
    setIsConnecting(true);

    const effectiveClientId =
      activeTab === "advanced"
        ? cleanId
        : (detectedSecret?.client_id ?? null);
    const effectiveClientSecret =
      activeTab === "advanced"
        ? cleanSecret
        : (detectedSecret?.client_secret ?? null);

    try {
      await invoke("create_drive_remote", {
        remoteName: cleanName,
        clientId: effectiveClientId,
        clientSecret: effectiveClientSecret,
      });
      setIsConnecting(false);
      setClientId("");
      setClientSecret("");
      setJsonImportNotice(null);
      setConnectedRemoteName(cleanName);
      successTimerRef.current = window.setTimeout(() => {
        successTimerRef.current = null;
        onSuccess(cleanName);
      }, 1500);
    } catch (err) {
      setIsConnecting(false);
      setError(
        typeof err === "string"
          ? err
          : "Không thể kết nối Google Drive. Vui lòng thử lại.",
      );
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[92vh] w-full max-w-[520px] flex-col overflow-hidden rounded-lg border border-[#232730] bg-[#15181e] shadow-2xl">
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#232730] px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Kết nối tài khoản Google Drive
              </h2>
              <p className="text-[11px] text-zinc-400">
                Thông tin được lưu cục bộ trong rclone.conf trên máy của bạn
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCancel()}
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-[#0d0f12] hover:text-zinc-100"
            aria-label="Đóng"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: Success Confirmation Screen OR 2-Tab Form */}
        {connectedRemoteName ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-400">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-emerald-300">
                Kết nối thành công! Đang đưa bạn về ứng dụng...
              </h3>
              <p className="font-mono text-xs text-zinc-400">
                Tài khoản:{" "}
                <span className="text-zinc-200">{connectedRemoteName}</span>
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* 2-Tab Bar */}
        <div className="grid shrink-0 grid-cols-2 border-b border-[#232730] bg-[#0d0f12] px-4 pt-2">
          <button
            type="button"
            disabled={isConnecting}
            onClick={() => {
              setActiveTab("quick");
              setError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === "quick"
                ? "border-cyan-400 text-cyan-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            } disabled:opacity-50`}
          >
            <Zap className="h-3.5 w-3.5" />
            Đăng nhập nhanh (1 click)
          </button>
          <button
            type="button"
            disabled={isConnecting}
            onClick={() => {
              setActiveTab("advanced");
              setError(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === "advanced"
                ? "border-cyan-400 text-cyan-300"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            } disabled:opacity-50`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            Nâng cao (Client ID riêng)
          </button>
        </div>

        {/* Scrollable Body */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4"
        >
          {/* Remote Name (Shared across both tabs) */}
          <div>
            <label
              htmlFor="onboarding-remote-name"
              className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
            >
              Tên gợi nhớ
            </label>
            <input
              id="onboarding-remote-name"
              type="text"
              value={remoteName}
              onChange={(e) => setRemoteName(e.target.value)}
              disabled={isConnecting}
              placeholder="gdrive"
              className="w-full rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 outline-none transition-colors focus:border-cyan-500/60 disabled:opacity-50 select-text"
            />
          </div>

          {activeTab === "quick" ? (
            <div className="space-y-3">
              {detectedSecret && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate font-medium">
                    Đã tự nhận diện cấu hình tốc độ cao ({detectedSecret.filename})
                  </span>
                </div>
              )}

              <div className="rounded-md border border-cyan-500/25 bg-cyan-500/5 p-3.5">
                <p className="text-xs leading-relaxed text-zinc-200">
                  Dành cho đa số người dùng — bấm nút bên dưới, trình duyệt sẽ mở để
                  bạn chọn Gmail.
                </p>
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-500">
                Nếu sau này thấy tốc độ bị chậm giờ cao điểm, có thể chuyển sang tab{" "}
                <button
                  type="button"
                  disabled={isConnecting}
                  onClick={() => setActiveTab("advanced")}
                  className="text-cyan-400 underline-offset-2 hover:underline"
                >
                  Nâng cao
                </button>{" "}
                để gắn Client ID riêng.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              {/* Hidden JSON file picker (in-memory only) */}
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleJsonFileChange(e)}
                className="hidden"
              />

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-400">
                  Có sẵn tệp tải về từ Google Cloud?
                </span>
                <button
                  type="button"
                  disabled={isConnecting}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  <FileJson className="h-3.5 w-3.5" />
                  Nhập từ file JSON (client_secret.json)
                </button>
              </div>

              {jsonImportNotice && (
                <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-300">
                  {jsonImportNotice}
                </div>
              )}

              {/* Client ID */}
              <div>
                <label
                  htmlFor="onboarding-client-id"
                  className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
                >
                  Google Client ID
                </label>
                <input
                  id="onboarding-client-id"
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  disabled={isConnecting}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  autoComplete="off"
                  className="w-full rounded-md border border-[#232730] bg-[#0d0f12] px-2.5 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 outline-none transition-colors focus:border-cyan-500/60 disabled:opacity-50 select-text"
                />
              </div>

              {/* Client Secret */}
              <div>
                <label
                  htmlFor="onboarding-client-secret"
                  className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
                >
                  Google Client Secret
                </label>
                <div className="relative">
                  <input
                    id="onboarding-client-secret"
                    type={showSecret ? "text" : "password"}
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                    disabled={isConnecting}
                    placeholder="GOCSPX-xxxxxxxxxxxxxxxx"
                    autoComplete="off"
                    className="w-full rounded-md border border-[#232730] bg-[#0d0f12] py-2 pr-9 pl-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 outline-none transition-colors focus:border-cyan-500/60 disabled:opacity-50 select-text"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((prev) => !prev)}
                    disabled={isConnecting}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
                    title={showSecret ? "Ẩn Client Secret" : "Hiện Client Secret"}
                    aria-label={
                      showSecret ? "Ẩn Client Secret" : "Hiện Client Secret"
                    }
                  >
                    {showSecret ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {/* Collapsible 4-Step Guide */}
              <div className="rounded-md border border-[#232730] bg-[#0d0f12]">
                <button
                  type="button"
                  onClick={() => setGuideOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-cyan-300 transition-colors hover:bg-[#15181e]/60"
                >
                  <span className="flex items-center gap-2">
                    <BookOpen className="h-3.5 w-3.5 text-cyan-400" />
                    Hướng dẫn lấy Client ID trong 3 phút
                  </span>
                  {guideOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 text-zinc-400" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                  )}
                </button>

                {guideOpen && (
                  <div className="space-y-2.5 border-t border-[#232730] px-3 py-3 text-xs leading-relaxed text-zinc-300">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-400">
                        Mở Google Cloud Console để tạo khóa API riêng tốc độ cao:
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleOpenConsole()}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[11px] font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20"
                      >
                        Google Cloud Console
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>

                    <ol className="list-decimal space-y-1.5 pl-4 text-[11px] text-zinc-300">
                      <li>
                        Tạo một{" "}
                        <strong className="text-zinc-100">Project mới</strong>, vào{" "}
                        <span className="font-mono text-zinc-200">
                          APIs &amp; Services → Library
                        </span>
                        , tìm{" "}
                        <strong className="text-zinc-100">Google Drive API</strong> và
                        bấm <strong className="text-cyan-300">Enable</strong>.
                      </li>
                      <li>
                        Vào{" "}
                        <span className="font-mono text-zinc-200">
                          OAuth consent screen
                        </span>{" "}
                        (hoặc{" "}
                        <span className="font-mono text-zinc-200">
                          Google Auth Platform
                        </span>
                        ), chọn loại người dùng{" "}
                        <strong className="text-zinc-100">External</strong> và điền tên
                        ứng dụng + email của bạn.
                      </li>
                      <li>
                        Trong mục{" "}
                        <strong className="text-zinc-100">Test users</strong>, thêm
                        chính email Google của bạn (hoặc bấm{" "}
                        <strong className="text-cyan-300">Publish App</strong> để không
                        bị hết hạn token sau 7 ngày ở chế độ Testing).
                      </li>
                      <li>
                        Vào{" "}
                        <span className="font-mono text-zinc-200">
                          Credentials → Create Credentials → OAuth client ID
                        </span>
                        , chọn Application type là{" "}
                        <strong className="text-cyan-300">Desktop app</strong>, rồi sao
                        chép <strong className="text-zinc-100">Client ID</strong> &amp;{" "}
                        <strong className="text-zinc-100">Client Secret</strong> (hoặc
                        tải tệp JSON và bấm nút Nhập từ file JSON ở trên).
                      </li>
                    </ol>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
              <span className="break-words">{error}</span>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 border-t border-[#232730] pt-3">
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="rounded-md border border-[#232730] bg-[#0d0f12] px-3.5 py-2 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={isConnecting || !rcloneInstalled}
              className="inline-flex items-center gap-2 rounded-md bg-cyan-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-400"
            >
              {isConnecting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Đang chờ xác nhận trên trình duyệt...
                </>
              ) : (
                "Kết nối Google Drive"
              )}
            </button>
          </div>
        </form>
          </>
        )}
      </div>
    </div>
  );
}
