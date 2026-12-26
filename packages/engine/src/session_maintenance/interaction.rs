use std::{collections::HashMap, sync::Mutex};
use windows_sys::Win32::{
    Foundation::{HWND, POINT},
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
            VK_XBUTTON1, VK_XBUTTON2,
        },
        WindowsAndMessaging::{
            GA_ROOT, GetAncestor, GetCursorPos, GetForegroundWindow, GetWindowThreadProcessId,
            WindowFromPoint,
        },
    },
};

use crate::error::{Error, Result};
use std::sync::Arc;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Action {
    Waiting,
    TakeOver,
    Stop,
    Closing,
}

struct Attempt {
    started: String,
    action: Action,
}

#[derive(Default, Clone)]
pub(crate) struct Controls {
    actions: Arc<Mutex<HashMap<String, Attempt>>>,
}

// Keep the registration across the handoff to the manual worker, including
// thread creation failure. Drop it before releasing the file lease.
pub(super) struct Visit {
    controls: Controls,
    id: String,
}
impl Controls {
    pub(super) fn register(&self, id: &str, started: String) -> Visit {
        self.actions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                id.into(),
                Attempt {
                    started,
                    action: Action::Waiting,
                },
            );
        Visit {
            controls: self.clone(),
            id: id.into(),
        }
    }

    pub(crate) fn claim(&self, id: &str, attempt: Option<&str>) -> Result<()> {
        let mut actions = self.actions.lock().unwrap_or_else(|e| e.into_inner());
        let Some(current) = actions.get_mut(id) else {
            return if attempt.is_none() {
                Ok(())
            } else {
                Err(Error::new("该轮维护已结束，请刷新。"))
            };
        };
        if attempt.is_some_and(|time| time != current.started) {
            return Err(Error::new("维护轮次已变化，请刷新后再接管。"));
        }
        if matches!(current.action, Action::Closing | Action::Stop) {
            return Err(Error::new("实例已进入关闭阶段，无法接管。"));
        }
        current.action = Action::TakeOver;
        Ok(())
    }

    pub(super) fn action(&self, id: &str) -> Option<Action> {
        self.actions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .map(|a| a.action)
    }

    // Explicit takeover bypasses the gate, so commit it and shutdown under this mutex.
    pub(super) fn begin_close(&self, id: &str) -> bool {
        let mut actions = self.actions.lock().unwrap_or_else(|e| e.into_inner());
        let Some(current) = actions.get_mut(id) else {
            return false;
        };
        if current.action != Action::Waiting {
            return false;
        }
        current.action = Action::Closing;
        true
    }

    pub(crate) fn stopped(&self, id: &str) {
        if let Some(current) = self
            .actions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(id)
        {
            current.action = Action::Stop;
        }
    }
}
impl Drop for Visit {
    fn drop(&mut self) {
        self.controls
            .actions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
    }
}

// Only compare activity timestamps, window ownership and mouse movement.
// No keyboard hooks, key codes, window text or persisted input history.
#[derive(Clone, Copy, Default)]
pub(super) struct Sample {
    input: u32,
    foreground: u32,
    pointer: u32,
    position: Option<(i32, i32)>,
    pressed: bool,
}

fn owner(window: HWND) -> u32 {
    let mut pid = 0;
    if !window.is_null() {
        unsafe {
            GetWindowThreadProcessId(window, &mut pid);
        }
    }
    pid
}

impl Sample {
    #[cfg(test)]
    pub(super) fn fixture(foreground: u32, input: u32) -> Self {
        Self {
            foreground,
            pointer: foreground,
            input,
            position: Some((10, 20)),
            pressed: false,
        }
    }
    pub(super) fn read() -> Option<Self> {
        let mut last = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        let mut point = POINT::default();
        unsafe {
            if GetLastInputInfo(&mut last) == 0 {
                return None;
            }
            let foreground = owner(GetForegroundWindow());
            let position = (GetCursorPos(&mut point) != 0).then_some((point.x, point.y));
            let pointer = if position.is_some() {
                owner(GetAncestor(WindowFromPoint(point), GA_ROOT))
            } else {
                0
            };
            let pressed = [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2]
                .iter()
                .any(|key| GetAsyncKeyState(i32::from(*key)) < 0);
            Some(Self {
                input: last.dwTime,
                foreground,
                pointer,
                position,
                pressed,
            })
        }
    }

