use crate::lifecycle;
use tauri::{
    Emitter,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
#[derive(serde::Deserialize)]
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
pub fn create(app: &tauri::AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id("manager-tray")
        .tooltip("MultiAWE · 多实例管理")
        .menu(&menu(app, Vec::new())?)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => lifecycle::show(app),
            "quit" => app.exit(0),
            id if id.starts_with("profile:") => {
                lifecycle::show(app);
                let _ = app.emit("launch-request", vec!["--profile", &id[8..]]);
            }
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
        tray.set_menu(Some(menu(&app, profiles).map_err(|e| e.to_string())?))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
