use crate::{AppState, tray_chats};
use multi_awe_engine::{Request, error::Error, profiles};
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

#[tauri::command]
pub(crate) async fn assistant_recent_codex_chats(
    app: tauri::AppHandle,
    id: String,
) -> Result<Vec<tray_chats::Chat>, Error> {
    let engine = app.state::<AppState>().engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = engine.storage.read()?;
        let profile = config
            .profiles
            .iter()
            .find(|profile| profile.id == id)
            .ok_or_else(|| Error::new("实例不存在。"))?;
        if profile.app != multi_awe_engine::models::CHATGPT || profile.source == "default" {
            return Err(Error::new("此入口仅适用于独立 ChatGPT 实例。"));
        }
        Ok(tray_chats::for_profile(profile))
    })
    .await
    .map_err(|error| Error::new(error.to_string()))?
}

#[tauri::command]
pub(crate) async fn assistant_open_codex_thread(
    app: tauri::AppHandle,
    id: String,
    thread_id: Option<String>,
) -> Result<(), Error> {
    let thread = thread_id
        .as_deref()
        .map(uuid::Uuid::parse_str)
        .transpose()
        .map_err(|_| Error::new("会话链接无效。"))?;
    let state = app.state::<AppState>();
    state.companion.ensure_running(|| true);
    let engine = state.engine.clone();
    tauri::async_runtime::spawn_blocking(move || profiles::open_codex_thread(&engine, &id, thread))
        .await
        .map_err(|error| Error::new(error.to_string()))?
}
