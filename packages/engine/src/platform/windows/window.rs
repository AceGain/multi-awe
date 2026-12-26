use super::ffi::*;
use crate::{
    error::{Error, Result, require},
    models::Profile,
};
use std::{
    collections::{HashMap, HashSet},
    ffi::c_void,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GW_OWNER, GWL_EXSTYLE, GWL_STYLE, SW_RESTORE, WS_CHILD, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};
mod events;
mod icons;
pub(crate) use events::AppearanceEvents;
pub(crate) use icons::WindowIcons;
#[link(name = "user32")]
unsafe extern "system" {
    fn EnumWindows(
        callback: unsafe extern "system" fn(Handle, isize) -> i32,
        context: isize,
    ) -> i32;
    fn GetWindowThreadProcessId(window: Handle, pid: *mut u32) -> u32;
    fn IsWindowVisible(window: Handle) -> i32;
    fn GetWindowTextW(window: Handle, text: *mut u16, size: i32) -> i32;
    fn GetClassNameW(window: Handle, text: *mut u16, size: i32) -> i32;
    fn GetWindow(window: Handle, command: u32) -> Handle;
    fn GetWindowLongW(window: Handle, index: i32) -> i32;
    fn GetForegroundWindow() -> Handle;
    fn FlashWindow(window: Handle, invert: i32) -> i32;
    fn PostMessageW(window: Handle, message: u32, wparam: usize, lparam: isize) -> i32;
    fn ShowWindowAsync(window: Handle, command: i32) -> i32;
    fn IsIconic(window: Handle) -> i32;
    fn SetForegroundWindow(window: Handle) -> i32;
    fn GetDpiForWindow(window: Handle) -> u32;
    fn GetSystemMetricsForDpi(metric: i32, dpi: u32) -> i32;
    fn LoadImageW(
        instance: Handle,
        name: *const u16,
        kind: u32,
        width: i32,
        height: i32,
        flags: u32,
    ) -> Handle;
    fn DestroyIcon(icon: Handle) -> i32;
    fn SendMessageTimeoutW(
        window: Handle,
        message: u32,
        wparam: usize,
        lparam: isize,
        flags: u32,
        timeout: u32,
        result: *mut usize,
    ) -> isize;
}
#[link(name = "shell32")]
unsafe extern "system" {
    fn SHGetPropertyStoreForWindow(
        window: Handle,
        iid: *const Guid,
        store: *mut *mut c_void,
    ) -> i32;
}
#[link(name = "ole32")]
unsafe extern "system" {
    fn PropVariantClear(value: *mut Variant) -> i32;
}
#[repr(C)]
struct Key {
    format: Guid,
    id: u32,
}
#[repr(C)]
struct Variant {
    kind: u16,
    pad: [u16; 3],
    data: [usize; 2],
}
const FORMAT: Guid = Guid::new(
    0x9F4C2855,
    0x9F79,
    0x4B39,
    [0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3],
);
pub(super) const STORE: Guid = Guid::new(
    0x886D8EEB,
    0x8CF2,
    0x4446,
    [0x8D, 0x02, 0xCD, 0xBA, 0x1D, 0xBD, 0xCF, 0x99],
);
// Electron creates the main window before giving it a title or making it visible.
// Never treat a tray sink, tooltip, child, or owned dialog as that window.
fn is_app_window(window: Handle) -> bool {
    unsafe {
        if !GetWindow(window, GW_OWNER).is_null()
            || GetWindowLongW(window, GWL_STYLE) as u32 & WS_CHILD != 0
            || GetWindowLongW(window, GWL_EXSTYLE) as u32 & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)
                != 0
        {
            return false;
        }
        let mut class = [0u16; 64];
        let len = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) as usize;
        class[..len]
            .iter()
            .copied()
            .eq("Chrome_WidgetWin_1".encode_utf16())
    }
}

#[derive(Clone, Copy)]
enum WindowScope {
    Visibility,
    Visible,
    VisibleApp(u32),
    Appearance(u32),
}

