use super::ffi::*;
use crate::{
    error::{Result, require},
    models::Profile,
};
use std::{
    collections::{HashMap, HashSet},
    ffi::c_void,
    path::{Path, PathBuf},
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
fn windows() -> Vec<(usize, u32, String)> {
    unsafe extern "system" fn visit(window: Handle, context: isize) -> i32 {
        unsafe {
            if IsWindowVisible(window) == 0 {
                return 1;
            }
            let mut text = [0u16; 2048];
            let len = GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32);
            if len == 0 {
                return 1;
            }
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            (*(context as *mut Vec<(usize, u32, String)>)).push((
                window as usize,
                pid,
                String::from_utf16_lossy(&text[..len as usize]),
            ));
            1
        }
    }
    let mut result = Vec::new();
    unsafe {
        EnumWindows(visit, &mut result as *mut _ as isize);
    }
    result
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
    let mut count = 0;
    for (window, p, _) in windows() {
        if p != pid {
            continue;
        }
        unsafe {
            let hwnd = window as Handle;
            if close {
                if PostMessageW(hwnd, 0x10, 0, 0) == 0 {
                    continue;
                }
            } else {
                ShowWindowAsync(hwnd, if IsIconic(hwnd) != 0 { 9 } else { 5 });
                SetForegroundWindow(hwnd);
            }
        }
        count += 1;
    }
    count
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
    use super::labeled_title;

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
