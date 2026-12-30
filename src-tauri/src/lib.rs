mod models;
mod parser;
mod rclone;
mod scanner;
mod storage;

use models::{
    AppSettings, DetectedClientSecret, FolderScanSummary, Preset, QueueJobInput, QuotaStatus,
    RcloneStatus,
};
use rclone::AppState;
use tauri::{Emitter, Manager};

fn configured_rclone_path(app: &tauri::AppHandle) -> Option<String> {
    storage::load_settings(app)
        .ok()
        .and_then(|s| s.custom_rclone_path)
        .filter(|p| !p.trim().is_empty())
}

#[tauri::command]
async fn check_rclone_status(
    app: tauri::AppHandle,
    custom_path: Option<String>,
) -> RcloneStatus {
    let effective_path = custom_path
        .filter(|p| !p.trim().is_empty())
        .or_else(|| configured_rclone_path(&app));
    rclone::check_status(effective_path).await
}

#[tauri::command]
async fn list_remotes(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let custom = configured_rclone_path(&app);
    rclone::list_remotes(custom.as_deref()).await
}

#[tauri::command]
fn detect_local_client_secret() -> Option<DetectedClientSecret> {
    rclone::detect_local_client_secret()
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
async fn create_drive_remote(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    remote_name: String,
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Result<(), String> {
    let custom = configured_rclone_path(&app);
    let res = rclone::create_drive_remote(
        &state,
        custom.as_deref(),
        remote_name,
        client_id,
        client_secret,
    )
    .await;
    if res.is_ok() {
        focus_main_window(&app);
    }
    res
}

#[tauri::command]
async fn reconnect_remote(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    remote_name: String,
) -> Result<(), String> {
    let custom = configured_rclone_path(&app);
    let res = rclone::reconnect_remote(&state, custom.as_deref(), remote_name).await;
    if res.is_ok() {
        focus_main_window(&app);
    }
    res
}

#[tauri::command]
async fn cancel_onboarding(state: tauri::State<'_, AppState>) -> Result<(), String> {
    rclone::cancel_onboarding(&state).await
}

#[tauri::command]
async fn delete_remote(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    remote_name: String,
) -> Result<(), String> {
    let custom = configured_rclone_path(&app);
    rclone::delete_remote(&state, custom.as_deref(), remote_name).await
}

#[tauri::command]
async fn list_remote_folders(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    remote_name: String,
    path: String,
    force_refresh: Option<bool>,
) -> Result<Vec<String>, String> {
    let custom = configured_rclone_path(&app);
    rclone::list_remote_folders(
        &state,
        custom.as_deref(),
        remote_name,
        path,
        force_refresh.unwrap_or(false),
    )
    .await
}

#[tauri::command]
async fn create_remote_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    remote_name: String,
    path: String,
) -> Result<(), String> {
    let custom = configured_rclone_path(&app);
    rclone::create_remote_folder(&state, custom.as_deref(), remote_name, path).await
}

#[tauri::command]
async fn scan_local_folder(
    app: tauri::AppHandle,
    path: String,
    item_id: Option<String>,
) -> Result<FolderScanSummary, String> {
    scanner::scan_local_folder(Some(app), path, item_id).await
}

#[tauri::command]
async fn get_quota_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<QuotaStatus, String> {
    let _lock = state.storage_lock.lock().await;
    storage::get_quota_status(&app)
}

#[tauri::command]
async fn get_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<AppSettings, String> {
    let _lock = state.storage_lock.lock().await;
    storage::load_settings(&app)
}

#[tauri::command]
async fn save_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), String> {
    let _lock = state.storage_lock.lock().await;
    storage::save_settings(&app, &settings)
}

#[tauri::command]
async fn start_queue_upload(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    jobs: Vec<QueueJobInput>,
    remote_name: String,
    preset: Preset,
    transfers: Option<u32>,
    bwlimit: Option<String>,
) -> Result<(), String> {
    let custom = configured_rclone_path(&app);
    rclone::start_queue_upload(
        app,
        &state,
        custom,
        jobs,
        remote_name,
        preset,
        transfers,
        bwlimit,
    )
    .await
}

#[tauri::command]
async fn start_upload(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    local_path: String,
    remote_name: String,
    remote_folder: String,
    preset: Preset,
    transfers: Option<u32>,
    bwlimit: Option<String>,
) -> Result<(), String> {
    let custom = configured_rclone_path(&app);
    let single_job = vec![QueueJobInput {
        id: "single-job".to_string(),
        local_path,
        remote_folder,
    }];
    rclone::start_queue_upload(
        app,
        &state,
        custom,
        single_job,
        remote_name,
        preset,
        transfers,
        bwlimit,
    )
    .await
}

#[tauri::command]
async fn stop_upload(state: tauri::State<'_, AppState>) -> Result<(), String> {
    rclone::stop_upload(&state).await
}

#[tauri::command]
async fn force_quit_app(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _ = rclone::stop_upload(&state).await;
    let _ = rclone::cancel_onboarding(&state).await;
    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let has_active_upload = state
                    .inner
                    .try_lock()
                    .map(|g| g.active_upload.is_some())
                    .unwrap_or(true);
                if has_active_upload {
                    api.prevent_close();
                    let _ = window
                        .app_handle()
                        .emit("confirm-close-while-uploading", ());
                } else {
                    state.abort_active_sync();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_rclone_status,
            list_remotes,
            detect_local_client_secret,
            create_drive_remote,
            reconnect_remote,
            cancel_onboarding,
            delete_remote,
            list_remote_folders,
            create_remote_folder,
            scan_local_folder,
            get_quota_status,
            get_settings,
            save_settings,
            start_queue_upload,
            start_upload,
            stop_upload,
            force_quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
