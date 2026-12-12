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
    Foundation::{HWND, RECT as ButtonRect},
    System::{
        Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        Variant::VARIANT,
    },
    UI::{
        Accessibility::{
            CUIAutomation, IUIAutomation, TreeScope_Descendants, UIA_ButtonControlTypeId,
            UIA_NamePropertyId,
        },
        HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext},
    },
};
use windows_sys::Win32::{
    Foundation::{RECT, S_FALSE, S_OK},
    UI::{
        Shell::{
            NIF_STATE, NIM_MODIFY, NIS_HIDDEN, NOTIFYICONDATAW, NOTIFYICONIDENTIFIER,
            Shell_NotifyIconGetRect, Shell_NotifyIconW,
        },
        WindowsAndMessaging::{
            GA_ROOT, GetAncestor, GetClassNameW, GetShellWindow, WindowFromPhysicalPoint,
        },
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

#[derive(Default)]
struct ExplorerButtons {
    automation: Option<IUIAutomation>,
    claude: HashMap<usize, Vec<ButtonRect>>,
}

impl ExplorerButtons {
    // A plugin may create the first Claude tray. Match the name and physical
    // location of its Explorer button. A folded overflow chevron has neither.
    fn is_claude(&mut self, area: RECT) -> bool {
        let point = windows_sys::Win32::Foundation::POINT {
            x: area.left.midpoint(area.right),
            y: area.top.midpoint(area.bottom),
        };
        unsafe {
            let shell = owner(GetShellWindow());
            let root = GetAncestor(WindowFromPhysicalPoint(point), GA_ROOT);
            if shell == 0 || owner(root) != shell {
                return false;
            }
            let mut class = [0u16; 80];
            let count = GetClassNameW(root, class.as_mut_ptr(), class.len() as i32);
            if !matches!(
                String::from_utf16_lossy(&class[..count as usize]).as_str(),
                "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "NotifyIconOverflowWindow"
                    | "TopLevelWindowForOverflowXamlIsland"
            ) {
                return false;
            }
            let buttons = self.claude.entry(root as usize).or_insert_with(|| {
                if self.automation.is_none() {
                    self.automation =
                        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
                }
                self.automation
                    .as_ref()
                    .and_then(|uia| Self::find_claude(uia, HWND(root), shell).ok())
                    .unwrap_or_default()
            });
            buttons.iter().any(|button| same_button(area, *button))
        }
    }

    // ElementFromPoint can return only the outer XAML pane on Windows 11.
    // Query the identified taskbar or overflow window once per poll instead.
    fn find_claude(
        uia: &IUIAutomation,
        root: HWND,
        shell: u32,
    ) -> windows::core::Result<Vec<ButtonRect>> {
        unsafe {
            let condition =
                uia.CreatePropertyCondition(UIA_NamePropertyId, &VARIANT::from("Claude"))?;
            let matches = uia
                .ElementFromHandle(root)?
                .FindAll(TreeScope_Descendants, &condition)?;
            let mut bounds = Vec::new();
            for i in 0..matches.Length()? {
                let button = matches.GetElement(i)?;
                // XAML's virtual notification buttons have ProcessId=0 even
                // though their parent HWND belongs to Explorer.
                let owned = match button.CurrentProcessId() {
                    Ok(0) => {
                        button
                            .CurrentClassName()
                            .is_ok_and(|name| name == "SystemTray.NormalButton")
                            && button
                                .CurrentAutomationId()
                                .is_ok_and(|id| id == "NotifyItemIcon")
                    }
                    Ok(pid) => pid == shell as i32,
                    Err(_) => false,
                };
                if owned
                    && button.CurrentControlType().ok() == Some(UIA_ButtonControlTypeId)
                    && let Ok(rect) = button.CurrentBoundingRectangle()
                {
                    bounds.push(rect);
                }
            }
            Ok(bounds)
        }
    }
}

fn same_button(area: RECT, button: ButtonRect) -> bool {
    let x = area.left.midpoint(area.right);
    let y = area.top.midpoint(area.bottom);
    let bx = button.left.midpoint(button.right);
    let by = button.top.midpoint(button.bottom);
    (button.left..button.right).contains(&x)
        && (button.top..button.bottom).contains(&y)
        && (area.left..area.right).contains(&bx)
        && (area.top..area.bottom).contains(&by)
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

    fn update(&mut self, host: TrayHost, app: &str, buttons: &mut ExplorerButtons) {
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
                .find(|id| rect(host, *id).is_ok_and(|area| buttons.is_claude(area)))
        };
        if let Some(id) = id
            && hide(host, id, true)
        {
            // Explorer can reposition every remaining button after this change.
            buttons.claude.clear();
            if self.hidden != Some(id) {
                self.scan_offset = 0;
                self.retry = None;
            }
            self.hidden = Some(id);
        }
    }

    fn restore(&self, host: TrayHost) -> bool {
        self.hidden.is_none_or(|id| {
            !host.still_owned() || hide(host, id, false) || !matches!(rect(host, id), Err(S_FALSE))
        })
    }
}

#[derive(Default)]
pub(super) struct ElectronTrays(HashMap<TrayHost, Primary>);

impl ElectronTrays {
    pub(super) fn update(
        &mut self,
        replacements: &HashMap<u32, String>,
        installations: &HashMap<&str, crate::models::Installation>,
    ) {
        let mut remaining = std::mem::take(&mut self.0);
        let _apartment = super::ffi::Apartment::multithreaded().ok();
        let dpi =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let mut buttons = ExplorerButtons::default();
        for app in [CLAUDE, ANTIGRAVITY] {
            if !replacements.values().any(|replacement| replacement == app) {
                continue;
            }
            for host in native_windows(installations.get(app)) {
                if !replacements
                    .get(&host.pid)
                    .is_some_and(|brand| brand == app)
                {
                    continue;
                }
                let mut state = remaining.remove(&host).unwrap_or_default();
                state.update(host, app, &mut buttons);
                self.0.insert(host, state);
            }
        }
        for (host, state) in remaining {
            if !state.restore(host) {
                self.0.insert(host, state);
            }
        }
        if !dpi.0.is_null() {
            unsafe { SetThreadDpiAwarenessContext(dpi) };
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
    #[test]
    fn claude_button_matches_the_shell_slot_without_matching_its_neighbor_or_chevron() {
        let area = RECT {
            left: 1818,
            top: 1047,
            right: 1868,
            bottom: 1097,
        };
        let primary = ButtonRect {
            left: 1819,
            top: 1048,
            right: 1869,
            bottom: 1098,
        };
        let extension = ButtonRect {
            left: 1769,
            right: 1819,
            ..primary
        };
        let chevron = RECT {
            left: 1800,
            top: 1170,
            right: 1840,
            bottom: 1230,
        };
        assert!(same_button(area, primary));
        assert!(!same_button(area, extension));
        assert!(!same_button(chevron, primary));
    }
}
