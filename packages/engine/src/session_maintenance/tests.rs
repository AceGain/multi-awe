use super::*;
use crate::{
    Request,
    models::MaintenanceTrigger::{Automatic, Manual},
};
use serde_json::json;
use std::path::Path;

fn configure(
    storage: &Storage,
    config: &Config,
    days: u8,
    ids: &[String],
) -> Result<SessionMaintenance> {
    super::configure(
        storage,
        config,
        days,
        ids,
        load(storage, config)?.plan_revision,
    )
}

fn engine(data: &Path) -> Arc<Engine> {
    Engine::new(data.to_owned(), std::env::current_exe().unwrap()).unwrap()
}

fn fixture(temp: &Path) -> (Arc<Engine>, Config) {
    let (engine, config) = fixture_off(temp);
    engine
        .execute(Request::SetMaintenanceEnabled { enabled: true })
        .unwrap();
    (engine, config)
}

fn fixture_off(temp: &Path) -> (Arc<Engine>, Config) {
    let engine = engine(&temp.join("manager"));
    let mut config = engine.storage.read().unwrap();
    for app in [CHATGPT, ANTIGRAVITY, CLAUDE] {
        config.profiles.push(
            serde_json::from_value(json!({
                "app":app, "name":app, "note":"", "color":"#345678", "source":"managed",
                "root":temp.join(app), "proxy":{"mode":"direct","url":""},
                "id":uuid::Uuid::new_v4().to_string(), "createdAt":""
            }))
            .unwrap(),
        );
    }
    engine.storage.save(&mut config).unwrap();
    (engine, config)
}

#[test]
fn preferences_are_opt_in_persisted_and_limited_to_supported_profiles() {
    let temp = tempfile::tempdir().unwrap();
    let (first, config) = fixture_off(temp.path());
    let gpt = config.profiles[0].id.clone();
    let ag = config.profiles[1].id.clone();
    let wanted = vec![gpt.clone(), ag.clone(), config.profiles[2].id.clone()];
    let initial = load(&first.storage, &config).unwrap();
    assert!(!initial.enabled);
    assert!(initial.auto_backup);
    assert!(configure(&first.storage, &config, 5, &wanted).is_err());
    assert!(
        first
            .execute(Request::SetMaintenanceAutoBackup { enabled: false })
            .is_err()
    );
    assert!(initial.enabled_ids.is_empty());
    assert_eq!(
        initial
            .profiles
            .iter()
            .map(|p| p.id.clone())
            .collect::<Vec<_>>(),
        wanted
    );
    assert!(
        initial
            .profiles
            .iter()
            .all(|p| p.status == MaintenanceStatus::Idle && p.next_due_at.is_none())
    );
    assert_eq!(due_id(&first).unwrap(), None);
    first
        .execute(Request::SetMaintenanceEnabled { enabled: true })
        .unwrap();
    let state = configure(&first.storage, &config, 5, &wanted).unwrap();
    for ids in [vec![gpt.clone(), gpt.clone()], vec!["removed".into()]] {
        assert!(configure(&first.storage, &config, 7, &ids).is_err());
    }
    for days in [0, 31] {
        assert!(configure(&first.storage, &config, days, &wanted).is_err());
    }
    let data = first.storage.data.clone();
    drop(first);
    let reopened = engine(&data);
    let saved = load(&reopened.storage, &reopened.storage.read().unwrap()).unwrap();
    assert!(saved.enabled);
    assert_eq!(saved.enabled_ids, wanted);
    assert_eq!(saved.interval_days, 5);
    assert_eq!(saved.profiles[0].next_due_at, state.profiles[0].next_due_at);
    assert_eq!(due_id(&reopened).unwrap(), None);
    let changed = configure(&reopened.storage, &config, 1, &[ag]).unwrap();
    assert!(changed.profiles[0].next_due_at.is_none());
    assert!(changed.profiles[1].next_due_at < saved.profiles[1].next_due_at);
}

