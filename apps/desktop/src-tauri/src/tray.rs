use crate::{AppState, lifecycle, session, tray_chats};
use multi_awe_engine::{
    Engine, Request, Storage,
    helpers::appearance_paused,
    models::{CHATGPT, Config, Locale, Profile},
    platform::windows::{
        ffi::{CreateMutexW, OpenMutexW, OwnedHandle, wide},
        icon, launcher,
        tray::NativeTrays,
    },
    profiles, runtime,
};
use std::{
    collections::HashMap,
    fs::File,
    hash::{DefaultHasher, Hash, Hasher},
    io::BufReader,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager,
    image::Image,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
    UI::WindowsAndMessaging::{
        FindWindowW, GetWindowThreadProcessId, IDYES, MB_DEFBUTTON2, MB_ICONERROR, MB_ICONQUESTION,
        MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
    },
};

const MANAGER: &str = "manager-tray";
const INSTANCE_PREFIX: &str = "profile-tray-";
const VISIBLE_PROFILES: usize = 10;
const VISIBLE_CHATS: usize = 10;

enum TrayUpdate {
    Published(HashMap<u32, String>),
    Exit,
}

fn manager_menu(
    app: &AppHandle,
    profiles: &[Profile],
    locale: Locale,
) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "show",
        locale.text("打开 MultiAWE", "開啟 MultiAWE", "Open MultiAWE"),
        true,
        None::<&str>,
    )?)?;
    if !profiles.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for profile in profiles.iter().take(VISIBLE_PROFILES) {
            menu.append(&profile_item(app, profile)?)?;
        }
        if profiles.len() > VISIBLE_PROFILES {
            let more = Submenu::new(
                app,
                locale.text("更多实例", "更多實例", "More instances"),
                true,
            )?;
            for profile in profiles.iter().skip(VISIBLE_PROFILES) {
                more.append(&profile_item(app, profile)?)?;
            }
            menu.append(&more)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        locale.text("退出管理器", "結束管理器", "Quit manager"),
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

fn profile_item(app: &AppHandle, profile: &Profile) -> tauri::Result<MenuItem<tauri::Wry>> {
    MenuItem::with_id(
        app,
        format!("profile:{}", profile.id),
        tray_label(&profile.name, 48),
        true,
        None::<&str>,
    )
}

pub(crate) fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id.as_ref();
    match id {
        "show" => lifecycle::show(app),
        "quit" => app.exit(0),
        _ => {
            if let Some(profile) = id.strip_prefix("profile:") {
                lifecycle::show(app);
                session::enqueue(app, session::Launch::FocusOrStart(profile.into()));
            }
        }
    }
}

pub(crate) fn on_tray_event(app: &AppHandle, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        id,
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
    } = event
        && id.as_ref() == MANAGER
    {
        lifecycle::show(app);
    }
}

fn manager_tooltip(locale: Locale) -> &'static str {
    locale.text(
        "MultiAWE · 多实例管理",
        "MultiAWE · 多實例管理",
        "MultiAWE · Instance manager",
    )
}

pub(crate) fn create(app: &AppHandle, config: Option<&Config>) -> tauri::Result<()> {
    let (profiles, locale) = config
        .map(|c| (c.profiles.as_slice(), c.settings.locale))
        .unwrap_or_default();
    let mut tray = TrayIconBuilder::with_id(MANAGER)
        .tooltip(manager_tooltip(locale))
        .menu(&manager_menu(app, profiles, locale)?)
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(Mutex::new(ManagerMenu::new(profiles, locale)));
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
struct ManagerMenu {
    locale: Locale,
    entries: Vec<(String, String)>,
}

impl ManagerMenu {
    fn new(profiles: &[Profile], locale: Locale) -> Self {
        Self {
            locale,
            entries: profiles
                .iter()
                .map(|p| (p.id.clone(), p.name.clone()))
                .collect(),
        }
    }
}

// Config writes and bootstrap responses from the GUI and CLI share this path.
// Reload under the menu lock so a late auto-launch result cannot undo a newer menu.
pub(crate) fn sync_manager(app: &AppHandle) {
    let menu = app.state::<Mutex<ManagerMenu>>();
    let mut previous = menu.lock().unwrap();
    let state = app.state::<AppState>();
    let config = match state.engine.storage.read() {
        Ok(config) => config,
        Err(error) => {
            let _ = app.emit("tray-error", error);
            return;
        }
    };
    state.close_to_tray.store(
        config.settings.close_behavior == "tray",
        std::sync::atomic::Ordering::Relaxed,
    );
    let current = ManagerMenu::new(&config.profiles, config.settings.locale);
    if *previous == current {
        return;
    }
    match apply_manager_menu(app, &config) {
        Ok(()) => *previous = current,
        Err(error) => {
            let _ = app.emit("tray-error", error.to_string());
        }
    }
}

fn apply_manager_menu(app: &AppHandle, config: &Config) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id(MANAGER) {
        let locale = config.settings.locale;
        let menu = manager_menu(app, &config.profiles, locale)?;
        tray.set_menu(Some(menu))?;
        tray.set_tooltip(Some(manager_tooltip(locale)))?;
    }
    Ok(())
}

