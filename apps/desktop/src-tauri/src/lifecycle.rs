mod window;

use crate::AppState;
use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager, Window};

/// Closing a window may only hide it, and the companion has no main window.
/// Give setup a per-process, session-local way to request normal shutdown.
pub(crate) fn listen_for_setup_exit(app: &tauri::AppHandle) {
    use multi_awe_engine::platform::windows::ffi::{OwnedHandle, wide};
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError, WAIT_OBJECT_0},
        System::Threading::{CreateEventW, INFINITE, WaitForSingleObject},
    };

    let app = app.clone();
    let result = std::thread::Builder::new()
        .name("setup-exit".into())
        .spawn(move || {
            let name = wide(format!(r"Local\MultiAWE.SetupExit.{}", std::process::id()));
            let event = OwnedHandle(unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) });
            if event.0.is_null() || unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
                return;
            }
            while unsafe { WaitForSingleObject(event.0, INFINITE) } == WAIT_OBJECT_0 {
                // A CLI command or update can start after setup's process scan.
                // Ignore that request, never queue an exit after setup gives up.
                let control = app.try_state::<crate::control::Control>();
                let _guard = match control.as_ref() {
                    Some(state) => match state.update.try_write() {
                        Ok(guard) => Some(guard),
                        Err(_) => continue,
                    },
                    None => None, // The independent tray has no CLI server.
                };
                app.exit(0);
                break;
            }
        });
    if let Err(error) = result {
        log::warn!("Failed to listen for installer shutdown: {error}");
    }
}

pub fn show(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if let Err(error) = window::restore(&main.as_ref().window()) {
            log::warn!("Could not restore the manager window: {error}");
            return;
        }
        app.state::<AppState>().engine.set_visible(true);
        let restored = app.state::<crate::session::Session>().show();
        let _ = app.emit("manager-visible", restored);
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
                window.state::<crate::session::Session>().hide();
                state.engine.set_visible(false);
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