#[test]
fn legacy_and_paused_plans_keep_membership_without_catching_up() {
    let temp = tempfile::tempdir().unwrap();
    let (manager, config) = fixture_off(temp.path());
    let id = &config.profiles[0].id;
    let old = json!({"intervalDays": 7, "enabledIds": [id], "profiles": [
        {"id":id,"status":"idle","nextDueAt":"2020-01-01T00:00:00Z","message":""}
    ]});
    storage::write_json(&manager.storage.data.join(STATE_FILE), &old, None).unwrap();
    let state = load(&manager.storage, &config).unwrap();
    assert!(!state.enabled && state.auto_backup);
    assert!(state.profiles[0].next_due_at.is_none());
    assert!(due_id(&manager).unwrap().is_none());
    let enable = |enabled| {
        manager
            .execute(Request::SetMaintenanceEnabled { enabled })
            .unwrap()
    };
    enable(true);
    manager
        .execute(Request::SetMaintenanceAutoBackup { enabled: false })
        .unwrap();
    let paused = enable(false);
    assert!(
        manager
            .execute(Request::DisableSessionMaintenance { id: id.clone() })
            .is_err()
    );
    assert_eq!(paused["enabledIds"], json!([id]));
    assert!(paused["profiles"][0]["nextDueAt"].is_null());
    run_with(&manager, id, Automatic, |_, _, _| panic!("paused")).unwrap();
    let before = Utc::now();
    enable(true);
    let state = load(&engine(&manager.storage.data).storage, &config).unwrap();
    assert!(state.enabled && !state.auto_backup);
    let next: DateTime<Utc> = state.profiles[0]
        .next_due_at
        .as_ref()
        .unwrap()
        .parse()
        .unwrap();
    assert!(next >= before + TimeDelta::days(7));
    assert!(due_id(&manager).unwrap().is_none());
}

#[test]
fn overdue_work_is_caught_up_once_and_an_error_backs_off() {
    let temp = tempfile::tempdir().unwrap();
    let (engine, config) = fixture(temp.path());
    let id = &config.profiles[0].id;
    let mut state = configure(&engine.storage, &config, 3, std::slice::from_ref(id)).unwrap();
    let now = Utc::now();
    state.profiles[0].next_due_at = Some((now - TimeDelta::days(5)).to_rfc3339());
    save(&engine.storage, &state).unwrap();
    assert_eq!(due_id(&engine).unwrap().as_ref(), Some(id));
    let attempted = run_with(&engine, id, Automatic, |_, _, _| {
        Err(Error::new("mock failure"))
    })
    .unwrap();
    assert_eq!(attempted.profiles[0].status, MaintenanceStatus::Error);
    assert_eq!(attempted.profiles[0].last_trigger, Some(Automatic));
    let retry: DateTime<Utc> = attempted.profiles[0]
        .next_due_at
        .as_deref()
        .unwrap()
        .parse()
        .unwrap();
    assert!(retry >= now + TimeDelta::hours(1) && retry <= Utc::now() + TimeDelta::hours(1));
    assert_eq!(due_id(&engine).unwrap(), None);
    let skipped = run_with(&engine, id, Automatic, |_, _, _| panic!("not due")).unwrap();
    assert_eq!(
        skipped.profiles[0].last_attempt_at,
        attempted.profiles[0].last_attempt_at
    );
    let changed = configure(&engine.storage, &config, 7, std::slice::from_ref(id)).unwrap();
    assert_eq!(
        changed.profiles[0].next_due_at, attempted.profiles[0].next_due_at,
        "changing the normal interval must preserve an error retry"
    );

    for status in [
        MaintenanceStatus::NeedsLogin,
        MaintenanceStatus::Unsupported,
    ] {
        state.profiles[0].status = status;
        state.profiles[0].next_due_at = None;
        assert!(state.profiles[0].next_due_at.is_none());
        save(&engine.storage, &state).unwrap();
        assert_eq!(due_id(&engine).unwrap(), None);
        assert!(
            configure(&engine.storage, &config, 7, std::slice::from_ref(id))
                .unwrap()
                .profiles[0]
                .next_due_at
                .is_none()
        );
    }
    assert_eq!(
        next_attempt(MaintenanceStatus::Completed, 3, now),
        Some((now + TimeDelta::days(3)).to_rfc3339())
    );
}

