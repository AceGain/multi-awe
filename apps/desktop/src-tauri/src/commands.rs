use crate::AppState;
use multi_awe_engine::{Request, error::Error};
use serde_json::Value;
use std::sync::atomic::Ordering;
use tauri::Manager;
#[tauri::command]
pub async fn engine_request(app: tauri::AppHandle, request: Request) -> Result<Value, Error> {
    let state = app.state::<AppState>();
    if matches!(request, Request::Start { .. } | Request::Restart { .. }) {
        state.companion.ensure_running(|| true);
    }
    let engine = state.engine.clone();
    let result = tauri::async_runtime::spawn_blocking(move || engine.execute(request))
        .await
        .map_err(|e| Error::new(e.to_string()))??;
    if let Some(mode) = result
        .pointer("/config/settings/closeBehavior")
        .or_else(|| result.pointer("/settings/closeBehavior"))
        .and_then(Value::as_str)
    {
        app.state::<AppState>()
            .close_to_tray
            .store(mode == "tray", Ordering::Relaxed);
    }
    Ok(result)
}
#[tauri::command]
pub fn startup_arguments() -> Vec<String> {
    std::env::args().collect()
}
#[tauri::command]
pub fn exit_manager(app: tauri::AppHandle) {
    app.exit(0)
}
#[tauri::command]
pub fn set_monitor_visible(app: tauri::AppHandle, visible: bool) {
    app.state::<AppState>().engine.set_visible(visible)
}
