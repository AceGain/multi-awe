use super::{OwnedHandle, is_app_window};
use std::{cell::Cell, ptr::null_mut, time::Instant};
use windows::Win32::{
    Foundation::HWND,
    UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
};
use windows_sys::Win32::{
    Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::WaitForSingleObject,
    UI::WindowsAndMessaging::{
        DispatchMessageW, EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, MSG, MWMO_INPUTAVAILABLE,
        MsgWaitForMultipleObjectsEx, OBJID_WINDOW, PM_REMOVE, PeekMessageW, QS_ALLINPUT,
        WINEVENT_OUTOFCONTEXT,
    },
};

// Each appearance helper watches one process. Out-of-context events arrive on
// the registering thread, sometimes reentrantly while sending window messages.
thread_local! {
    static CHANGED: Cell<bool> = const { Cell::new(false) };
}

unsafe extern "system" fn on_window(
    _: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if matches!(event, EVENT_OBJECT_CREATE | EVENT_OBJECT_SHOW)
        && object == OBJID_WINDOW
        && child == 0
        && !hwnd.0.is_null()
        && is_app_window(hwnd.0)
    {
        CHANGED.set(true);
    }
}

pub(crate) struct AppearanceEvents {
    hook: HWINEVENTHOOK,
    process: OwnedHandle,
}

impl AppearanceEvents {
    pub(crate) fn new(pid: u32, process: OwnedHandle) -> Self {
        // Register before the initial scan so a newly created HWND cannot be missed.
        let hook = unsafe {
            SetWinEventHook(
                EVENT_OBJECT_CREATE,
                EVENT_OBJECT_SHOW,
                None,
                Some(on_window),
                pid,
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        };
        Self { hook, process }
    }

    /// Wake on a matching window or periodic refresh, and release the profile
    /// mutex immediately when the verified process exits, including on restart.
    pub(crate) fn wait_until(&self, refresh: Instant) -> bool {
        unsafe {
            while WaitForSingleObject(self.process.0, 0) == WAIT_TIMEOUT {
                let now = Instant::now();
                if CHANGED.replace(false) || now >= refresh {
                    return true;
                }
                let timeout = (refresh - now).as_millis() as u32 + 1;
                if self.hook.is_invalid() {
                    return WaitForSingleObject(self.process.0, timeout) == WAIT_TIMEOUT;
                }
                match MsgWaitForMultipleObjectsEx(
                    1,
                    &self.process.0,
                    timeout,
                    QS_ALLINPUT,
                    MWMO_INPUTAVAILABLE,
                ) {
                    WAIT_OBJECT_0 => return false,
                    WAIT_TIMEOUT => return true,
                    value if value == WAIT_OBJECT_0 + 1 => {
                        let mut msg = MSG::default();
                        while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                            DispatchMessageW(&msg);
                        }
                    }
                    _ => return WaitForSingleObject(self.process.0, timeout) == WAIT_TIMEOUT,
                }
            }
        }
        false
    }
}

impl Drop for AppearanceEvents {
    fn drop(&mut self) {
        if !self.hook.is_invalid() {
            unsafe {
                let _ = UnhookWinEvent(self.hook);
            }
        }
    }
}