#[test]
fn scheduled_desktop_outcomes_reschedule_once_without_verifying_accounts() {
    let temp = tempfile::tempdir().unwrap();
    let (engine, config) = fixture(temp.path());
    let ids: Vec<_> = config.profiles.iter().map(|p| p.id.clone()).collect();
    let mut state = configure(&engine.storage, &config, 3, &ids).unwrap();
    let now = Utc::now();
    for (i, entry) in state.profiles.iter_mut().enumerate() {
        entry.next_due_at = Some((now - TimeDelta::days(3 - i as i64)).to_rfc3339());
        entry.status = MaintenanceStatus::Verified;
        entry.message = "obsolete verification result".into();
    }
    save(&engine.storage, &state).unwrap();
    assert!(
        load(&engine.storage, &config)
            .unwrap()
            .profiles
            .iter()
            .all(|p| p.status == MaintenanceStatus::Completed && p.message.contains("旧版"))
    );
    for (index, outcome) in [Outcome::Closed, Outcome::Skipped, Outcome::TakenOver]
        .into_iter()
        .enumerate()
    {
        let id = due_id(&engine).unwrap().unwrap();
        assert_eq!(id, ids[index]);
        let result = run_with(&engine, &id, Automatic, move |engine, id, trigger| {
            let _lock = engine.storage.lock()?;
            assert_eq!(
                launch_policy(&engine.storage, &engine.storage.read()?, id, trigger)?,
                LaunchPolicy::BackupFirst
            );
            Ok(outcome)
        })
        .unwrap();
        let entry = &result.profiles[index];
        assert_eq!(entry.last_trigger, Some(Automatic));
        let (status, reason) = outcome.describe(config.settings.locale);
        assert_eq!(entry.status, status);
        assert_eq!(entry.message, reason);
        let next: DateTime<Utc> = entry.next_due_at.as_deref().unwrap().parse().unwrap();
        assert!(next >= now + TimeDelta::days(3) && next <= Utc::now() + TimeDelta::days(3));
    }
    assert!(due_id(&engine).unwrap().is_none());
}

#[test]
fn disable_is_persisted_per_instance_and_blocks_stale_schedule_selections() {
    let temp = tempfile::tempdir().unwrap();
    let (manager, config) = fixture(temp.path());
    let ids: Vec<_> = config.profiles.iter().map(|p| p.id.clone()).collect();
    let mut state = configure(&manager.storage, &config, 8, &ids).unwrap();
    state.profiles[0].next_due_at = Some((Utc::now() - TimeDelta::days(1)).to_rfc3339());
    save(&manager.storage, &state).unwrap();
    let selected = due_id(&manager).unwrap().unwrap();
    manager
        .execute(Request::DisableSessionMaintenance {
            id: selected.clone(),
        })
        .unwrap();
    let reopened = engine(&manager.storage.data);
    let saved = load(&reopened.storage, &config).unwrap();
    assert_eq!(saved.enabled_ids, ids[1..]);
    assert_eq!(saved.interval_days, 8);
    assert_eq!(saved.profiles[1].next_due_at, state.profiles[1].next_due_at);
    assert!(saved.profiles[0].next_due_at.is_none());
    assert!(due_id(&reopened).unwrap().is_none());
    let skipped = run_with(&reopened, &selected, Automatic, |_, _, _| {
        panic!("disabled")
    })
    .unwrap();
    assert_eq!(skipped.profiles[0].last_trigger, None);
}

#[test]
fn disabling_after_claim_blocks_launch_even_when_reenabled() {
    for reenable in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let (manager, config) = fixture(temp.path());
        let id = config.profiles[0].id.clone();
        let mut state = configure(&manager.storage, &config, 3, std::slice::from_ref(&id)).unwrap();
        state.profiles[0].next_due_at = Some((Utc::now() - TimeDelta::days(1)).to_rfc3339());
        save(&manager.storage, &state).unwrap();
        let gate = manager.gate.lock().unwrap();
        let other = manager.clone();
        let selected = id.clone();
        let (send, ready) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            run_with(&other, &selected, Automatic, move |engine, id, trigger| {
                send.send(()).unwrap();
                let _gate = engine.gate.lock().unwrap();
                let _lock = engine.storage.lock()?;
                assert_eq!(
                    launch_policy(&engine.storage, &engine.storage.read()?, id, trigger)?,
                    LaunchPolicy::Skip
                );
                Ok(Outcome::ScheduleChanged)
            })
            .unwrap()
        });
        ready.recv_timeout(Duration::from_secs(5)).unwrap();
        manager
            .execute(Request::DisableSessionMaintenance { id: id.clone() })
            .unwrap();
        let next = if reenable {
            let _lock = manager.storage.lock().unwrap();
            configure(&manager.storage, &config, 7, &[id])
                .unwrap()
                .profiles[0]
                .next_due_at
                .clone()
        } else {
            None
        };
        drop(gate);
        let result = worker.join().unwrap();
        let entry = &result.profiles[0];
        assert_eq!(entry.last_trigger, Some(Automatic));
        assert_eq!(entry.next_due_at, next);
        assert!(entry.message.contains("未启动实例"));
        assert!(
            crate::logging::read(&manager.storage.data)
                .iter()
                .any(|log| log.message.contains("自动计划触发"))
        );
    }
}

