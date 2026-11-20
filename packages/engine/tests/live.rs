use multi_awe_engine::{
    Engine, Request,
    models::*,
    platform::windows::{installation, process, window},
    profiles,
};
use std::{
    io::Write,
    path::PathBuf,
    time::{Duration, Instant},
};
fn wait(
    engine: &Engine,
    id: &str,
    predicate: impl Fn(&Snapshot, &ProfileRuntime) -> bool,
) -> Snapshot {
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        let snapshot = engine.refresh().unwrap();
        let state = snapshot.profiles.iter().find(|p| p.id == id).unwrap();
        assert_ne!(state.state, "error", "{:?}", state.error);
        if predicate(&snapshot, state) {
            return snapshot;
        }
        assert!(Instant::now() < deadline, "timed out: {state:?}");
        std::thread::sleep(Duration::from_millis(400));
    }
}
#[test]
#[ignore = "Starts and stops a new isolated real ChatGPT instance; never restarts existing instances"]
fn real_msix_launch_and_preservation() {
    let installation = installation::detect().expect("installed ChatGPT");
    let baseline = process::scan()
        .unwrap()
        .into_iter()
        .filter(|p| p.name.eq_ignore_ascii_case("ChatGPT.exe") && !p.command.contains("--type="))
        .map(|p| (p.pid, p.created_at))
        .collect::<Vec<_>>();
    let data_before = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap()
        .join("com.acegain.multigpt/config.json");
    let config_before = std::fs::read(&data_before).ok();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .unwrap()
        .join(".local-tests")
        .join(format!("rust-live-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let host = PathBuf::from(env!("CARGO_BIN_EXE_engine-test-host"));
    let engine = Engine::new(root.join("manager with spaces"), host.clone()).unwrap();
    let saved = engine
        .execute(Request::SaveProfile {
            profile: ProfileInput {
                app: default_app(),
                name: "Rust Live Verification".into(),
                note: String::new(),
                color: "#be185d".into(),
                source: "managed".into(),
                root: root
                    .join("profile with spaces 中文")
                    .to_string_lossy()
                    .into_owned(),
                proxy: ProxyConfig {
                    mode: "system".into(),
                    url: String::new(),
                },
            },
            id: None,
        })
        .unwrap();
    let profile: Profile = serde_json::from_value(saved["profile"].clone()).unwrap();
    let id = profile.id.clone();
    let origin = engine
        .execute(Request::SaveProfile {
            profile: ProfileInput {
                name: "Rust Live Origin".into(),
                source: "default".into(),
                root: String::new(),
                ..profile.input.clone()
            },
            id: None,
        })
        .unwrap();
    let origin_id = origin["profile"]["id"].as_str().unwrap();
    let before_launch = engine.refresh().unwrap();
    let origin_before = before_launch
        .profiles
        .iter()
        .find(|state| state.id == origin_id)
        .unwrap();
    let assert_origin_unchanged = |snapshot: &Snapshot| {
        let origin = snapshot
            .profiles
            .iter()
            .find(|state| state.id == origin_id)
            .unwrap();
        assert_eq!(
            (origin.main_pid, &origin.started_at),
            (origin_before.main_pid, &origin_before.started_at),
            "an isolated ChatGPT launch changed the source instance"
        );
    };
    struct Cleanup(std::sync::Arc<Engine>, String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = self.0.execute(Request::ForceStop { id: self.1.clone() });
        }
    }
    let _cleanup = Cleanup(engine.clone(), id.clone());
    let marker = PathBuf::from(&profile.root).join("codex-home/.rust-migration-marker");
    std::fs::write(&marker, b"preserve").unwrap();
    // The initiating process exits before we inspect the app, matching manager-exit behavior.
    // Use a file so descendants inheriting stdout cannot keep the reply pipe open.
    let response = root.join("start-result.json");
    let mut initiator = multi_awe_engine::platform::windows::launcher::hidden(&host)
        .arg("--data-dir")
        .arg(&engine.storage.data)
        .stdin(std::process::Stdio::piped())
        .stdout(std::fs::File::create(&response).unwrap())
        .spawn()
        .unwrap();
    initiator
        .stdin
        .take()
        .unwrap()
        .write_all(
            serde_json::to_string(&Request::Start { id: id.clone() })
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
    assert!(initiator.wait().unwrap().success());
    let reply: serde_json::Value =
        serde_json::from_slice(&std::fs::read(response).unwrap()).unwrap();
    assert_eq!(reply["ok"], true, "{reply}");
    let first = wait(&engine, &id, |s, p| {
        assert_origin_unchanged(s);
        p.state == "running"
            && p.visible
            && s.processes
                .iter()
                .any(|p| p.profile_id.as_deref() == Some(&id) && p.role == "codex")
    });
    let runtime = &first.profiles[0];
    let pid = runtime.main_pid.unwrap();
    assert_package_family(pid, &installation.family);
    let backend = first
        .processes
        .iter()
        .find(|p| p.profile_id.as_deref() == Some(&id) && p.role == "codex")
        .unwrap();
    let app_env = process::environment(pid).unwrap();
    let codex_env = process::environment(backend.pid).unwrap();
    assert_eq!(
        app_env.get("CODEX_HOME"),
        Some(
            &PathBuf::from(&profile.root)
                .join("codex-home")
                .to_string_lossy()
                .into_owned()
        )
    );
    assert_eq!(
        app_env.get("CODEX_ELECTRON_USER_DATA_PATH"),
        Some(
            &PathBuf::from(&profile.root)
                .join("desktop-data")
                .to_string_lossy()
                .into_owned()
        )
    );
    assert_eq!(codex_env.get("CODEX_HOME"), app_env.get("CODEX_HOME"));
    assert_eq!(codex_env.get("HTTPS_PROXY"), runtime.proxy.as_ref());
    if runtime.proxy.is_some() {
        assert_eq!(
            codex_env.get("NO_PROXY").map(String::as_str),
            Some("localhost,127.0.0.1,::1")
        );
    }
    engine.execute(Request::Start { id: id.clone() }).unwrap();
    assert_eq!(engine.refresh().unwrap().profiles[0].main_pid, Some(pid));
    assert!(
        window::control(pid, true) > 0,
        "no isolated ChatGPT window to close"
    );
    wait(&engine, &id, |_, p| p.main_pid == Some(pid) && !p.visible);
    engine.execute(Request::Focus { id: id.clone() }).unwrap();
    wait(&engine, &id, |snapshot, p| {
        assert_origin_unchanged(snapshot);
        p.main_pid == Some(pid) && p.visible
    });
    assert!(profiles::alive(backend.pid, &backend.created_at));
    let deadline = Instant::now() + Duration::from_secs(12);
    while window::app_id(pid).unwrap_or_default() != format!("Local.MultiGPT.{id}") {
        assert!(Instant::now() < deadline, "appearance helper not applied");
        std::thread::sleep(Duration::from_millis(300));
    }
    let mut changed = profile.input.clone();
    changed.name = "Rust Live Renamed".into();
    changed.color = "#b45309".into();
    engine
        .execute(Request::SaveProfile {
            profile: changed,
            id: Some(id.clone()),
        })
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let title = window::title(pid).unwrap_or_default();
        if title == "Rust Live Renamed"
            || (title.starts_with("[Rust Live Renamed] ") && title != "[Rust Live Renamed] ChatGPT")
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "unexpected window title: {title}"
        );
        std::thread::sleep(Duration::from_millis(300));
    }
    assert_eq!(window::app_id(pid).unwrap(), format!("Local.MultiGPT.{id}"));
    let stopped = engine.execute(Request::Stop { id: id.clone() }).unwrap();
    assert_eq!(stopped["message"], "实例已停止。");
    assert_eq!(engine.refresh().unwrap().profiles[0].state, "stopped");
    assert!(!profiles::alive(backend.pid, &backend.created_at));
    engine.execute(Request::Restart { id: id.clone() }).unwrap();
    let reopened = wait(&engine, &id, |snapshot, p| {
        assert_origin_unchanged(snapshot);
        p.state == "running" && p.visible
    });
    assert_ne!(reopened.profiles[0].main_pid, Some(pid));
    let reopened_pid = reopened.profiles[0].main_pid.unwrap();
    assert_package_family(reopened_pid, &installation.family);
    let deadline = Instant::now() + Duration::from_secs(12);
    while window::app_id(reopened_pid).unwrap_or_default() != format!("Local.MultiGPT.{id}") {
        assert!(
            Instant::now() < deadline,
            "reopened instance lost taskbar identity"
        );
        std::thread::sleep(Duration::from_millis(300));
    }
    assert_eq!(std::fs::read(&marker).unwrap(), b"preserve");
    engine
        .execute(Request::ForceStop { id: id.clone() })
        .unwrap();
    wait(&engine, &id, |_, p| p.state == "stopped");
    for (pid, created) in baseline {
        assert!(
            profiles::alive(pid, &created),
            "existing ChatGPT instance was affected"
        );
    }
    assert_eq!(std::fs::read(data_before).ok(), config_before);
    std::fs::write(root.join("passed.json"),serde_json::to_vec_pretty(&serde_json::json!({"installation":installation.version,"isolatedLaunch":true,"codexAttribution":true,"proxyInherited":true,"stableTaskbarIdentity":true,"liveAppearance":true,"reopenedDataPreserved":true,"existingInstancesUnaffected":true})).unwrap()).unwrap();
    println!("Evidence: {}", root.display());
}