pub(crate) struct Companion {
    data: PathBuf,
    executable: PathBuf,
    mutex: Vec<u16>,
    last_launch: Mutex<Option<Instant>>,
}

impl Companion {
    pub(crate) fn new(data: &Path, executable: &Path) -> Self {
        Self {
            data: data.to_owned(),
            executable: executable.to_owned(),
            mutex: tray_mutex(data),
            last_launch: Mutex::default(),
        }
    }

    pub(crate) fn ensure_running(&self, needed: impl FnOnce() -> bool) {
        if mutex_exists(&self.mutex) {
            return;
        }
        let Ok(mut last_launch) = self.last_launch.lock() else {
            return;
        };
        if last_launch.is_some_and(|started| started.elapsed() < Duration::from_secs(3)) {
            return;
        }
        if !needed() || appearance_paused(&self.data) {
            return;
        }
        *last_launch = Some(Instant::now());
        if let Err(error) = launcher::hidden(&self.executable)
            .arg("--instance-trays")
            .arg(&self.data)
            .spawn()
        {
            log::warn!("Could not start the instance tray process: {error}");
        }
    }
}

fn tray_mutex(data: &Path) -> Vec<u16> {
    let mut hash = DefaultHasher::new();
    let data = data.canonicalize().unwrap_or_else(|_| data.to_owned());
    data.to_string_lossy().to_lowercase().hash(&mut hash);
    wide(format!(
        "Local\\MultiAWE.InstanceTrays.{:016x}",
        hash.finish()
    ))
}

fn mutex_exists(name: &[u16]) -> bool {
    let handle = OwnedHandle(unsafe { OpenMutexW(0x0010_0000, 0, name.as_ptr()) });
    !handle.0.is_null()
}

pub(crate) fn run_companion(
    data: PathBuf,
    context: tauri::Context<tauri::Wry>,
) -> Result<(), Box<dyn std::error::Error>> {
    let name = tray_mutex(&data);
    let lock = OwnedHandle(unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) });
    let error = unsafe { GetLastError() };
    if lock.0.is_null() {
        return Err(std::io::Error::from_raw_os_error(error as i32).into());
    }
    if error == ERROR_ALREADY_EXISTS {
        return Ok(());
    }
    if appearance_paused(&data) {
        return Ok(());
    }
    let engine = Engine::new(data, std::env::current_exe()?)?;
    let app = tauri::Builder::default()
        .manage(engine.clone())
        .manage(Mutex::new(HashMap::<String, TrayDisplay>::new()))
        .on_menu_event(companion_menu)
        .on_tray_icon_event(companion_click)
        .build(context)?;
    lifecycle::listen_for_setup_exit(app.handle());
    let handle = app.handle().clone();
    let (shutdown, messages) = mpsc::channel();
    let published = shutdown.clone();
    let worker = std::thread::spawn(move || {
        watch_instances(&handle, &engine.storage, published, messages);
    });
    let code = app.run_return(|_, _| {});
    let _ = shutdown.send(TrayUpdate::Exit);
    worker
        .join()
        .map_err(|_| std::io::Error::other("Instance tray watcher stopped unexpectedly"))?;
    if code != 0 {
        return Err(std::io::Error::other(format!("Instance tray exited with code {code}")).into());
    }
    Ok(())
}

