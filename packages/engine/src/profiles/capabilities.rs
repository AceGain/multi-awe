use crate::models::ProfileCapabilities;

impl ProfileCapabilities {
    /// These flags describe lifecycle state. Installation issues, pending UI actions
    /// and a disconnected monitor are separate from what was observed in this sample.
    pub(crate) fn from_sample(state: &str, source: &str, appearance_owned: bool) -> Self {
        let stopped = matches!(state, "stopped" | "error");
        let running = state == "running";
        Self {
            can_start: stopped,
            can_focus: running,
            can_stop: running || state == "unknown",
            can_force_stop: matches!(state, "running" | "unknown" | "stopping"),
            can_restart: running,
            can_remove: source == "default" || stopped,
            can_export: stopped,
            can_update_login: stopped,
            can_apply_appearance: appearance_owned,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifecycle_actions_match_the_desktop_controls() {
        for (state, start, stop, force, focus) in [
            ("stopped", true, false, false, false),
            ("error", true, false, false, false),
            ("running", false, true, true, true),
            ("starting", false, false, false, false),
            ("stopping", false, false, true, false),
            ("unknown", false, true, true, false),
        ] {
            for source in ["managed", "imported", "default"] {
                let caps = ProfileCapabilities::from_sample(state, source, false);
                assert_eq!(caps.can_start, start);
                assert_eq!(caps.can_stop, stop);
                assert_eq!(caps.can_force_stop, force);
                assert_eq!(caps.can_focus, focus);
                assert_eq!(caps.can_restart, focus);
                assert_eq!(caps.can_remove, source == "default" || start);
                assert_eq!(caps.can_export, start);
                assert_eq!(caps.can_update_login, start);
                assert!(!caps.can_apply_appearance);
            }
        }
        assert!(ProfileCapabilities::from_sample("running", "managed", true).can_apply_appearance);
    }
}
