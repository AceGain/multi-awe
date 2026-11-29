use multi_awe_engine::{
    Engine, Request,
    models::{CHATGPT, Profile, ProfileInput, ProxyConfig, Snapshot},
    platform::windows::{installation, paths, process, window},
    profiles,
};
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

struct Instances {
    engine: Arc<Engine>,
    profiles: Vec<Profile>,
    existing: Vec<(u32, String)>,
}

impl Drop for Instances {
    fn drop(&mut self) {
        // A bad attribution must fail this test without stopping a pre-existing instance.
        let Ok(snapshot) = self.engine.refresh() else {
            return;
        };
        if !self.existing_unassigned(&snapshot) {
            return;
        }
        for profile in &self.profiles {
            let _ = self.engine.execute(Request::ForceStop {
                id: profile.id.clone(),
            });
        }
    }
}

impl Instances {
    fn existing_unassigned(&self, snapshot: &Snapshot) -> bool {
        self.existing.iter().all(|(pid, created)| {
            !snapshot.processes.iter().any(|process| {
                process.pid == *pid
                    && process.created_at == *created
                    && process.profile_id.is_some()
            })
        })
    }

    fn wait(&self, ready: impl Fn(&Snapshot) -> bool) -> Snapshot {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let snapshot = self.engine.refresh().unwrap();
            assert!(
                self.existing_unassigned(&snapshot),
                "pre-existing process was claimed"
            );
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

pub fn isolated_lifecycle(app: &str, label: &str, ready: impl Fn(&Snapshot, &Profile) -> bool) {
    let installed = installation::for_app(app).expect("installed desktop application");
    let existing = process::scan()
        .unwrap()
        .into_iter()
        .filter(|p| paths::same(&p.executable, &installed.path) && !p.command.contains("--type="))
        .map(|p| (p.pid, p.created_at))
        .collect();

    // Exercise an ordinary LocalAppData directory like the manager's default profiles.
    // MSIX may treat the Windows temporary directory differently.
    let temp = tempfile::Builder::new()
        .prefix("multi-awe-desktop-test-")
        .tempdir_in(std::env::var_os("LOCALAPPDATA").unwrap())
        .unwrap();
    let host = PathBuf::from(env!("CARGO_BIN_EXE_engine-test-host"));
    let mut fixtures = Instances {
        engine: Engine::new(temp.path().join("manager"), host).unwrap(),
        profiles: Vec::new(),
        existing,
    };
    for suffix in ["A", "B"] {
        let name = format!("{label} Test {suffix}");
        let root = temp.path().join(&name);
        let saved = fixtures
            .engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    app: app.into(),
                    name,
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
    let both_ready = |snapshot: &Snapshot| {
        [a, b].into_iter().all(|profile| {
            pid(snapshot, profile)
                .is_some_and(|pid| window::app_id(pid).is_ok_and(|id| id.ends_with(&profile.id)))
                && ready(snapshot, profile)
        })
    };
    let ready = fixtures.wait(both_ready);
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
    let restarted = fixtures
        .wait(|snapshot| pid(snapshot, a).is_some_and(|pid| pid != a_pid) && both_ready(snapshot));
    assert_eq!(pid(&restarted, b), Some(b_pid));
    fixtures
        .engine
        .execute(Request::Stop { id: a.id.clone() })
        .unwrap();
    let stopped = fixtures.engine.refresh().unwrap();
    assert_eq!(pid(&stopped, a), None);
    assert_eq!(pid(&stopped, b), Some(b_pid));
    fixtures
        .engine
        .execute(Request::Stop { id: b.id.clone() })
        .unwrap();
    assert_eq!(pid(&fixtures.engine.refresh().unwrap(), b), None);
    for (pid, created) in &fixtures.existing {
        assert!(
            profiles::alive(*pid, created),
            "pre-existing desktop instance exited"
        );
    }
}
