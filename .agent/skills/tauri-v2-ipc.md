# Skill: Tauri v2 Architecture & Rust Conventions

## 1. Strictly Tauri v2 APIs (NO v1 Hallucinations)
- Use `tauri::Emitter` (`app.emit("event-name", payload)`) — NEVER `app.emit_all(...)` (that is v1).
- Resolve app data dir via `app.path().app_data_dir()` (`tauri::Manager`).
- Capabilities live in `src-tauri/capabilities/default.json`.
- Frontend imports use `@tauri-apps/api/core` (`invoke`), `@tauri-apps/api/event` (`listen`), `@tauri-apps/plugin-dialog`, `@tauri-apps/plugin-opener`.

## 2. State & Concurrency
- Wrap shared state in `Arc<tokio::sync::Mutex<...>>` (never hold `std::sync::Mutex` across `.await`).
- Track both active upload child PID/handle AND active onboarding child PID/handle so cancellation always works cleanly.
- Hook `tauri::WindowEvent::CloseRequested` on the main window: if an upload is actively running, emit `"close-requested-while-uploading"` to frontend (or kill child cleanly once confirmed).

## 3. Code Organization (`src-tauri/src/`)
- `main.rs` / `lib.rs`: Tauri builder, plugins, state registration, command exports only.
- `models.rs`: Shared `Serialize`/`Deserialize` structs (`UploadProgress`, `TransferFile`, `Preset`, `QuotaStatus`, `AppSettings`, `QueueItem`).
- `rclone.rs`: Binary detection, process spawning, account config, remote folder listing.
- `parser.rs`: Pure functions for parsing `rclone` JSON stderr lines + unit tests.
- `scanner.rs`: Recursive folder scanner for size calculation & Smart Mixed `--files-from` splitting.
- `storage.rs`: Atomic JSON read/write for `settings.json` and `quota_history.json` (rolling 24h window).

## 4. Error Handling
- Return `Result<T, String>` from Tauri commands with concise, human-readable error messages (Vietnamese or clear English, no raw Rust stack traces in UI).