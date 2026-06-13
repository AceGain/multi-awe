use super::{ffi, installation, paths, process};
use std::{collections::HashSet, mem::size_of, ptr::null_mut};
use windows_sys::{
    Win32::{
        Foundation::{HWND, RECT, S_FALSE, S_OK},
        System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
        UI::{
            Shell::{
                NIF_GUID, NIF_STATE, NIM_MODIFY, NIS_HIDDEN, NOTIFYICONDATAW, NOTIFYICONIDENTIFIER,
                Shell_NotifyIconGetRect, Shell_NotifyIconW,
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

fn icon_location() -> i32 {
    let id = NOTIFYICONIDENTIFIER {
        cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
        guidItem: CHATGPT_ICON,
        ..Default::default()
    };
    unsafe { Shell_NotifyIconGetRect(&id, &mut RECT::default()) }
}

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

fn should_hide_native(replacements: &HashSet<u32>, source_running: bool) -> bool {
    !source_running && !replacements.is_empty()
}

#[derive(Default)]
pub struct ChatGptTray {
    hidden: Option<(usize, u32)>,
}

impl ChatGptTray {
    /// Hide the shared icon once a clickable replacement exists for its owning instance.
    pub fn update(&mut self, replacements: &HashSet<u32>, source_running: bool) {
        if source_running {
            self.restore();
        }
        if self
            .hidden
            .is_some_and(|(_, pid)| !replacements.contains(&pid))
        {
            self.restore();
        }
        if !should_hide_native(replacements, source_running) || icon_location() != S_OK {
            return;
        }
        let Some(installation) = installation::detect() else {
            return;
        };
        for class in TRAY_CLASSES {
            let class = ffi::wide(class);
            let mut window = null_mut();
            loop {
                window =
                    unsafe { FindWindowExW(null_mut(), window, class.as_ptr(), std::ptr::null()) };
                if window.is_null() {
                    break;
                }
                let pid = owner(window);
                if !replacements.contains(&pid) {
                    continue;
                }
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
                // Explorer can report success for a window that attempted to register the
                // same GUID. Check that the icon actually disappeared before storing it.
                if set_hidden(window, true) && icon_location() == S_FALSE {
                    self.hidden = Some((window as usize, pid));
                    return;
                }
            }
        }
    }

    pub fn restore(&mut self) {
        if let Some((window, pid)) = self.hidden.take()
            && owner(window as HWND) == pid
        {
            set_hidden(window as HWND, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_instance_keeps_the_native_icon_visible() {
        let replacements = HashSet::from([42]);
        assert!(!should_hide_native(&replacements, true));
        assert!(should_hide_native(&replacements, false));
        assert!(!should_hide_native(&HashSet::new(), false));
    }
}
