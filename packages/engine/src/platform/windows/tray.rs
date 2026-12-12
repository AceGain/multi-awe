mod electron;

use super::{ffi, installation, paths, process};
use crate::models::CHATGPT;
use std::{
    collections::{HashMap, HashSet},
    mem::size_of,
    ptr::null_mut,
    time::{Duration, Instant},
};
use windows_sys::{
    Win32::{
        Foundation::{HWND, RECT, S_OK},
        System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
        UI::{
            Shell::{
                NIF_GUID, NIF_STATE, NIM_MODIFY, NIS_HIDDEN, NOTIFYICONDATAW, NOTIFYICONIDENTIFIER,
                Shell_NotifyIconGetRect, Shell_NotifyIconW,
            },
            WindowsAndMessaging::{
                FindWindowExW, GetWindowThreadProcessId, PostMessageW, RegisterWindowMessageW,
            },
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
const QUICK_SOURCE_RETRIES: u8 = 3;
const SOURCE_RETRY_INTERVAL: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct TrayHost {
    window: usize,
    pid: u32,
    created: u64,
}

impl TrayHost {
    fn hwnd(self) -> HWND {
        self.window as HWND
    }

    fn still_owned(self) -> bool {
        if owner(self.hwnd()) != self.pid {
            return false;
        }
        let process = ffi::OwnedHandle(unsafe {
            ffi::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, self.pid)
        });
        !process.0.is_null()
            && unsafe { process::ticks(process.0) }
                .is_some_and(|(created, _)| created == self.created)
            && owner(self.hwnd()) == self.pid
    }

    fn rebuild_icon(self) {
        // Electron handles this message by re-adding its own image and click callback.
        let message = unsafe { RegisterWindowMessageW(ffi::wide("TaskbarCreated").as_ptr()) };
        if message != 0 && self.still_owned() {
            unsafe { PostMessageW(self.hwnd(), message, 0, 0) };
        }
    }
}

fn icon_visible() -> bool {
    let id = NOTIFYICONIDENTIFIER {
        cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
        guidItem: CHATGPT_ICON,
        ..Default::default()
    };
    unsafe { Shell_NotifyIconGetRect(&id, &mut RECT::default()) == S_OK }
}

fn set_hidden(host: TrayHost, hidden: bool) -> bool {
    let data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: host.hwnd(),
        uFlags: NIF_GUID | NIF_STATE,
        dwState: if hidden { NIS_HIDDEN } else { 0 },
        dwStateMask: NIS_HIDDEN,
        guidItem: CHATGPT_ICON,
        ..Default::default()
    };
    host.still_owned() && unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
}

fn owner(window: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn native_windows(installed: Option<&crate::models::Installation>) -> Vec<TrayHost> {
    let Some(installation) = installed else {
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
            let Some((created, _)) = (unsafe { process::ticks(process.0) }) else {
                continue;
            };
            windows.push(TrayHost {
                window: window as usize,
                pid,
                created,
            });
        }
    }
    windows
}

/// The companion supplies only PIDs with a successfully published replacement.
#[derive(Default)]
pub struct NativeTrays {
    chatgpt: ChatGptTray,
    electron: electron::ElectronTrays,
}

impl NativeTrays {
    pub fn update(
        &mut self,
        replacements: &HashMap<u32, String>,
        native_sources: &HashSet<u32>,
        installations: &HashMap<&str, crate::models::Installation>,
    ) {
        let chatgpt = replacements
            .iter()
            .filter_map(|(pid, app)| (app == CHATGPT).then_some(*pid))
            .collect();
        self.chatgpt.update(&chatgpt, native_sources);
        self.electron.update(replacements, installations);
    }

    pub fn restore(&mut self) {
        self.chatgpt.restore();
        self.electron.restore();
    }
}

#[derive(Default)]
struct ChatGptTray {
    hidden_hosts: Vec<TrayHost>,
    source_host: Option<TrayHost>,
    other_hosts: HashSet<TrayHost>,
    source_attempts: u8,
    source_retry_after: Option<Instant>,
}

impl ChatGptTray {
    pub fn update(&mut self, replacements: &HashSet<u32>, source_pids: &HashSet<u32>) {
        if replacements.is_empty() && self.hidden_hosts.is_empty() && self.other_hosts.is_empty() {
            self.source_host = None;
            return;
        }
        let hosts = native_windows(installation::detect().as_ref());
        if !source_pids.is_empty() {
            // The GUID identifies one Explorer entry. A managed HWND still modifies that
            // entry while the source is starting or owns it.
            let had_hidden_hosts = !self.hidden_hosts.is_empty();
            self.restore_hidden(&hosts);
            let source = hosts
                .iter()
                .copied()
                .find(|host| Some(*host) == self.source_host && source_pids.contains(&host.pid))
                .or_else(|| {
                    hosts
                        .iter()
                        .copied()
                        .find(|host| source_pids.contains(&host.pid))
                });
            if let Some(host) = source {
                let other_hosts = hosts
                    .into_iter()
                    .filter(|host| !source_pids.contains(&host.pid))
                    .collect();
                if self.should_rebuild_source(
                    host,
                    other_hosts,
                    !replacements.is_empty() || had_hidden_hosts,
                    icon_visible(),
                    Instant::now(),
                ) {
                    host.rebuild_icon();
                }
            } else {
                self.source_host = None;
                self.other_hosts.clear();
            }
            return;
        }

        self.source_host = None;
        self.other_hosts.clear();
        let Some(host) = hosts.first().copied() else {
            self.hidden_hosts.clear();
            return;
        };
        if hosts.iter().any(|host| !replacements.contains(&host.pid)) {
            self.restore_hidden(&hosts);
            return;
        }
        if icon_visible() {
            if set_hidden(host, true) {
                self.hidden_hosts = hosts;
            }
        } else if hosts.iter().any(|host| self.hidden_hosts.contains(host)) {
            self.hidden_hosts = hosts;
        }
    }

    fn should_rebuild_source(
        &mut self,
        host: TrayHost,
        other_hosts: HashSet<TrayHost>,
        mixed: bool,
        visible: bool,
        now: Instant,
    ) -> bool {
        let new_source = self.source_host.replace(host) != Some(host);
        let other_hosts_changed = self.other_hosts != other_hosts;
        self.other_hosts = other_hosts;
        if new_source || other_hosts_changed || visible {
            self.source_attempts = 0;
            self.source_retry_after = None;
        }

        // A visible GUID alone cannot identify which running instance owns its callback.
        let reclaim = other_hosts_changed || (new_source && mixed);
        if reclaim || (!visible && self.source_retry_after.is_none_or(|retry| now >= retry)) {
            self.source_attempts = (self.source_attempts + 1).min(QUICK_SOURCE_RETRIES);
            if self.source_attempts == QUICK_SOURCE_RETRIES {
                self.source_retry_after = Some(now + SOURCE_RETRY_INTERVAL);
            }
            return true;
        }
        false
    }

    fn restore_hidden(&mut self, hosts: &[TrayHost]) {
        self.hidden_hosts.retain(|host| hosts.contains(host));
        // A new, unrepresented source can join while an earlier host still
        // owns the shared registration. Restore through a previously verified
        // host, then let the source reclaim its own click callback.
        if let Some(host) = self.hidden_hosts.first().copied()
            && set_hidden(host, false)
        {
            self.hidden_hosts.clear();
        }
    }

    pub fn restore(&mut self) {
        if !self.hidden_hosts.is_empty() {
            self.restore_hidden(&native_windows(installation::detect().as_ref()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reclaims_the_shared_icon_when_the_source_joins_managed_instances() {
        let mut tray = ChatGptTray::default();
        let source = TrayHost {
            window: 14,
            pid: 99,
            created: 1,
        };

        let isolated = TrayHost {
            window: 15,
            pid: 42,
            created: 2,
        };
        let now = Instant::now();
        let other_hosts = HashSet::from([isolated]);

        assert!(tray.should_rebuild_source(source, other_hosts.clone(), true, true, now));
        assert!(!tray.should_rebuild_source(source, other_hosts.clone(), true, true, now));

        // A managed instance can remove the shared registration when it exits.
        assert!(tray.should_rebuild_source(source, HashSet::new(), false, false, now));
        assert!(!tray.should_rebuild_source(source, HashSet::new(), false, true, now));

        // A managed instance can also claim the GUID between polls.
        assert!(tray.should_rebuild_source(source, other_hosts, true, true, now));
    }

    #[test]
    fn leaves_a_visible_source_only_icon_and_backs_off_recovery_attempts() {
        let mut tray = ChatGptTray::default();
        let source = TrayHost {
            window: 14,
            pid: 99,
            created: 1,
        };

        let now = Instant::now();
        assert!(!tray.should_rebuild_source(source, HashSet::new(), false, true, now));
        for _ in 0..QUICK_SOURCE_RETRIES {
            assert!(tray.should_rebuild_source(source, HashSet::new(), false, false, now));
        }
        assert!(!tray.should_rebuild_source(source, HashSet::new(), false, false, now));
        let later = now + SOURCE_RETRY_INTERVAL;
        assert!(tray.should_rebuild_source(source, HashSet::new(), false, false, later));
        assert!(!tray.should_rebuild_source(source, HashSet::new(), false, false, later));
        assert!(!tray.should_rebuild_source(source, HashSet::new(), false, true, later));
        assert!(tray.should_rebuild_source(source, HashSet::new(), false, false, later));
    }
}