#[test]
fn disabling_after_launch_allows_completion_without_a_retry() {
    let temp = tempfile::tempdir().unwrap();
    let (manager, config) = fixture(temp.path());
    let id = &config.profiles[0].id;
    let mut state = configure(&manager.storage, &config, 3, std::slice::from_ref(id)).unwrap();
    state.profiles[0].next_due_at = Some((Utc::now() - TimeDelta::days(1)).to_rfc3339());
    save(&manager.storage, &state).unwrap();
    let other = manager.clone();
    let result = run_with(&manager, id, Automatic, move |engine, id, trigger| {
        assert_eq!(
            launch_policy(&engine.storage, &engine.storage.read()?, id, trigger)?,
            LaunchPolicy::BackupFirst
        );
        let saved = other.execute(Request::DisableSessionMaintenance { id: id.into() })?;
        assert_eq!(saved["profiles"][0]["status"], "running");
        Ok(Outcome::Closed)
    })
    .unwrap();
    assert_eq!(result.profiles[0].status, MaintenanceStatus::Completed);
    assert_eq!(result.profiles[0].last_trigger, Some(Automatic));
    assert!(result.profiles[0].next_due_at.is_none());
    assert!(result.enabled_ids.is_empty());
}

#[test]
fn scheduled_backup_precedes_launch_and_rechecks_running_state_and_switch() {
    use desktop::{Launch, launch_with};
    use std::cell::RefCell;
    for mode in [
        "success",
        "backup_off",
        "master_off",
        "master_reenabled",
        "running",
        "started_during_backup",
        "started_and_failed",
        "rotation_failed",
        "failed",
        "disabled",
    ] {
        let temp = tempfile::tempdir().unwrap();
        let (manager, config) = fixture(temp.path());
        let id = &config.profiles[0].id;
        let mut plan = configure(&manager.storage, &config, 3, std::slice::from_ref(id)).unwrap();
        plan.profiles[0].next_due_at = Some((Utc::now() - TimeDelta::days(1)).to_rfc3339());
        save(&manager.storage, &plan).unwrap();
        let control = manager.clone();
        let state = run_with(&manager, id, Automatic, move |engine, id, trigger| {
            if mode == "backup_off" {
                control.execute(Request::SetMaintenanceAutoBackup { enabled: false })?;
            }
            let steps = RefCell::new(Vec::new());
            let result = launch_with(
                engine,
                id,
                trigger,
                |_, _| {
                    steps.borrow_mut().push("check");
                    Ok(mode == "running"
                        || (matches!(mode, "started_during_backup" | "started_and_failed")
                            && steps.borrow().len() == 3))
                },
                |cfg, _| {
                    steps.borrow_mut().push("backup");
                    if matches!(mode, "master_off" | "master_reenabled") {
                        control.execute(Request::SetMaintenanceEnabled { enabled: false })?;
                        if mode == "master_reenabled" {
                            control.execute(Request::SetMaintenanceEnabled { enabled: true })?;
                        }
                    }
                    if mode == "disabled" {
                        let _lock = engine.storage.lock()?;
                        disable(&engine.storage, cfg, id)?;
                    }
                    if mode == "rotation_failed" {
                        let mut error = Error::new("private data");
                        error.code = "BACKUP_ROTATION".into();
                        return Err(error);
                    }
                    if matches!(mode, "failed" | "started_and_failed") {
                        return Err(Error::new("private data"));
                    }
                    Ok(())
                },
                |_, _| {
                    steps.borrow_mut().push("start");
                    Ok(())
                },
            );
            let expected: &[&str] = match mode {
                "success" => &["check", "backup", "check", "start"],
                "backup_off" => &["check", "start"],
                "running" => &["check"],
                "started_during_backup" | "started_and_failed" | "failed" | "rotation_failed" => {
                    &["check", "backup", "check"]
                }
                _ => &["check", "backup"],
            };
            assert_eq!(steps.into_inner(), expected);
            match result? {
                Launch::Skipped(outcome) => Ok(outcome),
                Launch::Started(()) => Ok(Outcome::Closed),
            }
        })
        .unwrap();
        let entry = &state.profiles[0];
        if matches!(mode, "started_during_backup" | "started_and_failed") {
            assert_eq!(
                entry.message,
                Outcome::Skipped.describe(config.settings.locale).1
            );
        }
        if matches!(mode, "failed" | "rotation_failed") {
            assert_eq!(entry.status, MaintenanceStatus::Error);
            assert!(entry.message.contains("备份") && !entry.message.contains("private data"));
        } else {
            assert_eq!(entry.status, MaintenanceStatus::Completed);
        }
        assert_eq!(
            entry.next_due_at.is_none(),
            matches!(mode, "disabled" | "master_off")
        );
    }
}

