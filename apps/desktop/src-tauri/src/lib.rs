mod commands;
mod control;
mod lifecycle;
mod migration_password;
mod session;
#[cfg(windows)]
mod title_bar;
mod tray;
mod tray_chats;
mod updates;
mod webview;
use multi_awe_engine::{Engine, migration::ExportSessions};
use std::sync::{Arc, atomic::AtomicBool};
use tauri::{Emitter, Manager};

pub(crate) struct AppState {
    engine: Arc<Engine>,
    companion: Arc<tray::Companion>,
    close_to_tray: AtomicBool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    {
        use multi_awe_engine::{identity::APP_IDENTIFIER, platform::windows::ffi::wide};
        use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

        // Instance links can also target this executable under their own IDs.
        let id = wide(APP_IDENTIFIER);
        let result = unsafe { SetCurrentProcessExplicitAppUserModelID(id.as_ptr()) };
        if result < 0 {
            log::warn!("Could not set the manager's taskbar identity: {result:#x}");
        }
    }
    tauri::Builder::default()
        .manage(control::Control::default())
        .manage(session::Session::new(&std::env::args().collect::<Vec<_>>()))
        .manage(Arc::new(ExportSessions::default()))
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                webview.state::<Arc<ExportSessions>>().clear();
            }
        })
        .on_menu_event(tray::on_menu_event)
        .on_tray_icon_event(tray::on_tray_event)
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.get(1).is_some_and(|s| s == "--cli-background") {
                return;
            }
            lifecycle::show(app);
            if let Some(launch) = session::Launch::parse(&args) {
                session::enqueue(app, launch);
            }
        }))
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            webview::enable_window_mica,
            #[cfg(windows)]
            title_bar::set_titlebar_bounds,
            #[cfg(windows)]
            title_bar::show_window_system_menu,
            commands::engine_request,
            migration_password::export_migration,
            migration_password::discard_migration_export,
            commands::reveal_migration_package,
            session::take_launches,
            commands::exit_manager,
            commands::open_project_page,
            commands::set_monitor_visible,
            control::cli_paths,
            control::cli_pending,
            control::cli_answer,
            updates::update_status,
            updates::check_update,
            updates::download_update,
            updates::install_update
        ])
        .setup(|app| {
            let engine = Engine::new(app.path().app_data_dir()?, std::env::current_exe()?)?;
            let shortcut_engine = engine.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = shortcut_engine.refresh_desktop_shortcut_icons() {
                    log::warn!("Could not refresh MultiAWE shortcut icons: {error}");
                }
            });
            let config = engine.storage.read().ok();
            let close_to_tray = config
                .as_ref()
                .is_none_or(|c| c.settings.close_behavior == "tray");
            let handle = app.handle().clone();
            let companion = Arc::new(tray::Companion::new(
                &engine.storage.data,
                &engine.executable,
            ));
            companion.ensure_running(|| {
                config
                    .as_ref()
                    .is_some_and(|c| c.profiles.iter().any(|profile| profile.source != "default"))
            });
            let tray_companion = companion.clone();
            let tray_engine = Arc::downgrade(&engine);
            engine.listen(Arc::new(move |snapshot| {
                let _ = handle.emit("runtime-updated", &snapshot);
                tray_companion.ensure_running(|| {
                    tray_engine
                        .upgrade()
                        .and_then(|engine| engine.storage.read().ok())
                        .is_some_and(|config| {
                            config
                                .profiles
                                .iter()
                                .filter(|p| p.source != "default")
                                .any(|p| {
                                    snapshot.profiles.iter().any(|state| {
                                        state.id == p.id
                                            && (state.main_pid.is_some()
                                                || state.state == "starting")
                                    })
                                })
                        })
                });
            }));
            let handle = app.handle().clone();
            engine.listen_errors(Arc::new(move |error| {
                let _ = handle.emit("runtime-error", error);
            }));
            app.manage(AppState {
                engine: engine.clone(),
                companion,
                close_to_tray: AtomicBool::new(close_to_tray),
            });
            tray::create(app.handle(), config.as_ref())?;
            session::initialize(app.handle().clone());
            if let Some(window) = app.get_webview_window("main") {
                webview::configure(&window)?;
            }
            engine.start_monitor();
            engine.start_session_maintenance();
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            updates::setup(app)?;
            lifecycle::listen_for_setup_exit(app.handle());
            Ok(())
        })
        .on_window_event(lifecycle::on_window_event)
        .build({
            let mut ctx = context();
            if std::env::args().nth(1).as_deref() == Some("--cli-background") {
                for window in &mut ctx.config_mut().app.windows {
                    window.visible = false;
                }
            }
            ctx
        })
        .expect("error while building MultiAWE")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<AppState>().engine.stop_monitor();
            }
        });
}

pub fn run_instance_trays(data: std::path::PathBuf) -> Result<(), Box<dyn std::error::Error>> {
    let mut context = context();
    context.config_mut().app.windows.clear();
    tray::run_companion(data, context)
}

fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}
