mod window;

use crate::AppState;
use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager, Window};

pub fn show(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if let Err(error) = window::restore(&main.as_ref().window()) {
            log::warn!("Could not restore the manager window: {error}");
            return;
        }
        app.state::<AppState>().engine.set_visible(true);
        let _ = app.emit("manager-visible", ());
    }
}

pub fn on_window_event(window: &Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            let state = window.state::<AppState>();
            if state.close_to_tray.load(Ordering::Relaxed) {
                api.prevent_close();
                if let Err(error) = window::hide_to_tray(window) {
                    log::warn!("Could not hide the manager window: {error}");
                    return;
                }
                state.engine.set_visible(false);
                let _ = window.emit("hidden-to-tray", ());
            }
        }
        tauri::WindowEvent::Focused(true) => {
            #[cfg(windows)]
            if let Err(error) = window::recover_collapsed(window) {
                log::warn!("Could not recover the manager window: {error}");
            }
            window.state::<AppState>().engine.set_visible(true);
        }
        _ => {}
    }
}