#[test]
fn manual_launch_does_not_invoke_the_scheduled_backup() {
    let temp = tempfile::tempdir().unwrap();
    let (manager, config) = fixture_off(temp.path());
    let result = desktop::launch_with(
        &manager,
        &config.profiles[0].id,
        Manual,
        |_, _| Ok(false),
        |_, _| panic!("scheduled backup"),
        |_, _| Ok(()),
    )
    .unwrap();
    assert!(matches!(result, desktop::Launch::Started(())));
}

#[test]
fn legacy_attempts_have_no_invented_trigger() {
    let former: SessionMaintenanceProfile = serde_json::from_value(json!({
        "id":"old", "status":"completed", "lastAttemptAt":"2026-01-01T00:00:00Z",
        "nextDueAt":null, "message":"done"
    }))
    .unwrap();
    assert_eq!(former.last_trigger, None);
}

#[test]
fn manual_attempt_runs_with_scheduling_disabled() {
    let temp = tempfile::tempdir().unwrap();
    let (engine, config) = fixture_off(temp.path());
    for (index, profile) in config.profiles.iter().enumerate() {
        let id = &profile.id;
        let (send, receive) = std::sync::mpsc::channel();
        let state = run_with(&engine, id, Manual, move |engine, id, trigger| {
            assert_eq!(
                launch_policy(&engine.storage, &engine.storage.read()?, id, trigger)?,
                LaunchPolicy::Direct
            );
            receive.recv_timeout(Duration::from_secs(5)).unwrap();
            Ok(Outcome::Closed)
        })
        .unwrap();
        assert_eq!(state.profiles[index].status, MaintenanceStatus::Running);
        assert_eq!(state.profiles[index].last_trigger, Some(Manual));
        assert!(require_available(&engine.storage, id).is_err());
        send.send(()).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while busy(&engine.storage, id).unwrap() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        let finished = load(&engine.storage, &config).unwrap();
        let entry = &finished.profiles[index];
        assert_eq!(entry.status, MaintenanceStatus::Completed);
        assert_eq!(entry.last_trigger, Some(Manual));
        assert!(
            crate::logging::read(&engine.storage.data)
                .iter()
                .any(|log| log.profile_id.as_ref() == Some(id) && log.message.contains("手动触发"))
        );
        assert!(entry.last_attempt_at.is_some() && entry.next_due_at.is_none());
        assert!(finished.enabled_ids.is_empty());
        assert!(!Path::new(&profile.root).exists());
    }
}

#[test]
fn concurrent_attempt_is_rejected_and_interrupted_lease_is_recovered() {
    let temp = tempfile::tempdir().unwrap();
    let (first, config) = fixture(temp.path());
    let second = engine(&first.storage.data);
    let id = &config.profiles[0].id;
    let mut state = configure(&first.storage, &config, 3, std::slice::from_ref(id)).unwrap();
    let path = lease_path(&first.storage, id);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let lease = File::create_new(path).unwrap();
    assert!(try_lease(&lease).unwrap());
    state.profiles[0].status = MaintenanceStatus::Running;
    state.profiles[0].next_due_at = None;
    save(&first.storage, &state).unwrap();
    assert!(run_with(&second, id, Manual, |_, _, _| panic!("already running")).is_err());
    assert_eq!(
        load(&second.storage, &config).unwrap().profiles[0].status,
        MaintenanceStatus::Running
    );
    assert!(require_available(&second.storage, id).is_err());
    drop(lease);
    let now = Utc::now();
    let recovered = load(&second.storage, &config).unwrap();
    assert_eq!(recovered.profiles[0].status, MaintenanceStatus::Interrupted);
    assert!(recovered.profiles[0].message.contains("中断"));
    let retry: DateTime<Utc> = recovered.profiles[0]
        .next_due_at
        .as_deref()
        .unwrap()
        .parse()
        .unwrap();
    assert!(retry >= now + TimeDelta::hours(1) && retry <= Utc::now() + TimeDelta::hours(1));
    assert_eq!(
        load(&second.storage, &config).unwrap().profiles[0].next_due_at,
        recovered.profiles[0].next_due_at,
        "reloading must preserve the recovery deadline"
    );
    assert!(require_available(&second.storage, id).is_ok());
}

