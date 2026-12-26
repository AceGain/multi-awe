use multi_awe_engine::{models::ANTIGRAVITY, platform::windows::installation};
use std::path::Path;

#[path = "support/desktop_pair.rs"]
mod desktop_pair;

#[test]
#[ignore = "Requires Antigravity for Windows and launches two temporary local instances"]
fn isolated_desktop_and_language_server_lifecycle() {
    let installed = installation::for_app(ANTIGRAVITY).expect("installed standalone Antigravity");
    assert_ne!(installed.version, "unknown");
    desktop_pair::isolated_lifecycle(ANTIGRAVITY, "Antigravity", |snapshot, profile| {
        let root = Path::new(&profile.root);
        snapshot.processes.iter().any(|process| {
            process.profile_id.as_deref() == Some(&profile.id)
                && process.name.eq_ignore_ascii_case("language_server.exe")
        }) && root.join("desktop-data/app_storage.json").is_file()
            && root
                .join("home/.gemini/antigravity/conversation_summaries.db")
                .is_file()
    });
}

#[test]
#[ignore = "Requires Antigravity for Windows; wakes only a fresh isolated test profile"]
fn maintenance_closes_only_its_own_launch() {
    use multi_awe_engine::{Engine, Request, models::ProfileInput};
    use std::{
        path::PathBuf,
        sync::Arc,
        time::{Duration, Instant},
    };

    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(
        temp.path().join("manager"),
        PathBuf::from(env!("CARGO_BIN_EXE_engine-test-host")),
    )
    .unwrap();
    let root = temp.path().join("offline test account");
    let input: ProfileInput = serde_json::from_value(serde_json::json!({
        "app": ANTIGRAVITY, "name":"Maintenance test", "note":"", "color":"#2c58d6",
        "source":"managed", "root":root, "proxy":{"mode":"direct","url":""}
    }))
    .unwrap();
    let saved = engine
        .execute(Request::SaveProfile {
            profile: input,
            id: None,
        })
        .unwrap();
    let id = saved["profile"]["id"].as_str().unwrap();
    struct Cleanup<'a>(&'a Arc<Engine>, &'a str);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = self.0.execute(Request::ForceStop { id: self.1.into() });
        }
    }
    let _cleanup = Cleanup(&engine, id);
    let run = |expected: &str| {
        engine
            .execute(Request::RunSessionMaintenance { id: id.into() })
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(390);
        loop {
            let result = engine.execute(Request::GetSessionMaintenance).unwrap();
            let record = result["profiles"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .unwrap();
            if record["status"] != "running" {
                assert_eq!(record["status"], expected, "{record}");
                break;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(500));
        }
    };
    let identity = || {
        let snapshot = engine.refresh().unwrap();
        let main = snapshot
            .processes
            .iter()
            .find(|p| p.profile_id.as_deref() == Some(id) && p.role == "main")
            .unwrap();
        assert!(
            main.command
                .contains(&root.join("desktop-data").to_string_lossy().into_owned())
        );
        (main.pid, main.created_at.clone())
    };

    let start = Instant::now();
    run("completed");
    assert!(start.elapsed() >= Duration::from_secs(300));
    assert!(
        !engine
            .refresh()
            .unwrap()
            .processes
            .iter()
            .any(|p| p.profile_id.as_deref() == Some(id) && p.role == "main")
    );
    engine.execute(Request::Start { id: id.into() }).unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    while !engine
        .refresh()
        .unwrap()
        .profiles
        .iter()
        .any(|p| p.id == id && p.state == "running")
    {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(350));
    }
    let initial = identity();
    let requested_at = engine.storage.runtime(id).requested_at;
    run("completed");
    assert_eq!(identity(), initial);
    assert_eq!(engine.storage.runtime(id).requested_at, requested_at);
}
