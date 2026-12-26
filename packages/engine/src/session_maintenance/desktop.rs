use super::{
    LaunchPolicy, Outcome,
    activity::running_main,
    interaction::{Action, Sample},
};
use crate::{
    Engine,
    error::{Error, Result, require},
    migration::maintenance_backup,
    models::{Config, Installation, MaintenanceTrigger, ProcessInfo, Profile, RuntimeRecord},
    platform::windows::{ffi::OwnedHandle, installation, window},
    profiles,
};
use std::time::{Duration, Instant};
use windows_sys::Win32::{
    Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{GetExitCodeProcess, WaitForSingleObject},
};

const IDLE: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, PartialEq)]
enum Step {
    Wait(Duration),
    TakeOver,
    StopIdle,
    StopHidden,
}

struct Timer {
    deadline: Instant,
    first_input: Option<Instant>,
}

impl Timer {
    fn new(now: Instant) -> Self {
        Self {
            deadline: now + IDLE,
            first_input: None,
        }
    }

    fn observe(
        &mut self,
        now: Instant,
        previous: Sample,
        current: Sample,
        pid: u32,
        visible: impl Fn() -> bool,
    ) -> Step {
        let used = current.used_since(previous, pid)
            || (self.first_input.is_none()
                && current.closed_between_samples(previous, pid, &visible));
        self.step(now, used, visible)
    }

    fn step(&mut self, now: Instant, used: bool, visible: impl Fn() -> bool) -> Step {
        if used {
            // A second interaction confirms takeover even if the user then hides
            // the client. A single Close click or Alt+F4 may precede process exit.
            if self.first_input.is_some() {
                return Step::TakeOver;
            }
            self.first_input = Some(now + Duration::from_secs(2));
        }
        let until = self.first_input.unwrap_or(self.deadline);
        if now < until {
            return Step::Wait((until - now).min(Duration::from_millis(40)));
        }
        match self.first_input {
            None => Step::StopIdle,
            // A minimized window is still visible. Only clean up a client
            // that hid to the tray immediately after the first interaction.
            Some(_) if !visible() => Step::StopHidden,
            Some(_) => Step::TakeOver,
        }
    }
}

pub(super) enum Launch<T> {
    Skipped(Outcome),
    Started(T),
}

pub(super) fn launch_with<T>(
    engine: &Engine,
    id: &str,
    trigger: MaintenanceTrigger,
    running: impl Fn(&Config, &Profile) -> Result<bool>,
    backup: impl FnOnce(&Config, &Profile) -> Result<()>,
    start: impl FnOnce(&Config, &Profile) -> Result<T>,
) -> Result<Launch<T>> {
    let _gate = engine
        .gate
        .lock()
        .map_err(|_| Error::new("引擎状态不可用。"))?;
    let mut lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let policy = super::launch_policy(&engine.storage, &config, id, trigger)?;
    if policy == LaunchPolicy::Skip {
        return Ok(Launch::Skipped(Outcome::ScheduleChanged));
    }
    let profile = profiles::get(&config, id)?;
    if running(&config, profile)? {
        return Ok(Launch::Skipped(Outcome::Skipped));
    }
    if policy == LaunchPolicy::BackupFirst {
        // Keep the gate and maintenance lease, but allow a disable request
        // to commit while the local package is encrypted and verified.
        drop(lock);
        let result = backup(&config, profile);
        lock = engine.storage.lock()?;
        let current = engine.storage.read()?;
        if super::launch_policy(&engine.storage, &current, id, trigger)? == LaunchPolicy::Skip {
            return Ok(Launch::Skipped(Outcome::ScheduleChanged));
        }
        require(
            current.revision == config.revision,
            "备份期间配置已更改，未启动实例。",
        )?;
        if running(&current, profile)? {
            return Ok(Launch::Skipped(Outcome::Skipped));
        }
        if let Err(error) = result {
            let locale = config.settings.locale;
            let reason = if error.code == "BACKUP_ROTATION" {
                locale.text(
                    "无法清理旧凭证备份，未启动实例。请检查文件占用和目录权限。",
                    "無法清理舊憑證備份，未啟動實例。請檢查檔案占用和目錄權限。",
                    "Could not rotate backups. Check for locked files and directory permissions. The client was not started.",
                )
            } else {
                locale.text(
                    "登录凭证备份或校验失败，未启动实例。请检查登录资料和备份目录的可用空间及权限。",
                    "登入憑證備份或驗證失敗，未啟動實例。請檢查登入資料和備份目錄的可用空間及權限。",
                    "Login backup or verification failed. The client was not started. Check the login data, disk space and folder permissions.",
                )
            };
            return Err(Error::new(reason));
        }
    }
    let started = start(&config, profile)?;
    drop(lock);
    Ok(Launch::Started(started))
}

