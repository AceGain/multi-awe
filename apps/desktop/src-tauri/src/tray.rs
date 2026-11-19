use crate::{AppState, lifecycle};
use multi_awe_engine::{
    Request,
    models::{Profile, Snapshot},
    platform::windows::{icon, installation, tray::ChatGptTray},
};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::BufReader,
    path::Path,
    sync::Mutex,
};
use tauri::{
    AppHandle, Emitter, Manager,
    image::Image,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const MANAGER: &str = "manager-tray";
const INSTANCE_PREFIX: &str = "profile-tray-";

#[derive(PartialEq)]
struct TrayDisplay {
    name: String,
    color: String,
    chatgpt: bool,
}

#[derive(Default)]
struct TrayState {
    shown: HashMap<String, TrayDisplay>,
    native_chatgpt: ChatGptTray,
}

#[derive(Default)]
pub(crate) struct InstanceTrays(Mutex<TrayState>);

fn manager_menu(app: &AppHandle, profiles: &[Profile]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "show",
        "打开 MultiAWE",
        true,
        None::<&str>,
    )?)?;
    for app_id in ["chatgpt", "opencode"] {
        let mut group = profiles
            .iter()
            .take(100)
            .filter(|profile| profile.app == app_id)
            .peekable();
        if group.peek().is_none() {
            continue;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for profile in group {
            menu.append(&MenuItem::with_id(
                app,
                format!("profile:{}", profile.id),
                format!("打开 {}", profile.name),
                true,
                None::<&str>,
            )?)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "退出管理器（保留实例）",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

fn focus_profile(app: &AppHandle, id: &str) {
    let engine = app.state::<AppState>().engine.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = engine.execute(Request::Focus { id });
    });
}

pub(crate) fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id.as_ref();
    match id {
        "show" => lifecycle::show(app),
        "quit" => app.exit(0),
        _ => {
            if let Some(profile) = id.strip_prefix("profile:") {
                lifecycle::show(app);
                let _ = app.emit("launch-request", vec!["--profile", profile, "--focus"]);
            } else if let Some(profile) = id.strip_prefix("focus:") {
                focus_profile(app, profile);
            }
        }
    }
}

pub(crate) fn on_tray_event(app: &AppHandle, event: TrayIconEvent) {
    match event {
        TrayIconEvent::DoubleClick { id, .. } if id.as_ref() == MANAGER => lifecycle::show(app),
        TrayIconEvent::Click {
            id,
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } => {
            if let Some(profile) = id.as_ref().strip_prefix(INSTANCE_PREFIX) {
                focus_profile(app, profile);
            }
        }
        _ => {}
    }
}

pub(crate) fn create(app: &AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id(MANAGER)
        .tooltip("MultiAWE · 多实例管理")
        .menu(&manager_menu(app, &[])?);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn instance_icon(data: &Path, profile: &Profile) -> Option<Image<'static>> {
    let installation = installation::for_app(&profile.app)?;
    let path = icon::ensure(data, profile, &installation).ok()?;
    let ico = ico::IconDir::read(BufReader::new(File::open(path).ok()?)).ok()?;
    let entry = ico
        .entries()
        .iter()
        .min_by_key(|entry| entry.width().abs_diff(32))?;
    let image = entry.decode().ok()?;
    Some(Image::new_owned(
        image.rgba_data().to_vec(),
        image.width(),
        image.height(),
    ))
}

fn instance_tray_profiles<'a>(
    profiles: &'a [Profile],
    running: &HashSet<&str>,
) -> Vec<&'a Profile> {
    profiles
        .iter()
        .filter(|profile| {
            (profile.app == "chatgpt" || profile.source != "default")
                && running.contains(profile.id.as_str())
        })
        .collect()
}

