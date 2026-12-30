# AGENTS.md — M26 Drive Uploader

## 1. Project Identity
- **App Name:** M26 Drive Uploader (Offline-first Desktop GUI wrapper for `rclone`).
- **Distribution Model:** Bring Your Own Client ID (BYO-CID) for personal use, sharing with friends, and open-source safety.
- **Tech Stack:** Rust + Tauri v2 (Backend) | React + TypeScript + Tailwind CSS (Frontend).
- **Target OS:** Windows 10/11 (x64) & macOS (Apple Silicon arm64).

## 2. Skill Routing (Read Before Coding)
- Touching `rclone` CLI, process spawning, JSON log parsing, presets, or sidecar paths -> READ `.agent/skills/rclone-engine.md`.
- Touching Rust commands, Tauri events, state, permissions, or `tauri.conf.json` -> READ `.agent/skills/tauri-v2-ipc.md`.
- Touching React components, layout, styling, or UX flows -> READ `.agent/skills/m26-studio-ui.md`.

## 3. Hard Guardrails (NEVER Violate)
1. **NO Raw Google Drive API Code:** Never write OAuth2 flows, resumable multipart uploads, or retry logic in Rust/JS. All Drive operations MUST go through `rclone`.
2. **ZERO Hardcoded Secrets:** Never hardcode, log, or commit any `client_id`, `client_secret`, or OAuth token. Credentials live strictly inside the user's local `rclone.conf`.
3. **Mandatory Google Safety Flags:** Every upload command MUST include `--drive-stop-on-upload-limit`, `--tpslimit 3`, `--use-json-log`, `--stats 500ms`, `--log-level INFO`.
4. **No Zombie Processes:** Track spawned `rclone` processes in Rust state. Stopping a job or exiting the app MUST kill the active child process cleanly.
5. **Phase Discipline:** Implement ONLY the requested phase. Do not scaffold future phases or rewrite unrelated files. Emit minimal diffs.