pub(super) fn maintain(engine: &Engine, id: &str, trigger: MaintenanceTrigger) -> Result<Outcome> {
    let launch = launch_with(
        engine,
        id,
        trigger,
        |config, profile| {
            let app = installation::resolve(config.sources.as_ref(), &profile.app)
                .ok_or_else(|| Error::new("未检测到对应的官方桌面应用。"))?;
            Ok(running_main(&engine.sample(config)?, profile, &app)?.is_some())
        },
        |config, profile| {
            profiles::require_stopped_for_migration(
                engine,
                config,
                id,
                Error::new("实例未停止。"),
            )?;
            maintenance_backup::create(&engine.storage.data, config, profile)
        },
        |config, profile| {
            let app = installation::resolve(config.sources.as_ref(), &profile.app)
                .ok_or_else(|| Error::new("未检测到对应的官方桌面应用。"))?;
            let input =
                Sample::read().ok_or_else(|| Error::new("无法检测用户操作，未启动维护。"))?;
            let ticket = uuid::Uuid::new_v4().to_string();
            profiles::start_stopped(engine, config, profile, Some(&ticket))?;
            Ok((profile.clone(), app, ticket, input))
        },
    )?;
    let (profile, app, ticket, mut input) = match launch {
        Launch::Skipped(outcome) => return Ok(outcome),
        Launch::Started(value) => value,
    };

    // The launcher needs the storage lock. Wait outside both locks, pinning
    // the original Windows process so a manual exit ends the wait immediately.
    let Some(started) = wait_for_main(engine, &profile, &app, &ticket)? else {
        return Ok(Outcome::Unverified);
    };
    let on_exit = |outcome| -> Result<Outcome> {
        // Refresh waits for a concurrent manual stop to finish before classifying it.
        let current = engine.refresh();
        let stopped = engine.maintenance.action(id) == Some(Action::Stop);
        let replaced = current.as_ref().is_ok_and(|snapshot| {
            snapshot.processes.iter().any(|p| {
                p.profile_id.as_deref() == Some(id)
                    && p.role == "main"
                    && !same_main(&started, Some(p))
            })
        });
        Ok(classify_exit(outcome, stopped, replaced))
    };
    let Some(handle) = profiles::live_process(started.pid, &started.created_at) else {
        return on_exit(Outcome::Exited(None));
    };
    let mut timer = Timer::new(Instant::now());
    let early_close = loop {
        if let Some(exit) = wait(&handle, Duration::ZERO)? {
            return on_exit(exit);
        }
        if engine.maintenance.action(id) == Some(Action::TakeOver) {
            return Ok(Outcome::TakenOver);
        }
        let Some(now) = Sample::read() else {
            return Ok(Outcome::LostMonitor);
        };
        let step = timer.observe(Instant::now(), input, now, started.pid, || {
            window::has_visible_app(started.pid)
        });
        input = now;
        match step {
            Step::Wait(delay) => {
                if let Some(result) = wait(&handle, delay)? {
                    return on_exit(result);
                }
            }
            Step::TakeOver => return Ok(Outcome::TakenOver),
            Step::StopHidden => break true,
            Step::StopIdle => break false,
        }
    };

    let _gate = engine
        .gate
        .lock()
        .map_err(|_| Error::new("引擎状态不可用。"))?;
    let _lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let current = profiles::get(&config, id)?;
    let snapshot = engine.sample(&config)?;
    let replaced = snapshot.processes.iter().any(|p| {
        p.profile_id.as_deref() == Some(id) && p.role == "main" && !same_main(&started, Some(p))
    });
    if let Some(exit) = wait(&handle, Duration::ZERO)? {
        return Ok(classify_exit(
            exit,
            engine.maintenance.action(id) == Some(Action::Stop),
            replaced,
        ));
    }
    if current.app != profile.app
        || current.source != profile.source
        || current.root != profile.root
        || !owns_launch(&engine.storage.runtime(id), &ticket, &started)
        || !same_main(
            &started,
            running_main(&snapshot, current, &app).ok().flatten(),
        )
    {
        return Ok(Outcome::Changed);
    }
    let Some(now) = Sample::read() else {
        return Ok(Outcome::LostMonitor);
    };
    if engine.maintenance.action(id) == Some(Action::TakeOver)
        || now.used_since(input, started.pid)
        || (early_close && window::has_visible_app(started.pid))
    {
        return Ok(Outcome::TakenOver);
    }
    if !engine.maintenance.begin_close(id) {
        return Ok(if engine.maintenance.action(id) == Some(Action::TakeOver) {
            Outcome::TakenOver
        } else {
            Outcome::Changed
        });
    }
    input = now;
    let mut cancel = None;
    let mut check = || {
        match Sample::read() {
            None => cancel = Some(Outcome::LostMonitor),
            Some(sample) if sample.used_since(input, started.pid) => {
                cancel = Some(Outcome::TakenOver)
            }
            Some(sample) => {
                input = sample;
                return Ok(());
            }
        }
        Err(Error::new("已取消自动关闭。"))
    };
    let stopped = profiles::finish_stop(
        engine,
        &config,
        id,
        snapshot,
        profiles::StopMode::Maintenance {
            hidden_only: early_close,
            check: &mut check,
        },
    );
    if let Some(reason) = cancel {
        return Ok(reason);
    }
    if stopped
        .as_ref()
        .is_err_and(|e| e.code == "MAINTENANCE_CHANGED")
    {
        return Ok(Outcome::Changed);
    }
    stopped?;
    require(
        unsafe { WaitForSingleObject(handle.0, 0) } == WAIT_OBJECT_0,
        "未确认客户端主进程退出，请检查系统托盘。",
    )?;
    Ok(if early_close {
        Outcome::TrayClosed
    } else {
        Outcome::Closed
    })
}