    // A quick click or Alt+F4 can hide the window before the next 40 ms poll.
    // Require input on a stationary pointer, loss of foreground and a hidden app.
    pub(super) fn closed_between_samples(
        self,
        before: Self,
        pid: u32,
        visible: impl FnOnce() -> bool,
    ) -> bool {
        before.foreground == pid
            && self.foreground != pid
            && self.input != before.input
            && !before.pressed
            && self.position.is_some()
            && self.position == before.position
            && !visible()
    }

    pub(super) fn used_since(self, before: Self, pid: u32) -> bool {
        if self.input == before.input {
            return false;
        }
        if self.pressed {
            return self.pointer == pid && !before.pressed;
        }
        // A foreground change alone is common at launch. Ignore motion alone
        // and mouse releases after a click in another application.
        if self.position != before.position {
            return false;
        }
        if self.foreground == pid && before.foreground != pid {
            return true;
        }
        if before.pressed {
            return false;
        }
        self.foreground == pid
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_activation_from_input_on_the_instance() {
        let other = Sample {
            input: 5,
            foreground: 8,
            pointer: 8,
            position: Some((0, 0)),
            pressed: false,
        };
        let shown = Sample {
            foreground: 17,
            pointer: 17,
            ..other
        };
        assert!(!shown.used_since(other, 17));
        let moved = Sample {
            input: 6,
            position: Some((4, 4)),
            ..shown
        };
        assert!(!moved.used_since(shown, 17));
        assert!(Sample { input: 7, ..moved }.used_since(moved, 17));
        assert!(
            Sample {
                input: 6,
                pressed: true,
                pointer: 17,
                ..other
            }
            .used_since(other, 17)
        );
        assert!(
            !Sample {
                input: 6,
                pressed: true,
                pointer: 8,
                ..shown
            }
            .used_since(shown, 17)
        );
        assert!(!Sample { input: 6, ..other }.used_since(shown, 17));
        assert!(Sample { input: 6, ..shown }.used_since(other, 17));
    }

    #[test]
    fn quick_hide_detected_across_two_input_samples() {
        let before = Sample {
            foreground: 101,
            pointer: 101,
            input: 1,
            position: Some((10, 20)),
            pressed: false,
        };
        let hidden = Sample {
            foreground: 222,
            pointer: 222,
            input: 2,
            ..before
        };
        assert!(!hidden.used_since(before, 101));
        assert!(hidden.closed_between_samples(before, 101, || false));
        assert!(!hidden.closed_between_samples(before, 101, || true));
        assert!(!Sample { input: 1, ..hidden }.closed_between_samples(before, 101, || false));
        assert!(
            !Sample {
                position: Some((11, 20)),
                ..hidden
            }
            .closed_between_samples(before, 101, || false)
        );
        assert!(!hidden.closed_between_samples(before, 333, || false));
    }

    #[test]
    fn concurrent_close_and_takeover_have_exactly_one_winner() {
        let controls = Controls::default();
        for _ in 0..24 {
            let _visit = controls.register("a", "now".into());
            let start = std::sync::Barrier::new(2);
            std::thread::scope(|scope| {
                let take = scope.spawn(|| {
                    start.wait();
                    controls.claim("a", Some("now")).is_ok()
                });
                start.wait();
                let closing = controls.begin_close("a");
                assert_ne!(closing, take.join().unwrap());
                assert_eq!(
                    controls.action("a"),
                    Some(if closing {
                        Action::Closing
                    } else {
                        Action::TakeOver
                    })
                );
            });
        }
    }

    #[test]
    fn manager_actions_are_scoped_to_one_run_and_instance() {
        let controls = Controls::default();
        let visit = controls.register("a", "1".into());
        controls.claim("b", None).unwrap();
        assert_eq!(controls.action("a"), Some(Action::Waiting));
        controls.claim("a", Some("1")).unwrap();
        assert!(!controls.begin_close("a"));
        assert_eq!(controls.action("a"), Some(Action::TakeOver));
        controls.stopped("a");
        assert_eq!(controls.action("a"), Some(Action::Stop));
        drop(visit);
        assert!(controls.claim("a", Some("1")).is_err());
        let _next = controls.register("a", "2".into());
        assert!(controls.claim("a", Some("1")).is_err());
        assert!(controls.begin_close("a"));
        assert!(controls.claim("a", Some("2")).is_err());
    }
}