fn try_enumerate(scope: WindowScope) -> Result<Vec<(usize, u32, String)>> {
    struct Enumeration {
        scope: WindowScope,
        windows: Vec<(usize, u32, String)>,
    }
    unsafe extern "system" fn visit(window: Handle, context: isize) -> i32 {
        unsafe {
            let result = &mut *(context as *mut Enumeration);
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            let early = matches!(result.scope, WindowScope::Appearance(_));
            if !early && IsWindowVisible(window) == 0 {
                return 1;
            }
            if let WindowScope::VisibleApp(target) | WindowScope::Appearance(target) = result.scope
                && (target != pid || !is_app_window(window))
            {
                return 1;
            }
            if matches!(result.scope, WindowScope::Visibility) {
                result.windows.push((window as usize, pid, String::new()));
                return 1;
            }
            let mut text = [0u16; 2048];
            let len = GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32);
            if len == 0 && matches!(result.scope, WindowScope::Visible) {
                return 1;
            }
            result.windows.push((
                window as usize,
                pid,
                String::from_utf16_lossy(&text[..len as usize]),
            ));
            1
        }
    }
    let mut result = Enumeration {
        scope,
        windows: Vec::new(),
    };
    require(
        unsafe { EnumWindows(visit, &mut result as *mut _ as isize) } != 0,
        "无法确认客户端窗口可见性，已取消进程清理。",
    )?;
    Ok(result.windows)
}
fn enumerate(scope: WindowScope) -> Vec<(usize, u32, String)> {
    try_enumerate(scope).unwrap_or_default()
}
fn windows() -> Vec<(usize, u32, String)> {
    enumerate(WindowScope::Visible)
}
pub(crate) fn has_visible_app(pid: u32) -> bool {
    !enumerate(WindowScope::VisibleApp(pid)).is_empty()
}
pub fn visible_pids() -> HashSet<u32> {
    enumerate(WindowScope::Visibility)
        .into_iter()
        .map(|(_, pid, _)| pid)
        .collect()
}
// Recheck all top-level windows, including untitled dialogs, before termination.
// Enumeration errors must never be treated as evidence that a window is hidden.
pub(crate) fn require_hidden(pid: u32) -> Result<()> {
    require(
        !try_enumerate(WindowScope::Visibility)?
            .iter()
            .any(|(_, p, _)| *p == pid),
        "客户端仍有可见窗口，请手动关闭。",
    )
}
pub fn title(pid: u32) -> Option<String> {
    windows()
        .into_iter()
        .find(|(_, p, _)| *p == pid)
        .map(|(_, _, text)| text)
}
pub fn control(pid: u32, close: bool) -> usize {
    if !close {
        return usize::from(matches!(
            restore(pid),
            Ok(Restore::Shown | Restore::Focused)
        ));
    }
    let mut count = 0;
    for (window, p, _) in enumerate(WindowScope::Visibility) {
        if p != pid {
            continue;
        }
        let hwnd = window as Handle;
        let mut owner = 0;
        if unsafe {
            GetWindowThreadProcessId(hwnd, &mut owner) != 0
                && owner == pid
                && PostMessageW(hwnd, 0x10, 0, 0) != 0
        } {
            count += 1;
        }
    }
    count
}

pub(crate) enum Restore {
    Missing,
    Shown,
    Focused,
}

