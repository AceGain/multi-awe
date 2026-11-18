mod commands;
mod lifecycle;
mod tray;
use multi_awe_engine::Engine;
use std::sync::{Arc, atomic::AtomicBool};
use tauri::{Emitter, Manager};
pub(crate) struct AppState {
    engine: Arc<Engine>,
    close_to_tray: AtomicBool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(tray::InstanceTrays::default())
        .on_menu_event(tray::on_menu_event)
        .on_tray_icon_event(tray::on_tray_event)
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            lifecycle::show(app);
            let _ = app.emit("launch-request", args);
        }))
        .invoke_handler(tauri::generate_handler![
            commands::engine_request,
            commands::startup_arguments,
            commands::exit_manager,
            commands::set_monitor_visible,
            tray::set_tray_profiles
        ])
        .setup(|app| {
            let engine = Engine::new(app.path().app_data_dir()?, std::env::current_exe()?)?;
            let close_to_tray = engine
                .storage
                .read()
                .map(|c| c.settings.close_behavior == "tray")
                .unwrap_or(true);
            let handle = app.handle().clone();
            engine.listen(Arc::new(move |snapshot| {
                let _ = handle.emit("runtime-updated", &snapshot);
                let app = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    tray::reconcile_native_chatgpt(&app, &snapshot);
                });
            }));
            let handle = app.handle().clone();
            engine.listen_errors(Arc::new(move |error| {
                let _ = handle.emit("runtime-error", error);
            }));
            app.manage(AppState {
                engine: engine.clone(),
                close_to_tray: AtomicBool::new(close_to_tray),
            });
            tray::create(app.handle())?;
            engine.start_monitor();
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Elevate only the collector. UAC cancellation leaves the manager usable,
            // and the existing authorization button remains available for a later retry.
            let sampling_engine = engine.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _ = sampling_engine.execute(multi_awe_engine::Request::EnableIoSampling);
            });
            Ok(())
        })
        .on_window_event(lifecycle::on_window_event)
        .build(tauri::generate_context!())
        .expect("error while building MultiAWE")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                tray::restore_native_chatgpt(app);
                app.state::<AppState>().engine.stop_sampling();
            }
        });
}
