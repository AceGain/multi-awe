use super::*;
use crate::{Request, models::CLAUDE};
use serde_json::json;
use std::path::Path;

fn engine(data: &Path) -> Arc<Engine> {
    Engine::new(data.to_owned(), std::env::current_exe().unwrap()).unwrap()
}

fn fixture(temp: &Path) -> (Arc<Engine>, Config) {
    let engine = engine(&temp.join("manager"));
    let mut config = engine.storage.read().unwrap();
    for app in [CHATGPT, ANTIGRAVITY, CLAUDE] {
        config.profiles.push(
            serde_json::from_value(json!({
                "app":app, "name":app, "note":"", "color":"#345678", "source":"managed",
                // A missing isolated root makes any refresh attempt fail before a client is spawned.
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
    let (first, config) = fixture(temp.path());
    let gpt = config.profiles[0].id.clone();
    let ag = config.profiles[1].id.clone();
    let wanted = vec![gpt.clone(), ag.clone()];
    let initial = load(&first.storage, &config).unwrap();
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
    let state = configure(&first.storage, &config, 5, &wanted).unwrap();
    for ids in [
        vec![gpt.clone(), gpt.clone()],
        vec![config.profiles[2].id.clone()],
        vec!["removed".into()],
    ] {
        assert!(configure(&first.storage, &config, 7, &ids).is_err());
    }
    for days in [0, 31] {
        assert!(configure(&first.storage, &config, days, &wanted).is_err());
    }
    let data = first.storage.data.clone();
    drop(first);
    let reopened = engine(&data);
    let saved = load(&reopened.storage, &reopened.storage.read().unwrap()).unwrap();
    assert_eq!(saved.enabled_ids, wanted);
    assert_eq!(saved.interval_days, 5);
    assert_eq!(saved.profiles[0].next_due_at, state.profiles[0].next_due_at);
    assert_eq!(due_id(&reopened).unwrap(), None);
    let changed = configure(&reopened.storage, &config, 1, &[ag]).unwrap();
    assert!(changed.profiles[0].next_due_at.is_none());
    assert!(changed.profiles[1].next_due_at < saved.profiles[1].next_due_at);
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
    let attempted = run(&engine, id, true).unwrap();
    assert_eq!(attempted.profiles[0].status, MaintenanceStatus::Error);
    let retry: DateTime<Utc> = attempted.profiles[0]
        .next_due_at
        .as_deref()
        .unwrap()
        .parse()
        .unwrap();
    assert!(retry >= now + TimeDelta::hours(1) && retry <= Utc::now() + TimeDelta::hours(1));
    assert_eq!(due_id(&engine).unwrap(), None);
    let skipped = run(&engine, id, true).unwrap();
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
        state.profiles[0].next_due_at = next_attempt(status, 3, now);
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
        next_attempt(MaintenanceStatus::Awakened, 3, now),
        Some((now + TimeDelta::days(3)).to_rfc3339())
    );
}

#[test]
fn manual_attempt_runs_with_scheduling_disabled() {
    let temp = tempfile::tempdir().unwrap();
    let (engine, config) = fixture(temp.path());
    let state = engine
        .execute(Request::RunSessionMaintenance {
            id: config.profiles[0].id.clone(),
        })
        .unwrap();
    assert_eq!(state["profiles"][0]["status"], "error");
    assert!(state["profiles"][0]["lastAttemptAt"].is_string());
    assert!(state["profiles"][0]["nextDueAt"].is_null());
    assert_eq!(state["enabledIds"], json!([]));
    assert!(!Path::new(&config.profiles[0].root).exists());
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
    assert!(run(&second, id, false).is_err());
    assert_eq!(
        load(&second.storage, &config).unwrap().profiles[0].status,
        MaintenanceStatus::Running
    );
    assert!(require_available(&second.storage, id).is_err());
    drop(lease);
    let now = Utc::now();
    let recovered = load(&second.storage, &config).unwrap();
    assert_eq!(recovered.profiles[0].status, MaintenanceStatus::Error);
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
