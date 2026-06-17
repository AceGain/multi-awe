use super::{ffi, installation, paths, process};
use std::{collections::HashSet, mem::size_of, ptr::null_mut};
use windows_sys::{
    Win32::{
        Foundation::HWND,
        System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
        UI::{
            Shell::{
                NIF_GUID, NIF_STATE, NIM_MODIFY, NIS_HIDDEN, NOTIFYICONDATAW, Shell_NotifyIconW,
            },
            WindowsAndMessaging::{FindWindowExW, GetWindowThreadProcessId},
        },
    },
    core::GUID,
};

// The production ChatGPT package registers this GUID in every instance.
const CHATGPT_ICON: GUID = GUID::from_u128(0xe5768d8b_6936_4f45_b1ad_4c5fb414cb35);
const TRAY_CLASSES: [&str; 2] = [
    "OwlElectron_NotifyIconHostWindow",
    "Electron_NotifyIconHostWindow",
];

fn set_hidden(window: HWND, hidden: bool) -> bool {
    let data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uFlags: NIF_GUID | NIF_STATE,
        dwState: if hidden { NIS_HIDDEN } else { 0 },
        dwStateMask: NIS_HIDDEN,
        guidItem: CHATGPT_ICON,
        ..Default::default()
    };
    unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
}

fn owner(window: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn native_windows() -> Vec<(HWND, u32)> {
    let Some(installation) = installation::detect() else {
        return Vec::new();
    };
    let mut windows = Vec::new();
    for class in TRAY_CLASSES {
        let class = ffi::wide(class);
        let mut window = null_mut();
        loop {
            window = unsafe { FindWindowExW(null_mut(), window, class.as_ptr(), std::ptr::null()) };
            if window.is_null() {
                break;
            }
            let pid = owner(window);
            let process = ffi::OwnedHandle(unsafe {
                ffi::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
            });
            if process.0.is_null()
                || !unsafe { process::image_path(process.0) }
                    .is_some_and(|path| paths::same(&path, &installation.path))
                || owner(window) != pid
            {
                continue;
            }
            windows.push((window, pid));
        }
    }
    windows
}

fn should_hide_native(pid: u32, replacements: &HashSet<u32>, source_pids: &HashSet<u32>) -> bool {
    replacements.contains(&pid) && !source_pids.contains(&pid)
}

#[derive(Default)]
pub struct ChatGptTray;

impl ChatGptTray {
    /// Keep source icons visible and replace every isolated instance icon.
    pub fn update(&mut self, replacements: &HashSet<u32>, source_pids: &HashSet<u32>) {
        for (window, pid) in native_windows() {
            set_hidden(window, should_hide_native(pid, replacements, source_pids));
        }
    }

    pub fn restore(&mut self) {
        for (window, _) in native_windows() {
            set_hidden(window, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_instance_keeps_the_native_icon_visible() {
        let replacements = HashSet::from([42]);
        let source = HashSet::from([99]);
        assert!(should_hide_native(42, &replacements, &HashSet::new()));
        assert!(!should_hide_native(99, &replacements, &source));
        assert!(!should_hide_native(7, &replacements, &source));
        assert!(!should_hide_native(42, &HashSet::new(), &source));
    }
}