fn classify_exit(exit: Outcome, stopped: bool, replaced: bool) -> Outcome {
    if stopped {
        Outcome::Stopped
    } else if replaced && !matches!(exit, Outcome::Exited(Some(code)) if code != 0) {
        Outcome::Changed
    } else {
        exit
    }
}

fn wait(handle: &OwnedHandle, duration: Duration) -> Result<Option<Outcome>> {
    match unsafe { WaitForSingleObject(handle.0, duration.as_millis() as u32) } {
        WAIT_TIMEOUT => Ok(None),
        WAIT_OBJECT_0 => {
            let mut code = 0;
            let known = unsafe { GetExitCodeProcess(handle.0, &mut code) } != 0;
            Ok(Some(Outcome::Exited(known.then_some(code))))
        }
        _ => Err(Error::new("无法等待客户端进程，已取消自动关闭。")),
    }
}

fn same_main(started: &ProcessInfo, current: Option<&ProcessInfo>) -> bool {
    current.is_some_and(|p| p.pid == started.pid && p.creation_ticks == started.creation_ticks)
}

// Identity comes from the child handle returned by spawn, never from a scan.
fn owns_launch(record: &RuntimeRecord, ticket: &str, main: &ProcessInfo) -> bool {
    record.maintenance_request.as_deref() == Some(ticket)
        && !record.requested_at.is_empty()
        && main.created_at >= record.requested_at
        && record.launched_main.as_ref().is_some_and(|proof| {
            proof.role == "main" && proof.pid == main.pid && proof.created_at == main.created_at
        })
}