pub(crate) fn restore(pid: u32) -> Result<Restore> {
    // A tray-hidden Electron window needs the application's own activation to resume rendering.
    let Some((window, _, _)) = enumerate(WindowScope::VisibleApp(pid)).into_iter().next() else {
        return Ok(Restore::Missing);
    };
    let hwnd = window as Handle;
    let visible_window = || unsafe {
        let mut owner = 0;
        GetWindowThreadProcessId(hwnd, &mut owner) != 0
            && owner == pid
            && IsWindowVisible(hwnd) != 0
    };
    unsafe {
        if !visible_window() {
            return Ok(Restore::Missing);
        }
        if IsIconic(hwnd) != 0 {
            require(
                ShowWindowAsync(hwnd, SW_RESTORE) != 0,
                "无法显示此实例窗口。",
            )?;
            let deadline = Instant::now() + Duration::from_secs(1);
            while visible_window() && IsIconic(hwnd) != 0 {
                if Instant::now() >= deadline {
                    return Err(Error::new("实例窗口未响应显示请求。"));
                }
                thread::sleep(Duration::from_millis(20));
            }
            if !visible_window() {
                return Ok(Restore::Missing);
            }
        }
        if GetForegroundWindow() == hwnd || SetForegroundWindow(hwnd) != 0 {
            return Ok(Restore::Focused);
        }
        FlashWindow(hwnd, 1);
    }
    Ok(Restore::Shown)
}
unsafe fn property_store(window: Handle) -> Result<Com> {
    unsafe {
        let mut p = std::ptr::null_mut();
        hr(SHGetPropertyStoreForWindow(window, &STORE, &mut p))?;
        Ok(Com(p as _))
    }
}
pub(super) unsafe fn get(store: &Com, id: u32) -> Result<String> {
    unsafe {
        let call: unsafe extern "system" fn(*mut *mut usize, *const Key, *mut Variant) -> i32 =
            store.method(5);
        let mut value = Variant {
            kind: 0,
            pad: [0; 3],
            data: [0; 2],
        };
        hr(call(store.0, &Key { format: FORMAT, id }, &mut value))?;
        let text = if value.kind == 31 {
            string(value.data[0] as _)
        } else {
            String::new()
        };
        PropVariantClear(&mut value);
        Ok(text)
    }
}
/// # Safety
/// `store` must be an IPropertyStore in the current COM apartment.
pub(super) unsafe fn set_app_id(store: &Com, id: u32, text: &str) -> Result<()> {
    unsafe { set_property(store, id, Some(text)) }
}
unsafe fn set_property(store: &Com, id: u32, text: Option<&str>) -> Result<()> {
    unsafe {
        let text = text.map(wide);
        let call: unsafe extern "system" fn(*mut *mut usize, *const Key, *const Variant) -> i32 =
            store.method(6);
        hr(call(
            store.0,
            &Key { format: FORMAT, id },
            &Variant {
                kind: if text.is_some() { 31 } else { 0 },
                pad: [0; 3],
                data: [text.as_ref().map_or(0, |value| value.as_ptr() as usize), 0],
            },
        ))
    }
}
/// # Safety
/// `store` must be an IPropertyStore in the current COM apartment.
pub(super) unsafe fn commit(store: &Com) -> Result<()> {
    unsafe {
        let f: unsafe extern "system" fn(*mut *mut usize) -> i32 = store.method(7);
        hr(f(store.0))
    }
}
pub fn app_id(pid: u32) -> Result<String> {
    let window = windows()
        .into_iter()
        .find(|(_, p, _)| *p == pid)
        .ok_or_else(|| crate::error::Error::new("没有可检查的窗口。"))?;
    let _com = Apartment::new()?;
    unsafe { get(&property_store(window.0 as _)?, 5) }
}
#[derive(Default)]
pub struct Appearance {
    icons: IconCache,
    names: HashMap<usize, String>,
}

#[derive(Default)]
struct IconCache(HashMap<(PathBuf, i32), usize>);

fn labeled_title(current: &str, name: &str, previous: Option<&str>, app: &str) -> String {
    let prefix = format!("[{name}] ");
    let previous_prefix = previous.map(|previous| format!("[{previous}] "));
    let mut title = current;
    while let Some(rest) = title.strip_prefix(&prefix).or_else(|| {
        previous_prefix
            .as_deref()
            .and_then(|previous| title.strip_prefix(previous))
    }) {
        title = rest;
    }
    if title.trim().eq_ignore_ascii_case(app) || title == name || previous == Some(title) {
        return name.to_owned();
    }
    format!("{prefix}{title}")
}

impl Drop for IconCache {
    fn drop(&mut self) {
        for icon in self.0.values() {
            unsafe {
                DestroyIcon(*icon as _);
            }
        }
    }
}
impl IconCache {
    fn load(&mut self, path: &Path, size: i32) -> Result<usize> {
        let key = (path.to_owned(), size);
        if let Some(icon) = self.0.get(&key) {
            return Ok(*icon);
        }
        let icon = unsafe {
            LoadImageW(
                std::ptr::null_mut(),
                wide(path).as_ptr(),
                1,
                size,
                size,
                0x10,
            )
        };
        require(!icon.is_null(), "无法加载实例图标。")?;
        self.0.insert(key, icon as usize);
        Ok(icon as usize)
    }
}