fn assert_package_family(pid: u32, expected: &str) {
    use multi_awe_engine::platform::windows::ffi::OwnedHandle;
    use windows_sys::Win32::{
        Storage::Packaging::Appx::{GetPackageFamilyName, PACKAGE_FAMILY_NAME_MAX_LENGTH},
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };

    let process = OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
    let mut name = [0u16; PACKAGE_FAMILY_NAME_MAX_LENGTH as usize + 1];
    let mut length = name.len() as u32;
    let status = unsafe { GetPackageFamilyName(process.0, &mut length, name.as_mut_ptr()) };
    assert_eq!(
        status, 0,
        "ChatGPT updater requires a packaged main process"
    );
    assert_eq!(
        String::from_utf16(&name[..length as usize - 1]).unwrap(),
        expected
    );
}

#[test]
#[ignore = "Starts two fresh isolated OpenCode desktops; preserves existing application processes"]
fn real_opencode_two_instances() {
    let installation = installation::detect_opencode().expect("installed Electron OpenCode");
    installation::check_opencode_isolation(&installation).unwrap();
    let baseline: Vec<_> = process::scan()
        .unwrap()
        .into_iter()
        .filter(|p| {
            [
                "opencode.exe",
                "opencode-cli.exe",
                "chatgpt.exe",
                "codex.exe",
            ]
            .contains(&p.name.to_lowercase().as_str())
        })
        .map(|p| (p.pid, p.created_at))
        .collect();
    let config_path = PathBuf::from(std::env::var_os("APPDATA").unwrap())
        .join("com.acegain.multigpt/config.json");
    let config_before = std::fs::read(&config_path).ok();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .unwrap()
        .join(".local-tests")
        .join(format!("opencode-live-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let engine = Engine::new(
        root.join("manager"),
        PathBuf::from(env!("CARGO_BIN_EXE_engine-test-host")),
    )
    .unwrap();
    struct Cleanup(std::sync::Arc<Engine>, Vec<String>);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for id in &self.1 {
                let _ = self.0.execute(Request::ForceStop { id: id.clone() });
            }
        }
    }
    let mut cleanup = Cleanup(engine.clone(), Vec::new());
    let mut saved = Vec::new();
    for label in ["One", "Two"] {
        let result = engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    app: "opencode".into(),
                    name: format!("OpenCode Live {label}"),
                    note: String::new(),
                    color: "#be185d".into(),
                    source: "managed".into(),
                    root: root
                        .join(format!("profile {label} 中文"))
                        .to_string_lossy()
                        .into_owned(),
                    proxy: ProxyConfig {
                        mode: "direct".into(),
                        url: String::new(),
                    },
                },
                id: None,
            })
            .unwrap();
        let profile: Profile = serde_json::from_value(result["profile"].clone()).unwrap();
        cleanup.1.push(profile.id.clone());
        engine
            .execute(Request::Start {
                id: profile.id.clone(),
            })
            .unwrap();
        saved.push(profile);
    }
    let first = &saved[0];
    let second = &saved[1];
    for p in &saved {
        wait(&engine, &p.id, |s, state| {
            state.state == "running"
                && state.visible
                && s.processes.iter().any(|x| {
                    x.profile_id.as_deref() == Some(&p.id)
                        && x.name.eq_ignore_ascii_case("opencode-cli.exe")
                })
        });
    }
    let snapshot = engine.refresh().unwrap();
    let pid = |id: &str| {
        snapshot
            .profiles
            .iter()
            .find(|p| p.id == id)
            .unwrap()
            .main_pid
            .unwrap()
    };
    let first_pid = pid(&first.id);
    let second_pid = pid(&second.id);
    assert_ne!(first_pid, second_pid);
    let mut service_endpoints = Vec::new();
    for p in &saved {
        let deadline = Instant::now() + Duration::from_secs(60);
        let service_path = PathBuf::from(&p.root).join(".local/state/opencode/service.json");
        let service: serde_json::Value = loop {
            if let Ok(bytes) = std::fs::read(&service_path)
                && let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes)
                && v["pid"].as_u64().is_some()
            {
                break v;
            }
            assert!(
                Instant::now() < deadline,
                "isolated backend registration not created"
            );
            std::thread::sleep(Duration::from_millis(400));
        };
        let app_env = process::environment(pid(&p.id)).unwrap();
        assert_eq!(app_env.get("OPENCODE_DESKTOP_TEST_ROOT"), Some(&p.root));
        let backend_pid = service["pid"].as_u64().unwrap() as u32;
        let backend_env = process::environment(backend_pid).unwrap();
        for (key, dir) in [
            ("XDG_DATA_HOME", "data"),
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_CACHE_HOME", "cache"),
        ] {
            assert_eq!(
                backend_env.get(key),
                Some(
                    &PathBuf::from(&p.root)
                        .join(dir)
                        .to_string_lossy()
                        .into_owned()
                )
            );
        }
        assert!(
            snapshot
                .processes
                .iter()
                .any(|x| x.pid == backend_pid && x.profile_id.as_deref() == Some(&p.id)),
            "backend ownership"
        );
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let log_root = PathBuf::from(&p.root).join("desktop/logs");
            let connected = std::fs::read_dir(&log_root)
                .into_iter()
                .flatten()
                .flatten()
                .any(|entry| {
                    std::fs::read_to_string(entry.path().join("main.log")).is_ok_and(|log| {
                        log.contains("v2 CLI background service ready")
                            && log.contains(service["url"].as_str().unwrap())
                    })
                });
            if connected {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "desktop did not connect to its own isolated backend"
            );
            std::thread::sleep(Duration::from_millis(300));
        }
        service_endpoints.push(service["url"].clone());
        std::fs::write(
            PathBuf::from(&p.root).join("config/preservation-marker"),
            b"preserve",
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(12);
        while window::app_id(pid(&p.id)).unwrap_or_default() != format!("Local.MultiGPT.{}", p.id) {
            assert!(Instant::now() < deadline, "window identity not applied");
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    assert_ne!(service_endpoints[0], service_endpoints[1]);
    engine
        .execute(Request::Start {
            id: first.id.clone(),
        })
        .unwrap();
    assert_eq!(
        engine
            .refresh()
            .unwrap()
            .profiles
            .iter()
            .find(|p| p.id == first.id)
            .unwrap()
            .main_pid,
        Some(first_pid)
    );
    assert!(
        window::control(first_pid, true) > 0,
        "no isolated OpenCode window to close"
    );
    let background = wait(&engine, &first.id, |_, p| {
        p.main_pid.is_none() && p.state == "unknown"
    });
    let backend = background
        .processes
        .iter()
        .find(|p| {
            p.profile_id.as_deref() == Some(&first.id)
                && p.name.eq_ignore_ascii_case("opencode-cli.exe")
        })
        .unwrap();
    engine
        .execute(Request::Focus {
            id: first.id.clone(),
        })
        .unwrap();
    let reopened = wait(&engine, &first.id, |_, p| p.state == "running" && p.visible);
    assert!(reopened.processes.iter().any(|p| {
        p.pid == backend.pid
            && p.created_at == backend.created_at
            && p.profile_id.as_deref() == Some(&first.id)
    }));
    assert_eq!(
        reopened
            .profiles
            .iter()
            .find(|p| p.id == second.id)
            .unwrap()
            .main_pid,
        Some(second_pid)
    );
    engine
        .execute(Request::Stop {
            id: first.id.clone(),
        })
        .unwrap();
    engine
        .execute(Request::ForceStop {
            id: first.id.clone(),
        })
        .unwrap();
    wait(&engine, &first.id, |_, p| p.state == "stopped");
    assert!(profiles::alive(
        second_pid,
        &snapshot
            .profiles
            .iter()
            .find(|p| p.id == second.id)
            .unwrap()
            .started_at
            .clone()
            .unwrap()
    ));
    engine
        .execute(Request::Start {
            id: first.id.clone(),
        })
        .unwrap();
    let reopened = wait(&engine, &first.id, |_, p| p.state == "running" && p.visible);
    assert_ne!(
        reopened
            .profiles
            .iter()
            .find(|p| p.id == first.id)
            .unwrap()
            .main_pid,
        Some(first_pid)
    );
    assert_eq!(
        std::fs::read(PathBuf::from(&first.root).join("config/preservation-marker")).unwrap(),
        b"preserve"
    );
    engine
        .execute(Request::Restart {
            id: first.id.clone(),
        })
        .unwrap();
    wait(&engine, &first.id, |_, p| p.state == "running" && p.visible);
    for p in &saved {
        engine
            .execute(Request::ForceStop { id: p.id.clone() })
            .unwrap();
        wait(&engine, &p.id, |_, state| state.state == "stopped");
    }
    // Baseline helper processes may exit naturally; main application processes must survive.
    for (pid, created) in baseline {
        assert!(
            profiles::alive(pid, &created),
            "pre-existing application process {pid} exited"
        );
    }
    assert_eq!(std::fs::read(config_path).ok(), config_before);
    std::fs::write(root.join("passed.json"), serde_json::to_vec_pretty(&serde_json::json!({
        "installation": installation.version, "twoVisibleInstances": true, "separateBackendEndpoints": true,
        "xdgIsolation": true, "backendAttribution": true, "desktopConnectedToOwnBackend": true, "stableWindowIdentity": true,
        "duplicateStartFocused": true, "stopDoesNotAffectOtherInstance": true,
        "restartPreservesData": true, "restartActionPassed": true, "existingProcessesPreserved": true, "managerConfigPreserved": true
    })).unwrap()).unwrap();
    println!("Evidence: {}", root.display());
}
