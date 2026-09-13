use crate::{AppState, lifecycle, tray_chats};
use multi_awe_engine::{
    Engine, Request, Storage,
    helpers::appearance_paused,
    models::Profile,
    platform::windows::{
        ffi::{CreateMutexW, OpenMutexW, OwnedHandle, wide},
        icon, installation, launcher,
        tray::ChatGptTray,
    },
    profiles, runtime,
};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    hash::{DefaultHasher, Hash, Hasher},
    io::BufReader,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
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
        IDYES, MB_DEFBUTTON2, MB_ICONERROR, MB_ICONQUESTION, MB_SETFOREGROUND, MB_YESNO,
        MessageBoxW,
    },
};

const MANAGER: &str = "manager-tray";
const INSTANCE_PREFIX: &str = "profile-tray-";
const VISIBLE_ITEMS: usize = 3;

#[derive(Default)]
struct TrayState {
    shown: HashMap<String, TrayDisplay>,
    native_chatgpt: ChatGptTray,
}

fn manager_menu(app: &AppHandle, profiles: &[Profile]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "show",
        "打开 MultiAWE",
        true,
        None::<&str>,
    )?)?;
    if !profiles.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for profile in profiles.iter().take(VISIBLE_ITEMS) {
            menu.append(&profile_item(app, profile)?)?;
        }
        if profiles.len() > VISIBLE_ITEMS {
            let more = Submenu::new(app, "更多实例", true)?;
            for profile in profiles.iter().skip(VISIBLE_ITEMS) {
                more.append(&profile_item(app, profile)?)?;
            }
            menu.append(&more)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "退出管理器",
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
                let _ = app.emit("launch-request", vec!["--profile", profile, "--focus"]);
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

pub(crate) fn create(app: &AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id(MANAGER)
        .tooltip("MultiAWE · 多实例管理")
        .menu(&manager_menu(app, &[])?)
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[tauri::command]
pub fn set_tray_profiles(app: AppHandle) -> Result<(), String> {
    let engine = &app.state::<AppState>().engine;
    let config = engine.storage.read().map_err(|error| error.message)?;
    if let Some(tray) = app.tray_by_id(MANAGER) {
        let menu = manager_menu(&app, &config.profiles).map_err(|error| error.to_string())?;
        tray.set_menu(Some(menu))
            .map_err(|error| error.to_string())?;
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
            mutex: companion_mutex(data),
            last_launch: Mutex::default(),
        }
    }

    pub(crate) fn ensure_running(&self, needed: impl FnOnce() -> bool) {
        let lock = OwnedHandle(unsafe { OpenMutexW(0x0010_0000, 0, self.mutex.as_ptr()) });
        if !lock.0.is_null() {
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

fn companion_mutex(data: &Path) -> Vec<u16> {
    let mut hash = DefaultHasher::new();
    let data = data.canonicalize().unwrap_or_else(|_| data.to_owned());
    data.to_string_lossy().to_lowercase().hash(&mut hash);
    wide(format!(
        "Local\\MultiAWE.InstanceTrays.{:016x}",
        hash.finish()
    ))
}

pub(crate) fn run_companion(
    data: PathBuf,
    context: tauri::Context<tauri::Wry>,
) -> Result<(), Box<dyn std::error::Error>> {
    let name = companion_mutex(&data);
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
    engine.stop_sampling();
    let app = tauri::Builder::default()
        .manage(engine)
        .manage(Mutex::new(TrayState::default()))
        .on_menu_event(companion_menu)
        .on_tray_icon_event(companion_click)
        .setup(|app| {
            let app = app.handle().clone();
            let engine = app.state::<Arc<Engine>>().inner().clone();
            std::thread::spawn(move || watch_instances(&app, &engine.storage));
            Ok(())
        })
        .build(context)?;
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            restore_native_chatgpt(app);
        }
    });
    Ok(())
}

fn watch_instances(app: &AppHandle, storage: &Storage) {
    let mut last_instance = Instant::now();
    loop {
        match runtime::tray_profiles_with_pids(storage) {
            Ok(tray_profiles) => {
                if !tray_profiles.profiles.is_empty() {
                    last_instance = Instant::now();
                }
                let pids = tray_profiles
                    .profiles
                    .iter()
                    .filter(|(profile, _)| profile.app == multi_awe_engine::models::CHATGPT)
                    .map(|(_, pid)| *pid)
                    .collect::<HashSet<_>>();
                let source_pids = tray_profiles.source_pids;
                let profiles = tray_profiles
                    .profiles
                    .into_iter()
                    .map(|(profile, _)| TrayDisplay::new(profile))
                    .collect::<Vec<_>>();
                let handle = app.clone();
                if app
                    .run_on_main_thread(move || {
                        if let Err(error) = sync_instances(&handle, profiles, pids, source_pids) {
                            log::warn!("Could not synchronize instance trays: {error}");
                        }
                    })
                    .is_err()
                {
                    restore_native_chatgpt(app);
                    app.exit(0);
                    break;
                }
                // Give in-flight launches and restarts time to register their new main process.
                if last_instance.elapsed() >= Duration::from_secs(45) {
                    restore_native_chatgpt(app);
                    app.exit(0);
                    break;
                }
            }
            Err(error) => log::warn!("Could not read instance tray state: {error}"),
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

struct TrayDisplay {
    chats: Vec<tray_chats::Chat>,
    profile: Profile,
}

impl TrayDisplay {
    fn new(profile: Profile) -> Self {
        let chats = tray_chats::for_profile(&profile);
        Self { chats, profile }
    }
}

fn sync_instances(
    app: &AppHandle,
    profiles: Vec<TrayDisplay>,
    pids: HashSet<u32>,
    source_pids: HashSet<u32>,
) -> tauri::Result<()> {
    let state = app.state::<Mutex<TrayState>>();
    let mut state = state.lock().unwrap_or_else(|error| error.into_inner());
    let shown = &mut state.shown;
    shown.retain(|id, _| {
        let keep = profiles.iter().any(|display| display.profile.id == *id);
        if !keep {
            app.remove_tray_by_id(&format!("{INSTANCE_PREFIX}{id}"));
        }
        keep
    });
    for display in profiles {
        let profile = &display.profile;
        let old = shown.get(&profile.id);
        let icon_changed = old.is_none_or(|old| old.profile.color != profile.color);
        if !icon_changed
            && old.is_some_and(|old| old.profile.name == profile.name && old.chats == display.chats)
        {
            continue;
        }
        let tray_id = format!("{INSTANCE_PREFIX}{}", profile.id);
        let menu = instance_menu(app, &display)?;
        let engine = app.state::<Arc<Engine>>();
        let image = || {
            instance_icon(&engine.storage.data, profile)
                .or_else(|| app.default_window_icon().cloned().map(Image::to_owned))
        };
        if let Some(tray) = app.tray_by_id(&tray_id) {
            tray.set_tooltip(Some(&profile.name))?;
            tray.set_menu(Some(menu))?;
            if icon_changed {
                tray.set_icon(image())?;
            }
        } else {
            let mut tray = TrayIconBuilder::with_id(tray_id)
                .tooltip(&profile.name)
                .menu(&menu)
                .show_menu_on_left_click(false);
            if let Some(image) = image() {
                tray = tray.icon(image);
            }
            tray.build(app)?;
        }
        shown.insert(profile.id.clone(), display);
    }
    state.native_chatgpt.update(&pids, &source_pids);
    Ok(())
}

fn restore_native_chatgpt(app: &AppHandle) {
    let state = app.state::<Mutex<TrayState>>();
    state
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .native_chatgpt
        .restore();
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

fn instance_menu(app: &AppHandle, display: &TrayDisplay) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let id = &display.profile.id;
    if !display.chats.is_empty() {
        menu.append(&MenuItem::new(app, "最近会话", false, None::<&str>)?)?;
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
        for chat in display.chats.iter().take(VISIBLE_ITEMS) {
            menu.append(&chat_item(chat)?)?;
        }
        if display.chats.len() > VISIBLE_ITEMS {
            let more = Submenu::new(app, "更多会话", true)?;
            for chat in display.chats.iter().skip(VISIBLE_ITEMS) {
                more.append(&chat_item(chat)?)?;
            }
            menu.append(&more)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        format!("chat:{id}:new"),
        "新建会话",
        true,
        None::<&str>,
    )?)?;
    for (action, label) in [("focus", "打开窗口"), ("manager", "在 MultiAWE 中查看")] {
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
        "退出实例",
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
        let result = match action.as_str() {
            "focus" => engine.execute(Request::Focus { id }).map(|_| ()),
            "stop" => {
                let confirmed = message_box(
                    "退出此实例？正在进行的任务可能中断。",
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
                    .map_err(|_| Error::new("会话链接无效。"))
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