#[test]
fn desktop_outcomes_have_distinct_reasons_and_honest_exit_codes() {
    use MaintenanceStatus::*;
    for (result, status, reason) in [
        (Outcome::Closed, Completed, "5 分钟"),
        (Outcome::Skipped, Completed, "已跳过"),
        (Outcome::TakenOver, TakenOver, "不再自动关闭"),
        (Outcome::Stopped, Completed, "用户提前停止"),
        (Outcome::Exited(Some(0)), Completed, "提前正常退出"),
        (Outcome::Exited(Some(0xc0000005)), Interrupted, "0xC0000005"),
        (Outcome::Exited(None), Interrupted, "无法确认"),
        (Outcome::Changed, Interrupted, "主进程已变化"),
        (Outcome::Unverified, Interrupted, "无法确认主进程"),
        (Outcome::LostMonitor, Interrupted, "无法判断"),
    ] {
        let (actual, message) = result.describe(Default::default());
        assert_eq!(actual, status);
        assert!(message.contains(reason), "{message}");
    }
}

#[test]
fn stale_ui_or_cli_write_never_reenables_a_removed_instance() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let a = cfg.profiles[0].id.clone();
    let b = cfg.profiles[1].id.clone();
    let plan = configure(&engine.storage, &cfg, 3, &[a.clone(), b.clone()]).unwrap();
    let stale = Request::SetSessionMaintenance {
        plan_revision: plan.plan_revision,
        interval_days: 7,
        enabled_ids: plan.enabled_ids,
    };
    engine
        .execute(Request::DisableSessionMaintenance { id: a })
        .unwrap();
    for revision in [None, Some(cfg.revision)] {
        assert_eq!(
            engine
                .execute_checked(stale.clone(), revision)
                .unwrap_err()
                .code,
            "CONFLICT"
        );
    }
    let current = load(&engine.storage, &cfg).unwrap();
    assert_eq!(current.enabled_ids, [b]);
    assert_eq!(current.interval_days, 3);
    assert!(current.profiles[0].next_due_at.is_none());
    set_enabled(&engine.storage, &cfg, false).unwrap();
    assert!(engine.execute(stale).is_err());
    assert!(due_id(&engine).unwrap().is_none());
}

#[test]
fn reenabled_plan_after_failure_uses_the_new_interval_and_ignores_old_attempts() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let id = &cfg.profiles[0].id;
    let ids = std::slice::from_ref(id);
    let mut plan = configure(&engine.storage, &cfg, 3, ids).unwrap();
    plan.profiles[0].next_due_at = Some((Utc::now() - TimeDelta::days(1)).to_rfc3339());
    save(&engine.storage, &plan).unwrap();
    let failed = run_with(&engine, id, Automatic, |_, _, _| Err(Error::new("fixture"))).unwrap();
    assert_eq!(
        failed.profiles[0].deadline_kind,
        Some(DeadlineKind::FailureRetry)
    );
    set_enabled(&engine.storage, &cfg, false).unwrap();
    set_enabled(&engine.storage, &cfg, true).unwrap();
    let now = Utc::now();
    let new = configure(&engine.storage, &cfg, 10, ids).unwrap();
    assert_eq!(new.profiles[0].deadline_kind, Some(DeadlineKind::Fresh));
    let next = new.profiles[0]
        .next_due_at
        .as_ref()
        .unwrap()
        .parse::<DateTime<Utc>>()
        .unwrap();
    assert!(next >= now + TimeDelta::days(10));
}