fn watch_instances(
    app: &AppHandle,
    storage: &Storage,
    published: mpsc::Sender<TrayUpdate>,
    messages: mpsc::Receiver<TrayUpdate>,
) {
    let mut last_instance = Instant::now();
    let mut native = NativeTrays::default();
    let mut shell = None;
    let idle = loop {
        match runtime::tray_profiles_with_pids(storage) {
            Ok(tray_profiles) => {
                let profiles = tray_profiles
                    .profiles
                    .into_iter()
                    .map(|(profile, pid)| (TrayDisplay::new(profile, tray_profiles.locale), pid))
                    .collect::<Vec<_>>();
                if !profiles.is_empty() {
                    last_instance = Instant::now();
                }
                let handle = app.clone();
                let notify = published.clone();
                let taskbar = explorer_taskbar();
                let shell_changed = shell.replace(taskbar) != Some(taskbar);
                if app
                    .run_on_main_thread(move || {
                        let replacements = sync_instances(&handle, profiles, shell_changed);
                        let _ = notify.send(TrayUpdate::Published(replacements));
                    })
                    .is_err()
                {
                    break false;
                }
                let Ok(TrayUpdate::Published(replacements)) = messages.recv() else {
                    break false;
                };
                native.update(
                    &replacements,
                    &tray_profiles.source_pids,
                    &tray_profiles.installations,
                );
                // Give in-flight launches and restarts time to register their new main process.
                if last_instance.elapsed() >= Duration::from_secs(45) {
                    break true;
                }
            }
            Err(error) => log::warn!("Could not read instance tray state: {error}"),
        }
        if !matches!(
            messages.recv_timeout(Duration::from_secs(2)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            break false;
        }
    };
    native.restore();
    if idle {
        app.exit(0);
    }
}

fn explorer_taskbar() -> (usize, u32) {
    let window = unsafe { FindWindowW(wide("Shell_TrayWnd").as_ptr(), std::ptr::null()) };
    let mut pid = 0;
    if !window.is_null() {
        unsafe { GetWindowThreadProcessId(window, &mut pid) };
    }
    (window as usize, pid)
}

struct TrayDisplay {
    chats: Vec<tray_chats::Chat>,
    profile: Profile,
    locale: Locale,
}

impl TrayDisplay {
    fn new(profile: Profile, locale: Locale) -> Self {
        let chats = tray_chats::for_profile(&profile);
        Self {
            chats,
            profile,
            locale,
        }
    }

    fn same_icon(&self, other: &Self) -> bool {
        self.profile.app == other.profile.app && self.profile.color == other.profile.color
    }
}

fn sync_instances(
    app: &AppHandle,
    profiles: Vec<(TrayDisplay, u32)>,
    shell_changed: bool,
) -> HashMap<u32, String> {
    let shown = app.state::<Mutex<HashMap<String, TrayDisplay>>>();
    let mut shown = shown.lock().unwrap_or_else(|error| error.into_inner());
    shown.retain(|id, _| {
        let keep = profiles
            .iter()
            .any(|(display, _)| display.profile.id == *id);
        if !keep {
            app.remove_tray_by_id(&format!("{INSTANCE_PREFIX}{id}"));
        }
        keep
    });
    let mut replacements = HashMap::new();
    for (display, pid) in profiles {
        let profile = &display.profile;
        let tray_id = format!("{INSTANCE_PREFIX}{}", profile.id);
        if let Err(error) = sync_icon(
            app,
            &tray_id,
            &display,
            shown.get(&profile.id),
            shell_changed,
        ) {
            log::warn!(
                "Could not display tray icon for profile {}: {error}",
                profile.id
            );
            app.remove_tray_by_id(&tray_id);
            shown.remove(&profile.id);
            continue;
        }
        replacements.insert(pid, profile.app.clone());
        shown.insert(profile.id.clone(), display);
    }
    replacements
}

fn sync_icon(
    app: &AppHandle,
    tray_id: &str,
    display: &TrayDisplay,
    old: Option<&TrayDisplay>,
    shell_changed: bool,
) -> tauri::Result<()> {
    let profile = &display.profile;
    let engine = app.state::<Arc<Engine>>();
    let tray = if let Some(tray) = app.tray_by_id(tray_id) {
        let same_icon = old.is_some_and(|old| old.same_icon(display));
        if same_icon
            && old.is_some_and(|old| {
                old.profile.name == profile.name
                    && old.chats == display.chats
                    && old.locale == display.locale
            })
        {
            if !shell_changed {
                return Ok(());
            }
        } else {
            if !same_icon {
                tray.set_icon(Some(instance_icon(&engine.storage.data, profile)?))?;
            }
            tray.set_menu(Some(instance_menu(app, display)?))?;
        }
        tray
    } else {
        TrayIconBuilder::with_id(tray_id)
            .icon(instance_icon(&engine.storage.data, profile)?)
            .tooltip(&profile.name)
            .menu(&instance_menu(app, display)?)
            .show_menu_on_left_click(false)
            .build(app)?
    };
    // The Windows tray builder can return success even when Explorer rejected
    // NIM_ADD. NIM_MODIFY confirms registration, including in the overflow.
    tray.set_tooltip(Some(&profile.name))
}

fn instance_icon(data: &Path, profile: &Profile) -> tauri::Result<Image<'static>> {
    let path = icon::ensure(data, profile).map_err(std::io::Error::other)?;
    let ico = ico::IconDir::read(BufReader::new(File::open(path)?))?;
    let entry = ico
        .entries()
        .iter()
        .min_by_key(|entry| entry.width().abs_diff(32))
        .ok_or_else(|| {
            tauri::Error::InvalidIcon(std::io::Error::other("ICO contains no frames"))
        })?;
    let image = entry.decode()?;
    Ok(Image::new_owned(
        image.rgba_data().to_vec(),
        image.width(),
        image.height(),
    ))
}

