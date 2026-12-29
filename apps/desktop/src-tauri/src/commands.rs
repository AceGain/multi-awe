use crate::{AppState, tray_chats};
use multi_awe_engine::{Request, error::Error, profiles};
use serde_json::Value;
use std::sync::atomic::Ordering;
use tauri::Manager;
#[tauri::command]
pub async fn engine_request(
    app: tauri::AppHandle,
    request: Request,
    expected_revision: Option<u32>,
) -> Result<Value, Error> {
    // The first GUI discovery creates the source records. Publishing the pipe
    // earlier can report an empty inventory to the CLI that started us.
    static LISTENER: std::sync::Once = std::sync::Once::new();
    let discovery = matches!(request, Request::DiscoverSources);
    let response = dispatch(app.clone(), request, expected_revision).await;
    if discovery {
        LISTENER.call_once(|| crate::control::start(app));
    }
    response
}
pub(crate) async fn dispatch(
    app: tauri::AppHandle,
    request: Request,
    expected_revision: Option<u32>,
) -> Result<Value, Error> {
    let state = app.state::<AppState>();
    if matches!(request, Request::Start { .. } | Request::Restart { .. }) {
        state.companion.ensure_running(|| true);
    }
    let engine = state.engine.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        engine.execute_checked(request, expected_revision)
    })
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
pub fn reveal_migration_package(window: tauri::WebviewWindow, path: String) -> Result<(), ()> {
    use multi_awe_engine::platform::windows::ffi::wide;
    use windows_sys::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems};

    let file = std::path::Path::new(&path);
    if window.label() != "main" || !file.is_absolute() || !file.is_file() {
        return Err(());
    }
    // With zero children the Shell selects the file itself in its parent folder.
    unsafe {
        let item = ILCreateFromPathW(wide(file).as_ptr());
        if item.is_null() {
            return Err(());
        }
        let result = SHOpenFolderAndSelectItems(item, 0, std::ptr::null(), 0);
        ILFree(item);
        (result >= 0).then_some(()).ok_or(())
    }
}

#[tauri::command]
pub fn open_project_page(page: &str) -> Result<(), Error> {
    use multi_awe_engine::platform::windows::ffi::wide;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let url = match page {
        "repository" => "https://github.com/AceGain/multi-awe",
        "issues" => "https://github.com/AceGain/multi-awe/issues",
        "releases" => "https://github.com/AceGain/multi-awe/releases",
        "guide" => "https://github.com/AceGain/multi-awe/blob/main/docs/user-guide.md",
        "privacy" => "https://github.com/AceGain/multi-awe/blob/main/docs/privacy-policy.md",
        _ => return Err(Error::new("未知的项目页面。")),
    };
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(url).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err(Error::new("无法打开默认浏览器。"));
    }
    Ok(())
}

#[tauri::command]
pub fn set_monitor_visible(app: tauri::AppHandle, visible: bool) {
    app.state::<AppState>().engine.set_visible(visible)
}

pub(crate) async fn recent_codex_chats(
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

pub(crate) async fn open_codex_thread(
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
