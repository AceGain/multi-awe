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
    GW_OWNER, GWL_EXSTYLE, SW_RESTORE, SW_SHOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};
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
const STORE: Guid = Guid::new(
    0x886D8EEB,
    0x8CF2,
    0x4446,
    [0x8D, 0x02, 0xCD, 0xBA, 0x1D, 0xBD, 0xCF, 0x99],
);
fn windows_for(pid: Option<u32>) -> Vec<(usize, u32, String)> {
    struct Enumeration {
        pid: Option<u32>,
        windows: Vec<(usize, u32, String)>,
    }
    unsafe extern "system" fn visit(window: Handle, context: isize) -> i32 {
        unsafe {
            let result = &mut *(context as *mut Enumeration);
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            if result.pid.is_some_and(|target| target != pid) {
                return 1;
            }
            if result.pid.is_some() {
                if !GetWindow(window, GW_OWNER).is_null() {
                    return 1;
                }
                let style = GetWindowLongW(window, GWL_EXSTYLE) as u32;
                if style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0 {
                    return 1;
                }
                // Exclude Electron utility windows and tray sinks even if they are visible
                // while the app's actual document window is hidden.
                let mut class = [0u16; 64];
                let len = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) as usize;
                if !class[..len]
                    .iter()
                    .copied()
                    .eq("Chrome_WidgetWin_1".encode_utf16())
                {
                    return 1;
                }
            } else if IsWindowVisible(window) == 0 {
                return 1;
            }
            let mut text = [0u16; 2048];
            let len = GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32);
            if len == 0 {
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
        pid,
        windows: Vec::new(),
    };
    unsafe {
        EnumWindows(visit, &mut result as *mut _ as isize);
    }
    result.windows
}
fn windows() -> Vec<(usize, u32, String)> {
    windows_for(None)
}
pub fn visible_pids() -> HashSet<u32> {
    windows().into_iter().map(|(_, pid, _)| pid).collect()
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
    for (window, p, _) in windows() {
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
    let Some((window, _, _)) = windows_for(Some(pid))
        .into_iter()
        .min_by_key(|(window, ..)| unsafe { IsWindowVisible(*window as Handle) == 0 })
    else {
        return Ok(Restore::Missing);
    };
    let hwnd = window as Handle;
    let same_window = || unsafe {
        let mut owner = 0;
        GetWindowThreadProcessId(hwnd, &mut owner) != 0 && owner == pid
    };
    unsafe {
        if !same_window() {
            return Ok(Restore::Missing);
        }
        let minimized = IsIconic(hwnd) != 0;
        if minimized || IsWindowVisible(hwnd) == 0 {
            require(
                ShowWindowAsync(hwnd, if minimized { SW_RESTORE } else { SW_SHOW }) != 0,
                "无法显示此实例窗口。",
            )?;
            let deadline = Instant::now() + Duration::from_secs(1);
            while same_window() && (IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0) {
                if Instant::now() >= deadline {
                    return Err(Error::new("实例窗口未响应显示请求。"));
                }
                thread::sleep(Duration::from_millis(20));
            }
            if !same_window() {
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
unsafe fn get(store: &Com, id: u32) -> Result<String> {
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
unsafe fn set_app_id(store: &Com, id: u32, text: &str) -> Result<()> {
    unsafe {
        let text = wide(text);
        let call: unsafe extern "system" fn(*mut *mut usize, *const Key, *const Variant) -> i32 =
            store.method(6);
        hr(call(
            store.0,
            &Key { format: FORMAT, id },
            &Variant {
                kind: 31,
                pad: [0; 3],
                data: [text.as_ptr() as usize, 0],
            },
        ))
    }
}
/// # Safety
/// `store` must be an IPropertyStore in the current COM apartment.
unsafe fn commit(store: &Com) -> Result<()> {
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
    icons: HashMap<(PathBuf, i32), usize>,
    names: HashMap<usize, String>,
}

fn labeled_title(current: &str, name: &str, previous: Option<&str>, chatgpt: bool) -> String {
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
    if chatgpt
        && (title.trim().eq_ignore_ascii_case("ChatGPT")
            || title == name
            || previous == Some(title))
    {
        return name.to_owned();
    }
    format!("{prefix}{title}")
}

impl Drop for Appearance {
    fn drop(&mut self) {
        for icon in self.icons.values() {
            unsafe {
                DestroyIcon(*icon as _);
            }
        }
    }
}
impl Appearance {
    fn icon(&mut self, path: &Path, size: i32) -> Result<usize> {
        let key = (path.to_owned(), size);
        if let Some(icon) = self.icons.get(&key) {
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
        self.icons.insert(key, icon as usize);
        Ok(icon as usize)
    }
    pub fn apply(&mut self, pid: u32, profile: &Profile, icon: &Path, exe: &Path) -> Result<()> {
        let _com = Apartment::new()?;
        let profile_id = &profile.id;
        let name = &profile.name;
        let id = format!("{}.{profile_id}", crate::identity::TASKBAR_ID_PREFIX);
        let resource = format!("{},0", icon.display());
        let relaunch = format!("\"{}\" --profile {profile_id}", exe.display());
        for (window, p, current) in windows() {
            if p != pid {
                continue;
            }
            unsafe {
                let hwnd = window as Handle;
                let store = property_store(hwnd)?;
                let current_id = get(&store, 5)?;
                let current_name = get(&store, 4)?;
                let previous = self.names.get(&window).map(String::as_str).or_else(|| {
                    (current_id == id && !current_name.is_empty()).then_some(current_name.as_str())
                });
                let title = labeled_title(&current, name, previous, profile.app == "chatgpt");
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
                let changed = current_id != id
                    || get(&store, 3)? != resource
                    || current_name != *name
                    || get(&store, 2)? != relaunch;
                if changed {
                    set_app_id(&store, 2, &relaunch)?;
                    set_app_id(&store, 3, &resource)?;
                    set_app_id(&store, 4, name)?;
                    set_app_id(&store, 5, &id)?;
                    commit(&store)?;
                }
                let dpi = GetDpiForWindow(hwnd).max(96);
                let small = self.icon(icon, GetSystemMetricsForDpi(49, dpi))?;
                let large = self.icon(icon, GetSystemMetricsForDpi(11, dpi))?;
                SendMessageTimeoutW(hwnd, 0x80, 0, small as isize, 2, 500, &mut result);
                SendMessageTimeoutW(hwnd, 0x80, 1, large as isize, 2, 500, &mut result);
                if changed {
                    let taskbar = Com::create(
                        &Guid::new(
                            0x56fdf344,
                            0xfd6d,
                            0x11d0,
                            [0x95, 0x8a, 0, 0x60, 0x97, 0xc9, 0xa0, 0x90],
                        ),
                        &Guid::new(
                            0x56fdf342,
                            0xfd6d,
                            0x11d0,
                            [0x95, 0x8a, 0, 0x60, 0x97, 0xc9, 0xa0, 0x90],
                        ),
                    )?;
                    let init: unsafe extern "system" fn(*mut *mut usize) -> i32 = taskbar.method(3);
                    hr(init(taskbar.0))?;
                    let remove: unsafe extern "system" fn(*mut *mut usize, Handle) -> i32 =
                        taskbar.method(5);
                    let add: unsafe extern "system" fn(*mut *mut usize, Handle) -> i32 =
                        taskbar.method(4);
                    hr(remove(taskbar.0, hwnd))?;
                    hr(add(taskbar.0, hwnd))?;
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
    fn restores_hidden_and_minimized_app_windows_without_showing_tools() {
        use std::{ptr::null_mut, sync::mpsc};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, MSG, PostQuitMessage,
            SW_MINIMIZE, WM_CLOSE, WM_DESTROY, WS_OVERLAPPEDWINDOW,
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
            let main = make("Focus fixture", 0);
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
        let pid = std::process::id();
        assert!(!visible_pids().contains(&pid));
        assert!(matches!(
            restore(pid).unwrap(),
            Restore::Shown | Restore::Focused
        ));
        assert_ne!(unsafe { IsWindowVisible(main) }, 0);
        assert_eq!(unsafe { IsWindowVisible(tool as Handle) }, 0);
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
        drop(close);
        owner.join().unwrap();
    }

    #[test]
    fn chatgpt_default_title_displays_the_instance_name() {
        for title in ["ChatGPT", "[ChatGPT C] ChatGPT", "ChatGPT C"] {
            assert_eq!(labeled_title(title, "ChatGPT C", None, true), "ChatGPT C");
        }
        assert_eq!(
            labeled_title(
                "[ChatGPT C] [ChatGPT C] ChatGPT",
                "工作账号",
                Some("ChatGPT C"),
                true
            ),
            "工作账号",
        );
        assert_eq!(
            labeled_title("ChatGPT C", "工作账号", Some("ChatGPT C"), true),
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
                true
            ),
            "[工作账号] [草稿] 研究计划",
        );
        assert_eq!(
            labeled_title("OpenCode", "OpenCode B", None, false),
            "[OpenCode B] OpenCode"
        );
    }
}
