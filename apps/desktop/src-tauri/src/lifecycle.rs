use crate::AppState;
use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager};
pub fn show(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        app.state::<AppState>().engine.set_visible(true);
        let _ = app.emit("manager-visible", ());
    }
}
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            let state = window.state::<AppState>();
            if state.close_to_tray.load(Ordering::Relaxed) {
                api.prevent_close();
                state.engine.set_visible(false);
                let _ = window.hide();
                let _ = window.emit("hidden-to-tray", ());
            }
        }
        tauri::WindowEvent::Focused(true) => window.state::<AppState>().engine.set_visible(true),
        _ => {}
    }
}