#[test]
fn recovery_preserves_a_new_deadline_and_interval_edits_preserve_a_recovery_retry() {
    for reenable in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let (engine, cfg) = fixture(dir.path());
        let id = &cfg.profiles[0].id;
        let ids = std::slice::from_ref(id);
        let mut plan = configure(&engine.storage, &cfg, 3, ids).unwrap();
        let file = lease_path(&engine.storage, id);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let lease = File::create_new(file).unwrap();
        assert!(try_lease(&lease).unwrap());
        let entry = &mut plan.profiles[0];
        entry.status = MaintenanceStatus::Running;
        entry.last_attempt_at = Some((Utc::now() - TimeDelta::days(8)).to_rfc3339());
        entry.next_due_at = None;
        entry.deadline_kind = None;
        save(&engine.storage, &plan).unwrap();
        let fresh = if reenable {
            set_enabled(&engine.storage, &cfg, false).unwrap();
            set_enabled(&engine.storage, &cfg, true).unwrap().profiles[0]
                .next_due_at
                .clone()
        } else {
            None
        };
        drop(lease);
        let recovered = load(&engine.storage, &cfg).unwrap();
        let entry = &recovered.profiles[0];
        assert_eq!(entry.status, MaintenanceStatus::Interrupted);
        if reenable {
            assert_eq!(entry.next_due_at, fresh);
            assert_eq!(entry.deadline_kind, Some(DeadlineKind::Fresh));
        } else {
            assert_eq!(entry.deadline_kind, Some(DeadlineKind::RecoveryRetry));
            let edited = configure(&engine.storage, &cfg, 4, ids).unwrap();
            assert_eq!(edited.profiles[0].next_due_at, entry.next_due_at);
        }
        assert!(due_id(&engine).unwrap().is_none());
    }
}

#[test]
fn takeover_during_backup_survives_launch_and_cannot_leak_to_another_run() {
    let dir = tempfile::tempdir().unwrap();
    let (manager, cfg) = fixture(dir.path());
    let id = &cfg.profiles[0].id;
    let mut state = configure(&manager.storage, &cfg, 3, std::slice::from_ref(id)).unwrap();
    state.profiles[0].next_due_at = Some((Utc::now() - TimeDelta::days(1)).to_rfc3339());
    save(&manager.storage, &state).unwrap();
    let controller = manager.clone();
    let finished = run_with(&manager, id, Automatic, move |engine, id, trigger| {
        let launched = desktop::launch_with(
            engine,
            id,
            trigger,
            |_, _| Ok(false),
            |_, _| {
                let state = controller.execute(Request::GetSessionMaintenance)?;
                let attempt = state["profiles"][0]["lastAttemptAt"].as_str().unwrap();
                controller.execute(Request::TakeOverSessionMaintenance {
                    id: id.into(),
                    attempt: attempt.into(),
                })?;
                Ok(())
            },
            |_, _| {
                assert!(!engine.maintenance.begin_close(id));
                assert_eq!(
                    engine.maintenance.action(id),
                    Some(interaction::Action::TakeOver)
                );
                Ok(())
            },
        )?;
        assert!(matches!(launched, desktop::Launch::Started(())));
        Ok(Outcome::TakenOver)
    })
    .unwrap();
    assert_eq!(finished.profiles[0].status, MaintenanceStatus::TakenOver);
    assert_eq!(manager.maintenance.action(id), None);
}

#[test]
fn scheduler_reports_one_error_per_outage_and_resumes_after_repair() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let state = load(&engine.storage, &cfg).unwrap();
    let mut last = None;
    let (send, received) = std::sync::mpsc::channel();
    engine.listen_errors(Arc::new(move |error| send.send(error.code).unwrap()));
    let logged = || {
        crate::logging::read(&engine.storage.data)
            .iter()
            .filter(|l| l.action == "maintenanceScheduler")
            .count()
    };
    for count in 1..=2 {
        std::fs::write(engine.storage.data.join(STATE_FILE), b"{").unwrap();
        for _ in 0..2 {
            assert!(!report_failure(
                &engine,
                &mut last,
                due_id(&engine).map(|id| id.is_some())
            ));
        }
        assert_eq!(logged(), count);
        assert_eq!(received.try_recv().unwrap(), "MAINTENANCE_SCHEDULER");
        assert!(received.try_recv().is_err());
        save(&engine.storage, &state).unwrap();
        assert!(!report_failure(
            &engine,
            &mut last,
            due_id(&engine).map(|id| id.is_some())
        ));
        assert!(last.is_none());
    }
    assert!(!report_failure(
        &engine,
        &mut last,
        Err(Error::new("dispatch failed"))
    ));
    assert_eq!(logged(), 3);
    assert_eq!(received.try_recv().unwrap(), "MAINTENANCE_SCHEDULER");
}

