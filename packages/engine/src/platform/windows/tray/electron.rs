//! Claude and Antigravity use Electron's HWND/uID notification icons. Their
//! main entries have no GUID. Electron assigns IDs starting at 3 and doesn't
//! reuse IDs when a Tray is destroyed within the lifetime of its host window.
use super::{TrayHost, native_windows, owner};
use crate::models::{ANTIGRAVITY, CLAUDE};
use std::{
    collections::HashMap,
    mem::size_of,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::POINT,
    System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    UI::Accessibility::{CUIAutomation, IUIAutomation, UIA_ButtonControlTypeId},
};
use windows_sys::Win32::{
    Foundation::{RECT, S_FALSE, S_OK},
    UI::{
        Shell::{
            NIF_STATE, NIM_MODIFY, NIS_HIDDEN, NOTIFYICONDATAW, NOTIFYICONIDENTIFIER,
            Shell_NotifyIconGetRect, Shell_NotifyIconW,
        },
        WindowsAndMessaging::{GetShellWindow, WindowFromPoint},
    },
};

const FIRST_ICON: u32 = 3;

fn rect(host: TrayHost, id: u32) -> Result<RECT, i32> {
    let key = NOTIFYICONIDENTIFIER {
        cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
        hWnd: host.hwnd(),
        uID: id,
        ..Default::default()
    };
    let mut area = RECT::default();
    let hr = unsafe { Shell_NotifyIconGetRect(&key, &mut area) };
    if hr == S_OK && area.right > area.left && area.bottom > area.top {
        Ok(area)
    } else {
        Err(hr)
    }
}

fn hide(host: TrayHost, id: u32, hidden: bool) -> bool {
    let data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: host.hwnd(),
        uID: id,
        uFlags: NIF_STATE,
        dwStateMask: NIS_HIDDEN,
        dwState: if hidden { NIS_HIDDEN } else { 0 },
        ..Default::default()
    };
    host.still_owned() && unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
}

// A plugin can register the first Claude icon when the app's own tray setting
// is off. Confirm the accessible name of the actual Explorer button, not just
// the numeric ID. The closed overflow panel returns its chevron for every icon.
fn is_claude_button(area: RECT, automation: &mut Option<IUIAutomation>) -> bool {
    let point = POINT {
        x: area.left.midpoint(area.right),
        y: area.top.midpoint(area.bottom),
    };
    unsafe {
        let shell = owner(GetShellWindow());
        if shell == 0
            || owner(WindowFromPoint(windows_sys::Win32::Foundation::POINT {
                x: point.x,
                y: point.y,
            })) != shell
        {
            return false;
        }
        if automation.is_none() {
            *automation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
        }
        let Some(automation) = automation.as_ref() else {
            return false;
        };
        let Ok(mut element) = automation.ElementFromPoint(point) else {
            return false;
        };
        // Windows 11 can return the image child of the notification button.
        for _ in 0..3 {
            if element.CurrentProcessId().ok() != Some(shell as i32) {
                break;
            }
            if element.CurrentControlType().ok() == Some(UIA_ButtonControlTypeId) {
                return element
                    .CurrentName()
                    .is_ok_and(|name| name.to_string().trim().eq_ignore_ascii_case(CLAUDE));
            }
            let Ok(parent) = automation
                .ControlViewWalker()
                .and_then(|walker| walker.GetParentElement(&element))
            else {
                break;
            };
            element = parent;
        }
    }
    false
}

#[derive(Default)]
struct Primary {
    // Only populated after a successful NIM_MODIFY. This host and icon were
    // verified before hiding, so we can restore even after the panel is closed.
    hidden: Option<u32>,
    scan_offset: u32,
    retry: Option<Instant>,
}

impl Primary {
    fn claude_ids(&mut self, now: Instant) -> impl Iterator<Item = u32> {
        let base = self.hidden.unwrap_or(FIRST_ICON);
        // Normally a recreated tray is the next ID. If extensions were also
        // created, check a bounded number of other IDs per poll and then rest.
        let near = base..base.saturating_add(3);
        let mut extra = 0..0;
        if self.retry.is_none_or(|retry| now >= retry) {
            let start = near.end.saturating_add(self.scan_offset);
            extra = start..start.saturating_add(4);
            self.scan_offset += 4;
            if self.scan_offset >= 128 {
                self.scan_offset = 0;
                self.retry = Some(now + Duration::from_secs(60));
            }
        }
        near.chain(extra)
    }

    fn update(&mut self, host: TrayHost, app: &str, automation: &mut Option<IUIAutomation>) {
        // Explorer reports S_FALSE for a registered, explicitly hidden icon. As
        // long as our previous change is intact, no further discovery is needed.
        if self
            .hidden
            .is_some_and(|id| matches!(rect(host, id), Err(S_FALSE)))
        {
            return;
        }
        // Antigravity creates one main tray at startup. Claude supports additional
        // extension entries and can destroy/recreate its main tray on demand.
        let id = if app == ANTIGRAVITY {
            rect(host, FIRST_ICON).ok().map(|_| FIRST_ICON)
        } else {
            self.claude_ids(Instant::now())
                .find(|id| rect(host, *id).is_ok_and(|area| is_claude_button(area, automation)))
        };
        if let Some(id) = id
            && hide(host, id, true)
        {
            if self.hidden != Some(id) {
                self.scan_offset = 0;
                self.retry = None;
            }
            self.hidden = Some(id);
        }
    }

    fn restore(&self, host: TrayHost) {
        if let Some(id) = self.hidden {
            hide(host, id, false);
        }
    }
}

#[derive(Default)]
pub(super) struct ElectronTrays(HashMap<TrayHost, Primary>);

impl ElectronTrays {
    pub(super) fn update(&mut self, replacements: &HashMap<u32, String>) {
        let mut remaining = std::mem::take(&mut self.0);
        let _apartment = super::ffi::Apartment::multithreaded().ok();
        let mut automation = None;
        for app in [CLAUDE, ANTIGRAVITY] {
            if !replacements.values().any(|replacement| replacement == app) {
                continue;
            }
            for host in native_windows(app) {
                if !replacements
                    .get(&host.pid)
                    .is_some_and(|brand| brand == app)
                {
                    continue;
                }
                let mut state = remaining.remove(&host).unwrap_or_default();
                state.update(host, app, &mut automation);
                self.0.insert(host, state);
            }
        }
        for (host, state) in remaining {
            state.restore(host);
        }
    }

    pub(super) fn restore(&mut self) {
        for (host, state) in self.0.drain() {
            state.restore(host);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_recreation_probes_adjacent_ids_and_backs_off_the_wider_search() {
        let now = Instant::now();
        let mut primary = Primary {
            hidden: Some(7),
            ..Default::default()
        };
        for batch in 0..32 {
            let ids: Vec<_> = primary.claude_ids(now).collect();
            assert_eq!(&ids[..3], &[7, 8, 9]);
            assert_eq!(ids[3], 10 + batch * 4);
            assert_eq!(ids.len(), 7);
        }
        assert_eq!(primary.claude_ids(now).collect::<Vec<_>>(), [7, 8, 9]);
        assert_eq!(primary.claude_ids(now + Duration::from_secs(60)).count(), 7);
    }
}
