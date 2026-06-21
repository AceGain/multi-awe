//! Restarts a missing appearance helper only for an already-owned, live instance.
use crate::{
    error::{Error, Result},
    models::ProcessInfo,
};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const RETRY_DELAY: Duration = Duration::from_secs(10);
const MAX_ATTEMPTS: u8 = 3;
struct Attempt {
    pid: u32,
    created: String,
    count: u8,
    requested: Instant,
    error: Option<String>,
}
#[derive(Default)]
pub(crate) struct Supervisor(Mutex<HashMap<String, Attempt>>);
impl Supervisor {
    /// `true` means a replacement is starting; stale helper errors must wait for its heartbeat.
    pub(crate) fn ensure(
        &self,
        id: &str,
        main: Option<&ProcessInfo>,
        owned: bool,
        helper_alive: bool,
        launch: impl FnOnce() -> Result<()>,
    ) -> Result<bool> {
        self.ensure_at(id, main, owned, helper_alive, Instant::now(), launch)
    }
    pub(crate) fn reset(&self, id: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }
    fn ensure_at(
        &self,
        id: &str,
        main: Option<&ProcessInfo>,
        owned: bool,
        helper_alive: bool,
        now: Instant,
        launch: impl FnOnce() -> Result<()>,
    ) -> Result<bool> {
        let mut attempts = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(main) = main.filter(|_| owned && !helper_alive) else {
            attempts.remove(id);
            return Ok(false);
        };
        let attempt = attempts.entry(id.to_string()).or_insert_with(|| Attempt {
            pid: main.pid,
            created: main.created_at.clone(),
            count: 0,
            requested: now,
            error: None,
        });
        if attempt.pid != main.pid || attempt.created != main.created_at {
            *attempt = Attempt {
                pid: main.pid,
                created: main.created_at.clone(),
                count: 0,
                requested: now,
                error: None,
            };
        }
        if attempt.count > 0 && now.duration_since(attempt.requested) < RETRY_DELAY {
            return match &attempt.error {
                Some(error) => Err(Error::new(error)),
                None => Ok(true),
            };
        }
        if attempt.count >= MAX_ATTEMPTS {
            return Err(Error::new("窗口标识助手自动恢复失败，可重新应用外观。"));
        }
        attempt.count += 1;
        attempt.requested = now;
        attempt.error = launch()
            .err()
            .map(|error| format!("恢复窗口标识助手失败：{error}"));
        match &attempt.error {
            Some(error) => Err(Error::new(error)),
            None => Ok(true),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn main() -> ProcessInfo {
        ProcessInfo {
            pid: 42,
            parent_pid: 1,
            created_at: "generation-1".into(),
            name: "fixture".into(),
            profile_id: None,
            role: "main".into(),
            memory: None,
            cpu_seconds: None,
            cpu: None,
            disk: None,
            network: None,
            visible: true,
            command: String::new(),
            executable: String::new(),
            creation_ticks: 0,
        }
    }
    #[test]
    fn missing_helper_is_restarted_once_and_healthy_helper_is_preserved() {
        let supervisor = Supervisor::default();
        let main = main();
        let now = Instant::now();
        let calls = std::cell::Cell::new(0);
        assert!(
            supervisor
                .ensure_at("id", Some(&main), true, false, now, || {
                    calls.set(calls.get() + 1);
                    Ok(())
                })
                .unwrap()
        );
        assert!(
            supervisor
                .ensure_at(
                    "id",
                    Some(&main),
                    true,
                    false,
                    now + Duration::from_secs(2),
                    || panic!("duplicate launch")
                )
                .unwrap()
        );
        assert!(
            !supervisor
                .ensure_at(
                    "id",
                    Some(&main),
                    true,
                    true,
                    now + Duration::from_secs(4),
                    || panic!("healthy helper")
                )
                .unwrap()
        );
        assert_eq!(calls.get(), 1);
        assert!(
            supervisor
                .ensure_at(
                    "id",
                    Some(&main),
                    true,
                    false,
                    now + Duration::from_secs(6),
                    || Ok(())
                )
                .unwrap()
        );
    }
    #[test]
    fn never_takes_over_unmanaged_or_stopped_instances() {
        let supervisor = Supervisor::default();
        assert!(
            !supervisor
                .ensure("external", Some(&main()), false, false, || panic!(
                    "unmanaged"
                ))
                .unwrap()
        );
        assert!(
            !supervisor
                .ensure("stopped", None, true, false, || panic!("stopped"))
                .unwrap()
        );
    }
    #[test]
    fn failed_recovery_is_bounded_and_resets_for_a_new_process_or_manual_retry() {
        let supervisor = Supervisor::default();
        let mut main = main();
        let now = Instant::now();
        for seconds in [0, 10, 20] {
            assert!(
                supervisor
                    .ensure_at(
                        "id",
                        Some(&main),
                        true,
                        false,
                        now + Duration::from_secs(seconds),
                        || Err(Error::new("fixture failure"))
                    )
                    .is_err()
            );
        }
        assert!(
            supervisor
                .ensure_at(
                    "id",
                    Some(&main),
                    true,
                    false,
                    now + Duration::from_secs(30),
                    || panic!("unbounded retry")
                )
                .is_err()
        );
        main.created_at = "generation-2".into();
        assert!(
            supervisor
                .ensure_at(
                    "id",
                    Some(&main),
                    true,
                    false,
                    now + Duration::from_secs(32),
                    || Ok(())
                )
                .unwrap()
        );
        supervisor.reset("id");
        assert!(
            supervisor
                .ensure_at(
                    "id",
                    Some(&main),
                    true,
                    false,
                    now + Duration::from_secs(33),
                    || Ok(())
                )
                .unwrap()
        );
    }
}