fn wait_for_main(
    engine: &Engine,
    profile: &Profile,
    app: &Installation,
    ticket: &str,
) -> Result<Option<ProcessInfo>> {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let snapshot = engine.refresh()?;
        let state = snapshot
            .profiles
            .iter()
            .find(|p| p.id == profile.id)
            .ok_or_else(|| Error::new("等待启动时实例已被移除。"))?;
        if state.state == "running" {
            let Ok(Some(main)) = running_main(&snapshot, profile, app) else {
                return Ok(None);
            };
            let record = engine.storage.runtime(&profile.id);
            return Ok(owns_launch(&record, ticket, main).then(|| main.clone()));
        }
        if state.state != "starting" {
            return Err(Error::new(
                state.error.as_deref().unwrap_or("实例未能保持运行。"),
            ));
        }
        require(Instant::now() < deadline, "等待客户端主进程超时。")?;
        std::thread::sleep(Duration::from_millis(350));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn idle_timeout_and_takeover_at_the_deadline() {
        let start = Instant::now();
        let mut timer = Timer::new(start);
        assert!(matches!(
            timer.step(start + IDLE - Duration::from_millis(1), false, || true),
            Step::Wait(_)
        ));
        assert_eq!(timer.step(start + IDLE, false, || true), Step::StopIdle);
        let mut timer = Timer::new(start);
        assert!(matches!(
            timer.step(start + IDLE, true, || true),
            Step::Wait(_)
        ));
        assert_eq!(
            timer.step(start + IDLE + Duration::from_secs(2), false, || true),
            Step::TakeOver
        );
    }

    #[test]
    fn quick_close_flows_from_input_through_grace_period_to_cleanup_or_takeover() {
        let start = Instant::now();
        let before = Sample::fixture(7, 1);
        let hidden = Sample::fixture(9, 2);
        for (next, visible, expected) in [
            (hidden, false, Step::StopHidden),
            (hidden, true, Step::TakeOver),
            (Sample::fixture(7, 3), false, Step::TakeOver),
        ] {
            let mut timer = Timer::new(start);
            assert!(matches!(
                timer.observe(start, before, hidden, 7, || false),
                Step::Wait(_)
            ));
            assert!(matches!(
                timer.observe(
                    start + Duration::from_millis(1999),
                    hidden,
                    hidden,
                    7,
                    || false
                ),
                Step::Wait(_)
            ));
            assert_eq!(
                timer.observe(start + Duration::from_secs(2), hidden, next, 7, || visible),
                expected
            );
        }
    }

    #[test]
    fn close_to_tray_accepts_hidden_before_first_poll_but_never_further_use() {
        let start = Instant::now();
        for (initial, end, used_again, expected) in [
            (true, false, false, Step::StopHidden),
            (false, false, false, Step::StopHidden),
            (true, true, false, Step::TakeOver),
            (true, false, true, Step::TakeOver),
        ] {
            let mut timer = Timer::new(start);
            assert!(matches!(timer.step(start, true, || initial), Step::Wait(_)));
            assert_eq!(
                timer.step(start + Duration::from_secs(2), used_again, || end),
                expected
            );
        }
    }

    #[test]
    fn only_a_confirmed_stop_overrides_the_exit_code() {
        let crash = Outcome::Exited(Some(9));
        assert_eq!(classify_exit(crash, false, false), crash);
        assert_eq!(classify_exit(crash, true, false), Outcome::Stopped);
        assert_eq!(
            classify_exit(Outcome::Exited(Some(0)), false, true),
            Outcome::Changed
        );
        assert_eq!(
            classify_exit(Outcome::Exited(None), false, true),
            Outcome::Changed
        );
    }

    #[test]
    fn only_a_proven_child_can_be_owned_even_if_another_main_started_later() {
        let mut main: ProcessInfo = serde_json::from_value(serde_json::json!({
            "pid":88,"name":"fixture.exe","parentPid":3,"role":"main","visible":true,
            "createdAt":"2026-01-02T03:04:05.000000000Z"
        }))
        .unwrap();
        let child = crate::models::Identity {
            pid: main.pid,
            created_at: main.created_at.clone(),
            role: "main".into(),
        };
        let mut record = RuntimeRecord {
            requested_at: "2026-01-02T03:04:04.000000000Z".into(),
            maintenance_request: Some("ticket".into()),
            identities: vec![child.clone()],
            ..Default::default()
        };
        assert!(!owns_launch(&record, "ticket", &main));
        record.launched_main = Some(child);
        let temp = tempfile::tempdir().unwrap();
        let storage = crate::Storage::new(temp.path().to_owned()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        storage.write_runtime(&id, &record).unwrap();
        let mut record = storage.runtime(&id);
        record.identities.clear();
        storage.write_runtime(&id, &record).unwrap();
        let record = storage.runtime(&id);
        assert!(owns_launch(&record, "ticket", &main));
        assert!(!owns_launch(&record, "another", &main));
        main.pid += 1;
        assert!(!owns_launch(&record, "ticket", &main));
        main.pid -= 1;
        main.created_at = "2026-01-02T03:04:06.000000000Z".into();
        assert!(!owns_launch(&record, "ticket", &main));
    }

    #[test]
    fn close_only_the_same_process_after_five_minutes() {
        assert_eq!(IDLE, Duration::from_secs(300));
        let mut main: ProcessInfo = serde_json::from_value(serde_json::json!({
            "pid":12, "parentPid":7, "createdAt":"", "name":"Test.exe",
            "role":"main","visible":true
        }))
        .unwrap();
        main.creation_ticks = 77;
        let started = main.clone();
        assert!(same_main(&started, Some(&main)));
        assert!(!same_main(&started, None));
        main.pid += 1;
        assert!(!same_main(&started, Some(&main)));
        main.pid = started.pid;
        main.creation_ticks += 1;
        assert!(!same_main(&started, Some(&main)));
    }
}
