use crate::lifecycle;
use tauri::{
    Emitter,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
#[derive(Clone, serde::Deserialize)]
pub struct TrayProfile {
    pub id: String,
    pub name: String,
}
fn menu(app: &tauri::AppHandle, profiles: Vec<TrayProfile>) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "show",
        "打开 MultiAWE",
        true,
        None::<&str>,
    )?)?;
    for profile in profiles.into_iter().take(100) {
        if profile.id.len() == 36
            && profile
                .id
                .chars()
                .all(|c| c.is_ascii_hexdigit() || c == '-')
        {
            menu.append(&MenuItem::with_id(
                app,
                format!("profile:{}", profile.id),
                format!("打开 {}", profile.name),
                true,
                None::<&str>,
            )?)?;
        }
    }
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "退出管理器（保留实例）",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}
fn profile_menu(app: &tauri::AppHandle, id: &str, name: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(app, format!("open:{id}"), format!("打开 {name}"), true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "show", "打开 MultiAWE", true, None::<&str>)?)?;
    Ok(menu)
}
fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}
fn open_profile(app: &tauri::AppHandle, id: &str) {
    lifecycle::show(app);
    let _ = app.emit("launch-request", vec!["--profile", id, "--focus"]);
}
pub fn create(app: &tauri::AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id("manager-tray")
        .tooltip("MultiAWE · 多实例管理")
        .menu(&menu(app, Vec::new())?)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => lifecycle::show(app),
            "quit" => app.exit(0),
            id if id.starts_with("profile:") => open_profile(app, &id[8..]),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if matches!(event, tauri::tray::TrayIconEvent::DoubleClick { .. }) {
                lifecycle::show(icon.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
#[tauri::command]
pub fn set_tray_profiles(app: tauri::AppHandle, profiles: Vec<TrayProfile>) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("manager-tray") {
        tray.set_menu(Some(menu(&app, profiles.clone()).map_err(|e| e.to_string())?))
            .map_err(|e| e.to_string())?;
    }
    for id in profiles.iter().filter(|p| valid_id(&p.id)).map(|p| p.id.clone()) {
        let tray_id = format!("profile-tray-{id}");
        if app.tray_by_id(&tray_id).is_some() { continue; }
        let profile = profiles.iter().find(|p| p.id == id).expect("profile exists");
        let mut builder = TrayIconBuilder::with_id(&tray_id)
            .tooltip(format!("MultiAWE · {}", profile.name))
            .menu(&profile_menu(&app, &id, &profile.name).map_err(|e| e.to_string())?)
            .on_menu_event({ let id = id.clone(); move |app, event| {
                if event.id.as_ref() == "show" || event.id.as_ref() == format!("open:{id}") { open_profile(app, &id); }
            }})
            .on_tray_icon_event({ let id = id.clone(); move |icon, event| {
                if matches!(event, tauri::tray::TrayIconEvent::DoubleClick { .. } | tauri::tray::TrayIconEvent::Click { .. }) { open_profile(icon.app_handle(), &id); }
            }});
        if let Some(icon) = app.default_window_icon() { builder = builder.icon(icon.clone()); }
        builder.build(&app).map_err(|e| e.to_string())?;
    }
    Ok(())
}