impl Appearance {
    pub fn apply(&mut self, pid: u32, profile: &Profile, icon: &Path, exe: &Path) -> Result<()> {
        let _com = Apartment::new()?;
        // Decode the usual pair during the initial scan, before Electron creates
        // a window. A different monitor's DPI is handled at the HWND itself.
        if self.icons.0.is_empty() {
            let dpi = unsafe { windows::Win32::UI::HiDpi::GetDpiForSystem() };
            self.icons.for_dpi(dpi, icon)?;
        }
        let profile_id = &profile.id;
        let name = &profile.name;
        let id = crate::identity::taskbar_id(profile);
        let resource = super::icon::shell_resource(icon, &id);
        let relaunch = format!("\"{}\" --profile {profile_id}", exe.display());
        for (window, _, current) in enumerate(WindowScope::Appearance(pid)) {
            let hwnd = window as Handle;
            if !icons::owns_window(pid, hwnd) {
                continue;
            }
            unsafe {
                let store = property_store(hwnd)?;
                let current_id = get(&store, 5)?;
                let current_name = get(&store, 4)?;
                self.icons.apply_owned(hwnd, icon, current_id != id)?;
                let changed = current_id != id
                    || get(&store, 3)? != resource
                    || current_name != *name
                    || get(&store, 2)? != relaunch;
                if changed {
                    set_app_id(&store, 2, &relaunch)?;
                    set_app_id(&store, 3, &resource)?;
                    set_app_id(&store, 4, name)?;
                    // Set the ID last. Explorer reads the icon resource on this change.
                    set_app_id(&store, 5, &id)?;
                    commit(&store)?;
                }
                if current.is_empty() || IsWindowVisible(hwnd) == 0 {
                    continue;
                }
                let previous = self.names.get(&window).map(String::as_str).or_else(|| {
                    (current_id == id && !current_name.is_empty()).then_some(current_name.as_str())
                });
                let app = match profile.app.as_str() {
                    crate::models::ANTIGRAVITY => "Antigravity",
                    crate::models::CLAUDE => "Claude",
                    _ => "ChatGPT",
                };
                let title = labeled_title(&current, name, previous, app);
                let mut result = 0;
                if title == current
                    || SendMessageTimeoutW(
                        hwnd,
                        0x0c,
                        0,
                        wide(title).as_ptr() as isize,
                        2,
                        500,
                        &mut result,
                    ) != 0
                {
                    self.names.insert(window, name.clone());
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_minimized_windows_and_applies_icons_only_to_independent_app_windows() {
        use std::{ptr::null_mut, sync::mpsc};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, MSG, PostQuitMessage,
            SW_MINIMIZE, SW_SHOW, WM_CLOSE, WM_DESTROY, WS_OVERLAPPEDWINDOW,
        };

        #[repr(C)]
        struct WindowClass {
            style: u32,
            procedure: unsafe extern "system" fn(Handle, u32, usize, isize) -> isize,
            class_extra: i32,
            window_extra: i32,
            instance: Handle,
            icon: Handle,
            cursor: Handle,
            background: Handle,
            menu: *const u16,
            name: *const u16,
        }
        #[link(name = "user32")]
        unsafe extern "system" {
            fn RegisterClassW(class: *const WindowClass) -> u16;
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetModuleHandleW(name: *const u16) -> Handle;
        }
        unsafe extern "system" fn procedure(window: Handle, msg: u32, w: usize, l: isize) -> isize {
            unsafe {
                if msg == WM_DESTROY {
                    PostQuitMessage(0);
                    0
                } else {
                    DefWindowProcW(window, msg, w, l)
                }
            }
        }

        let pid = std::process::id();
        let process = OwnedHandle(unsafe { OpenProcess(0x100000, 0, pid) });
        let events = AppearanceEvents::new(pid, process);
        let (send, receive) = mpsc::channel();
        let owner = thread::spawn(move || unsafe {
            let name = wide("Chrome_WidgetWin_1");
            let instance = GetModuleHandleW(std::ptr::null());
            let class = WindowClass {
                style: 0,
                procedure,
                class_extra: 0,
                window_extra: 0,
                instance,
                icon: null_mut(),
                cursor: null_mut(),
                background: null_mut(),
                menu: std::ptr::null(),
                name: name.as_ptr(),
            };
            assert_ne!(RegisterClassW(&class), 0);
            let make = |title, style| {
                let title = wide(title);
                let window = CreateWindowExW(
                    style,
                    name.as_ptr(),
                    title.as_ptr(),
                    WS_OVERLAPPEDWINDOW,
                    -10_000,
                    -10_000,
                    200,
                    100,
                    null_mut(),
                    null_mut(),
                    instance,
                    std::ptr::null(),
                );
                assert!(!window.is_null());
                window as usize
            };
            let main = make("", 0);
            let tool = make("Hidden tool fixture", WS_EX_TOOLWINDOW);
            send.send((main, tool)).unwrap();
            let mut message = MSG::default();
            while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
                DispatchMessageW(&message);
            }
        });

        struct CloseWindow(Handle);
        impl Drop for CloseWindow {
            fn drop(&mut self) {
                unsafe {
                    PostMessageW(self.0, WM_CLOSE, 0, 0);
                }
            }
        }
        let (main, tool) = receive.recv_timeout(Duration::from_secs(3)).unwrap();
        let main = main as Handle;
        let close = CloseWindow(main);
        let _appearance = icons::test_early_appearance(&events, main, tool as Handle);
        assert!(!visible_pids().contains(&pid));
        assert!(matches!(restore(pid).unwrap(), Restore::Missing));
        assert_eq!(unsafe { IsWindowVisible(main) }, 0);
        assert_eq!(unsafe { IsWindowVisible(tool as Handle) }, 0);
        use windows_sys::Win32::UI::WindowsAndMessaging::SetWindowTextW;
        assert_ne!(unsafe { SetWindowTextW(main, wide("").as_ptr()) }, 0);
        assert!(require_hidden(pid).is_ok());
        assert_ne!(unsafe { ShowWindowAsync(main, SW_SHOW) }, 0);
        let deadline = Instant::now() + Duration::from_secs(2);
        assert!(events.wait_until(deadline));
        assert!(visible_pids().contains(&pid), "untitled window is visible");
        assert!(has_visible_app(pid));
        assert!(require_hidden(pid).is_err());
        assert_ne!(
            unsafe { SetWindowTextW(main, wide("Focus fixture").as_ptr()) },
            0
        );
        assert!(Instant::now() < deadline, "missed window show event");
        assert_ne!(unsafe { ShowWindowAsync(main, SW_MINIMIZE) }, 0);
        let deadline = Instant::now() + Duration::from_secs(1);
        while unsafe { IsIconic(main) } == 0 {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(20));
        }
        assert!(matches!(
            restore(pid).unwrap(),
            Restore::Shown | Restore::Focused
        ));
        assert_eq!(unsafe { IsIconic(main) }, 0);
        icons::test_independent_window(main, tool as Handle);
        drop(close);
        owner.join().unwrap();
    }

    #[test]
    fn chatgpt_default_title_displays_the_instance_name() {
        for title in ["ChatGPT", "[ChatGPT C] ChatGPT", "ChatGPT C"] {
            assert_eq!(
                labeled_title(title, "ChatGPT C", None, "ChatGPT"),
                "ChatGPT C"
            );
        }
        assert_eq!(
            labeled_title(
                "[ChatGPT C] [ChatGPT C] ChatGPT",
                "工作账号",
                Some("ChatGPT C"),
                "ChatGPT",
            ),
            "工作账号",
        );
        assert_eq!(
            labeled_title("ChatGPT C", "工作账号", Some("ChatGPT C"), "ChatGPT"),
            "工作账号"
        );
    }

    #[test]
    fn named_windows_keep_their_subject_after_renaming() {
        assert_eq!(
            labeled_title(
                "[ChatGPT C] [草稿] 研究计划",
                "工作账号",
                Some("ChatGPT C"),
                "ChatGPT"
            ),
            "[工作账号] [草稿] 研究计划",
        );
    }
}