fn instance_menu(app: &AppHandle, display: &TrayDisplay) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let id = &display.profile.id;
    let locale = display.locale;
    if !display.chats.is_empty() {
        menu.append(&MenuItem::new(
            app,
            locale.text("最近会话", "近期對話", "Recent conversations"),
            false,
            None::<&str>,
        )?)?;
        let chat_item = |chat: &tray_chats::Chat| {
            MenuItem::with_id(
                app,
                format!("chat:{id}:{}", chat.id),
                format!(
                    "{}\t{}",
                    tray_label(&chat.title, 48),
                    tray_label(&chat.project, 22)
                ),
                true,
                None::<&str>,
            )
        };
        for chat in display.chats.iter().take(VISIBLE_CHATS) {
            menu.append(&chat_item(chat)?)?;
        }
        if display.chats.len() > VISIBLE_CHATS {
            let more = Submenu::new(
                app,
                locale.text("更多会话", "更多對話", "More conversations"),
                true,
            )?;
            for chat in display.chats.iter().skip(VISIBLE_CHATS) {
                more.append(&chat_item(chat)?)?;
            }
            menu.append(&more)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    if display.profile.app == CHATGPT && display.profile.source != "default" {
        menu.append(&MenuItem::with_id(
            app,
            format!("chat:{id}:new"),
            locale.text("新建会话", "新增對話", "New conversation"),
            true,
            None::<&str>,
        )?)?;
    }
    for (action, label) in [
        ("focus", locale.text("打开窗口", "開啟視窗", "Open window")),
        (
            "manager",
            locale.text(
                "在 MultiAWE 中查看",
                "在 MultiAWE 中查看",
                "View in MultiAWE",
            ),
        ),
    ] {
        menu.append(&MenuItem::with_id(
            app,
            format!("{action}:{id}"),
            label,
            true,
            None::<&str>,
        )?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        format!("stop:{id}"),
        locale.text("退出实例", "結束實例", "Quit instance"),
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

fn tray_label(text: &str, limit: usize) -> String {
    let mut chars = text.chars();
    let mut label = chars.by_ref().take(limit).collect::<String>();
    if chars.next().is_some() {
        label.push('…');
    }
    label.replace(char::is_control, " ").replace('&', "&&")
}

fn companion_click(app: &AppHandle, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        id,
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
    } = event
        && let Some(id) = id.as_ref().strip_prefix(INSTANCE_PREFIX)
    {
        instance_action(app, "focus", id, None);
    }
}

fn companion_menu(app: &AppHandle, event: MenuEvent) {
    let mut parts = event.id.as_ref().split(':');
    if let (Some(action), Some(id)) = (parts.next(), parts.next()) {
        instance_action(app, action, id, parts.next());
    }
}

fn instance_action(app: &AppHandle, action: &str, id: &str, thread: Option<&str>) {
    let engine = app.state::<Arc<Engine>>().inner().clone();
    let id = id.to_owned();
    let action = action.to_owned();
    let thread = thread.map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        use multi_awe_engine::error::Error;
        let locale = engine
            .storage
            .read()
            .map(|c| c.settings.locale)
            .unwrap_or_default();
        let result = match action.as_str() {
            "focus" => engine.execute(Request::Focus { id }).map(|_| ()),
            "stop" => {
                let confirmed = message_box(
                    locale.text(
                        "退出此实例？正在进行的任务可能中断。",
                        "結束這個實例？正在進行的工作可能會中斷。",
                        "Quit this instance? Running tasks may be interrupted.",
                    ),
                    MB_ICONQUESTION | MB_YESNO | MB_DEFBUTTON2,
                ) == IDYES;
                if confirmed {
                    engine.execute(Request::Stop { id }).map(|_| ())
                } else {
                    Ok(())
                }
            }
            "manager" => launcher::hidden(&engine.executable)
                .args(["--profile", &id, "--details"])
                .spawn()
                .map(|_| ())
                .map_err(Error::from),
            "chat" => match thread.as_deref() {
                Some("new") => profiles::open_codex_thread(&engine, &id, None),
                Some(thread) => Uuid::parse_str(thread)
                    .map_err(|_| {
                        Error::new(locale.text(
                            "会话链接无效。",
                            "對話連結無效。",
                            "Invalid conversation link.",
                        ))
                    })
                    .and_then(|thread| profiles::open_codex_thread(&engine, &id, Some(thread))),
                None => return,
            },
            _ => return,
        };
        if let Err(error) = result {
            message_box(&error.message, MB_ICONERROR);
        }
    });
}

fn message_box(text: &str, style: u32) -> i32 {
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            wide(text).as_ptr(),
            wide("MultiAWE").as_ptr(),
            style | MB_SETFOREGROUND,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use multi_awe_engine::models::{ANTIGRAVITY, CLAUDE};

    #[test]
    fn manager_menu_tracks_only_the_displayed_names_order_identity_and_locale() {
        let mut profiles: Vec<Profile> = ["one", "two"]
            .into_iter()
            .map(|id| {
                serde_json::from_value(serde_json::json!({
                    "id":id, "app":CHATGPT, "source":"default", "root":"", "name":id,
                    "color":"#ab1234", "note":"", "createdAt":"", "proxy":{"mode":"system","url":""}
                }))
                .unwrap()
            })
            .collect();
        let menu = |profiles: &[Profile]| ManagerMenu::new(profiles, Locale::default());
        let initial = menu(&profiles);
        profiles[0].input.note = "unrelated".into();
        assert_eq!(initial, menu(&profiles));
        assert_ne!(
            initial,
            ManagerMenu::new(&profiles, Locale::AmericanEnglish)
        );
        profiles.reverse();
        assert_ne!(initial, menu(&profiles));
        profiles.reverse();
        profiles[0].input.name = "renamed".into();
        assert_ne!(initial, menu(&profiles));
        profiles[0].input.name = "one".into();
        profiles[0].id = "replacement".into();
        assert_ne!(initial, menu(&profiles));
        assert_ne!(initial, menu(&profiles[1..]));
    }

    #[test]
    fn only_independent_tray_icons_use_the_same_pixels_as_the_profile_shortcut() {
        let data = std::env::temp_dir().join(format!("multiawe-tray-{}", Uuid::new_v4()));
        for app in [CHATGPT, CLAUDE, ANTIGRAVITY] {
            let mut profile: Profile = serde_json::from_value(serde_json::json!({
                "id":"fixture", "app":app, "source":"default", "root":"", "name":"fixture",
                "color":"#ab1234", "note":"", "createdAt":"", "proxy":{"mode":"system","url":""}
            }))
            .unwrap();
            assert!(instance_icon(&data, &profile).is_err());
            for kind in ["managed", "imported"] {
                profile.source = kind.into();
                let tray = instance_icon(&data, &profile).unwrap();
                let shortcut = icon::ensure(&data, &profile).unwrap();
                let ico =
                    ico::IconDir::read(BufReader::new(File::open(shortcut).unwrap())).unwrap();
                let expected = ico
                    .entries()
                    .iter()
                    .find(|entry| entry.width() == 32)
                    .unwrap()
                    .decode()
                    .unwrap();
                assert_eq!(tray.rgba(), expected.rgba_data());
            }
        }
        std::fs::remove_dir_all(data).unwrap();
    }
}