fn sync_instances(
    app: &AppHandle,
    data: &Path,
    profiles: &[Profile],
    running: &HashSet<&str>,
) -> tauri::Result<()> {
    let profiles = instance_tray_profiles(profiles, running);
    let state = app.state::<InstanceTrays>();
    let mut state = state.0.lock().unwrap_or_else(|error| error.into_inner());
    let shown = &mut state.shown;
    shown.retain(|id, _| {
        let keep = profiles.iter().any(|profile| profile.id == *id);
        if !keep {
            app.remove_tray_by_id(&format!("{INSTANCE_PREFIX}{id}"));
        }
        keep
    });
    for profile in profiles {
        let id = &profile.id;
        let display = TrayDisplay {
            name: profile.name.clone(),
            color: profile.color.clone(),
            chatgpt: profile.app == "chatgpt",
        };
        if shown.get(id) == Some(&display) {
            continue;
        }
        let tray_id = format!("{INSTANCE_PREFIX}{id}");
        let menu = Menu::new(app)?;
        menu.append(&MenuItem::with_id(
            app,
            format!("focus:{id}"),
            format!("定位 {}", profile.name),
            true,
            None::<&str>,
        )?)?;
        menu.append(&MenuItem::with_id(
            app,
            "show",
            "打开 MultiAWE",
            true,
            None::<&str>,
        )?)?;
        let tooltip = profile.name.as_str();
        let image = instance_icon(data, profile)
            .or_else(|| app.default_window_icon().cloned().map(Image::to_owned));
        if let Some(tray) = app.tray_by_id(&tray_id) {
            tray.set_tooltip(Some(tooltip))?;
            tray.set_menu(Some(menu))?;
            tray.set_icon(image)?;
        } else {
            let mut tray = TrayIconBuilder::with_id(tray_id)
                .tooltip(tooltip)
                .menu(&menu)
                .show_menu_on_left_click(false);
            if let Some(image) = image {
                tray = tray.icon(image);
            }
            tray.build(app)?;
        }
        shown.insert(id.clone(), display);
    }
    Ok(())
}

pub(crate) fn reconcile_native_chatgpt(app: &AppHandle, snapshot: &Snapshot) {
    let state = app.state::<InstanceTrays>();
    let mut state = state.0.lock().unwrap_or_else(|error| error.into_inner());
    let pids = snapshot
        .profiles
        .iter()
        .filter(|profile| {
            state
                .shown
                .get(&profile.id)
                .is_some_and(|display| display.chatgpt)
        })
        .filter_map(|profile| profile.main_pid)
        .collect();
    state.native_chatgpt.update(&pids);
}

pub(crate) fn restore_native_chatgpt(app: &AppHandle) {
    let state = app.state::<InstanceTrays>();
    state
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .native_chatgpt
        .restore();
}

#[tauri::command]
pub fn set_tray_profiles(app: AppHandle) -> Result<(), String> {
    let engine = &app.state::<AppState>().engine;
    let config = engine.storage.read().map_err(|error| error.message)?;
    let snapshot = engine.cached();
    let running = snapshot
        .iter()
        .flat_map(|snapshot| &snapshot.profiles)
        .filter(|profile| profile.main_pid.is_some())
        .map(|profile| profile.id.as_str())
        .collect();
    sync_instances(&app, &engine.storage.data, &config.profiles, &running)
        .map_err(|error| error.to_string())?;
    if let Some(snapshot) = &snapshot {
        reconcile_native_chatgpt(&app, snapshot);
    }
    if let Some(tray) = app.tray_by_id(MANAGER) {
        tray.set_menu(Some(
            manager_menu(&app, &config.profiles).map_err(|error| error.to_string())?,
        ))
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use multi_awe_engine::models::{ProfileInput, ProxyConfig};

    fn profile(app: &str, source: &str, id: &str) -> Profile {
        Profile {
            id: id.into(),
            created_at: String::new(),
            input: ProfileInput {
                app: app.into(),
                name: id.into(),
                note: String::new(),
                color: "#335577".into(),
                source: source.into(),
                root: String::new(),
                proxy: ProxyConfig {
                    mode: "system".into(),
                    url: String::new(),
                },
            },
        }
    }

    #[test]
    fn each_running_chatgpt_profile_gets_a_tray_icon() {
        let profiles = [
            profile("chatgpt", "default", "chatgpt-source"),
            profile("opencode", "default", "opencode-source"),
            profile("chatgpt", "managed", "chatgpt-a"),
            profile("chatgpt", "imported", "chatgpt-b"),
            profile("opencode", "imported", "opencode-running"),
        ];
        for expected in [
            vec![],
            vec!["chatgpt-source"],
            vec!["chatgpt-b"],
            vec!["chatgpt-a", "chatgpt-b"],
            vec!["chatgpt-source", "chatgpt-a", "chatgpt-b"],
        ] {
            let mut running: HashSet<_> = expected.iter().copied().collect();
            running.extend(["opencode-source", "opencode-running"]);

            let ids: Vec<_> = instance_tray_profiles(&profiles, &running)
                .into_iter()
                .map(|profile| profile.id.as_str())
                .collect();
            let mut expected = expected;
            expected.push("opencode-running");
            assert_eq!(ids, expected);
        }
    }
}
