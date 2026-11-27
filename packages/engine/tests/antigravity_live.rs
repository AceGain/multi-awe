use multi_awe_engine::{
    Engine, Request,
    models::{ANTIGRAVITY, CHATGPT, Profile, ProfileInput, ProxyConfig, Snapshot},
    platform::windows::{installation, window},
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

struct Instances {
    engine: Arc<Engine>,
    profiles: Vec<Profile>,
}

impl Drop for Instances {
    fn drop(&mut self) {
        for profile in &self.profiles {
            let _ = self.engine.execute(Request::ForceStop {
                id: profile.id.clone(),
            });
        }
    }
}

impl Instances {
    fn wait(&self, ready: impl Fn(&Snapshot) -> bool) -> Snapshot {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let snapshot = self.engine.refresh().unwrap();
            assert!(
                snapshot
                    .profiles
                    .iter()
                    .all(|profile| profile.state != "error"),
                "{:?}",
                snapshot.profiles
            );
            if ready(&snapshot) {
                return snapshot;
            }
            assert!(Instant::now() < deadline, "{:?}", snapshot.profiles);
            std::thread::sleep(Duration::from_millis(250));
        }
    }
}

#[test]
#[ignore = "Requires Antigravity for Windows and launches two temporary local instances"]
fn isolated_desktop_and_language_server_lifecycle() {
    let installed = installation::for_app(ANTIGRAVITY).expect("installed standalone Antigravity");
    assert_ne!(installed.version, "unknown");

    let temp = tempfile::tempdir().unwrap();
    let host = PathBuf::from(env!("CARGO_BIN_EXE_engine-test-host"));
    let mut fixtures = Instances {
        engine: Engine::new(temp.path().join("manager"), host).unwrap(),
        profiles: Vec::new(),
    };
    for name in ["Antigravity Test A", "Antigravity Test B"] {
        let root = temp.path().join(name);
        let saved = fixtures
            .engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    app: ANTIGRAVITY.into(),
                    name: name.into(),
                    note: String::new(),
                    color: "#2c58d6".into(),
                    source: "managed".into(),
                    root: root.to_string_lossy().into_owned(),
                    proxy: ProxyConfig {
                        mode: "direct".into(),
                        url: String::new(),
                    },
                },
                id: None,
            })
            .unwrap();
        fixtures
            .profiles
            .push(serde_json::from_value(saved["profile"].clone()).unwrap());
    }
    let [a, b] = fixtures.profiles.as_slice() else {
        unreachable!()
    };
    for profile in [a, b] {
        fixtures
            .engine
            .execute(Request::Start {
                id: profile.id.clone(),
            })
            .unwrap();
    }
    let pid = |snapshot: &Snapshot, profile: &Profile| {
        snapshot
            .profiles
            .iter()
            .find(|state| state.id == profile.id)
            .unwrap()
            .main_pid
    };
    let ready = fixtures.wait(|snapshot| {
        [a, b].into_iter().all(|profile| {
            let root = Path::new(&profile.root);
            let backend = snapshot.processes.iter().any(|process| {
                process.profile_id.as_deref() == Some(&profile.id)
                    && process.name.eq_ignore_ascii_case("language_server.exe")
            });
            pid(snapshot, profile)
                .is_some_and(|pid| window::app_id(pid).is_ok_and(|id| id.ends_with(&profile.id)))
                && backend
                && root.join("desktop-data/app_storage.json").is_file()
                && root
                    .join("home/.gemini/antigravity/conversation_summaries.db")
                    .is_file()
        })
    });
    let (a_pid, b_pid) = (pid(&ready, a).unwrap(), pid(&ready, b).unwrap());
    assert_ne!(a_pid, b_pid);
    assert!(installation::for_app(CHATGPT).is_none_or(|chatgpt| chatgpt.path != installed.path));
    fixtures
        .engine
        .execute(Request::Focus { id: a.id.clone() })
        .unwrap();
    fixtures
        .engine
        .execute(Request::Restart { id: a.id.clone() })
        .unwrap();
    let restarted = fixtures.wait(|snapshot| pid(snapshot, a).is_some_and(|pid| pid != a_pid));
    assert_eq!(pid(&restarted, b), Some(b_pid));
    fixtures
        .engine
        .execute(Request::Stop { id: a.id.clone() })
        .unwrap();
    let stopped = fixtures.engine.refresh().unwrap();
    assert_eq!(pid(&stopped, a), None);
    assert_eq!(pid(&stopped, b), Some(b_pid));
}