#[test]
fn shortening_a_regular_interval_can_make_it_due_but_rejoining_starts_fresh() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let id = &cfg.profiles[0].id;
    let ids = std::slice::from_ref(id);
    let mut plan = configure(&engine.storage, &cfg, 7, ids).unwrap();
    let now = Utc::now();
    let entry = &mut plan.profiles[0];
    entry.status = MaintenanceStatus::Completed;
    entry.last_attempt_at = Some((now - TimeDelta::days(4)).to_rfc3339());
    entry.next_due_at = Some((now + TimeDelta::days(3)).to_rfc3339());
    entry.deadline_kind = Some(DeadlineKind::Regular);
    save(&engine.storage, &plan).unwrap();
    configure(&engine.storage, &cfg, 3, ids).unwrap();
    assert_eq!(due_id(&engine).unwrap().as_ref(), Some(id));
    disable(&engine.storage, &cfg, id).unwrap();
    configure(&engine.storage, &cfg, 3, ids).unwrap();
    let after = configure(&engine.storage, &cfg, 2, ids).unwrap();
    assert!(due_id(&engine).unwrap().is_none());
    assert_eq!(after.profiles[0].deadline_kind, Some(DeadlineKind::Fresh));
}

#[test]
fn legacy_deadlines_survive_upgrade_then_interval_edit() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let id = &cfg.profiles[0].id;
    let now = Utc::now();
    for (status, old_delay, days, kind) in [
        ("interrupted", 1, 4, DeadlineKind::RecoveryRetry),
        ("error", 72, 10, DeadlineKind::Fresh),
        ("error", 1, 10, DeadlineKind::FailureRetry),
        ("completed", 72, 4, DeadlineKind::Fresh),
    ] {
        let due = (now + TimeDelta::hours(old_delay)).to_rfc3339();
        let old = json!({"enabled":true, "intervalDays":3, "enabledIds":[id],"profiles":[
            {"id":id,"status":status,"lastAttemptAt":(now-TimeDelta::days(8)).to_rfc3339(),
            "nextDueAt":due,"message":"legacy"}]});
        storage::write_json(&engine.storage.data.join(STATE_FILE), &old, None).unwrap();
        let loaded = load(&engine.storage, &cfg).unwrap();
        assert_eq!(loaded.profiles[0].deadline_kind, Some(kind));
        assert_eq!(
            loaded.profiles[0].next_due_at.as_deref(),
            Some(due.as_str())
        );
        let edited = configure(&engine.storage, &cfg, days, std::slice::from_ref(id)).unwrap();
        let next = edited.profiles[0].next_due_at.as_ref().unwrap();
        if kind == DeadlineKind::Fresh {
            assert!(next.parse::<DateTime<Utc>>().unwrap() >= now + TimeDelta::days(days.into()));
        } else {
            assert_eq!(next, &due);
        }
        assert!(due_id(&engine).unwrap().is_none());
    }
}

#[test]
fn rejected_activations_dont_change_control_and_explicit_takeover_is_independent() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let id = &cfg.profiles[0].id;
    let _visit = engine.maintenance.register(id, "test".into());
    let stale = engine.storage.read().unwrap().revision.wrapping_add(1);
    // Both calls must fail the version check before dispatch.
    for req in [
        Request::Focus { id: id.clone() },
        Request::Start { id: id.clone() },
    ] {
        assert_eq!(
            engine.execute_checked(req, Some(stale)).unwrap_err().code,
            "CONFLICT"
        );
        assert_eq!(
            engine.maintenance.action(id),
            Some(interaction::Action::Waiting)
        );
    }
    let _busy = engine.gate.lock().unwrap();
    engine
        .execute(Request::TakeOverSessionMaintenance {
            id: id.clone(),
            attempt: "test".into(),
        })
        .unwrap();
    assert!(!engine.maintenance.begin_close(id));
}

#[test]
fn cancellation_overtakes_save_without_reviving_the_old_selection() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, cfg) = fixture(dir.path());
    let id = &cfg.profiles[0].id;
    let plan = configure(&engine.storage, &cfg, 3, std::slice::from_ref(id)).unwrap();
    let _busy = engine.gate.lock().unwrap();
    engine
        .execute(Request::DisableSessionMaintenance { id: id.clone() })
        .unwrap();
    let err = engine
        .execute(Request::SetSessionMaintenance {
            plan_revision: plan.plan_revision,
            interval_days: 4,
            enabled_ids: plan.enabled_ids,
        })
        .unwrap_err();
    assert_eq!(err.code, "CONFLICT");
    engine
        .execute(Request::SetMaintenanceEnabled { enabled: false })
        .unwrap();
    let current = load(&engine.storage, &cfg).unwrap();
    assert!(!current.enabled && current.enabled_ids.is_empty());
}
