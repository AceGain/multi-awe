#[path = "support/fixture.rs"]
mod fixture;
use multi_awe_engine::{
    Engine, Request,
    models::*,
    platform::windows::{launcher, paths, process},
    storage,
};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};
pub fn host() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_engine-test-host"))
}
fn draft(root: PathBuf) -> ProfileInput {
    ProfileInput {
        app: default_app(),
        name: "Fixture B".into(),
        note: String::new(),
        color: "#be185d".into(),
        source: "managed".into(),
        root: root.to_string_lossy().into_owned(),
        proxy: ProxyConfig {
            mode: "direct".into(),
            url: String::new(),
        },
    }
}

#[test]
fn resetting_manager_settings_preserves_existing_profiles_and_sources() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("manager");
    let storage = storage::Storage::new(data.clone()).unwrap();
    let engine = Engine::new(data, host()).unwrap();
    let defaults = storage.read().unwrap().settings;
    let mut custom = defaults.clone();
    custom.theme = "dark".into();
    custom.close_behavior = "exit".into();
    custom.default_proxy.mode = "direct".into();
    custom.default_root = temp.path().join("custom").to_string_lossy().into_owned();
    engine
        .execute(Request::SaveSettings { settings: custom })
        .unwrap();
    engine
        .execute(Request::SaveProfile {
            profile: draft(temp.path().join("instance")),
            id: None,
        })
        .unwrap();
    let before = storage.read().unwrap();
    assert_ne!(json!(before.settings), json!(defaults));
    let result = engine.execute(Request::ResetSettings).unwrap();
    let after = storage.read().unwrap();
    assert_eq!(json!(after), result);
    assert_eq!(json!(after.settings), json!(defaults));
    assert_eq!(json!(after.profiles), json!(before.profiles));
    assert_eq!(json!(after.sources), json!(before.sources));
}

#[test]
fn source_profiles_save_and_edit_proxy_settings_for_every_app() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("manager");
    let engine = Engine::new(data.clone(), host()).unwrap();
    for app in PROFILE_APPS {
        let mut profile = ProfileInput {
            app: app.into(),
            name: format!("{app} source"),
            source: "default".into(),
            proxy: ProxyConfig {
                mode: "manual".into(),
                url: "http://127.0.0.1:7890".into(),
            },
            ..draft(PathBuf::new())
        };
        let saved = engine
            .execute(Request::SaveProfile {
                profile: profile.clone(),
                id: None,
            })
            .unwrap();
        let id = saved["profile"]["id"].as_str().unwrap();
        assert_eq!(saved["profile"]["proxy"], json!(profile.proxy));
        assert_eq!(saved["profile"]["root"], "");

        for mode in ["direct", "system"] {
            profile.proxy.mode = mode.into();
            profile.proxy.url.clear();
            let saved = engine
                .execute(Request::SaveProfile {
                    profile: profile.clone(),
                    id: Some(id.into()),
                })
                .unwrap();
            assert_eq!(saved["profile"]["root"], "");
            let persisted = storage::Storage::new(data.clone()).unwrap().read().unwrap();
            assert_eq!(
                persisted
                    .profiles
                    .iter()
                    .find(|p| p.id == id)
                    .unwrap()
                    .proxy,
                profile.proxy
            );
        }
    }
}

#[test]
fn legacy_mixed_config_preserves_chatgpt_and_ignores_removed_profiles() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("manager");
    let engine = Engine::new(data.clone(), host()).unwrap();
    let chatgpt_root = temp.path().join("chatgpt");
    engine
        .execute(Request::SaveProfile {
            profile: draft(chatgpt_root.clone()),
            id: None,
        })
        .unwrap();
    let saved = engine
        .execute(Request::SaveProfile {
            profile: ProfileInput {
                name: "ChatGPT default".into(),
                source: "default".into(),
                ..draft(PathBuf::new())
            },
            id: None,
        })
        .unwrap();
    let expected = saved["config"].clone();
    let chatgpt_marker = chatgpt_root.join("codex-home/keep.txt");
    std::fs::write(&chatgpt_marker, "chatgpt data").unwrap();

    let root = temp.path().join("retired");
    let desktop = root.join("desktop");
    std::fs::create_dir_all(&desktop).unwrap();
    let retired_marker = desktop.join("keep.txt");
    std::fs::write(&retired_marker, "retired data").unwrap();
    let retired = Profile {
        id: uuid::Uuid::new_v4().to_string(),
        created_at: now(),
        input: ProfileInput {
            app: "opencode".into(),
            name: "Retired profile".into(),
            source: "imported".into(),
            ..draft(root)
        },
    };
    let mut mixed = expected.clone();
    let profiles = mixed["profiles"].as_array_mut().unwrap();
    profiles[0].as_object_mut().unwrap().remove("app");
    profiles.insert(1, json!(retired));
    let config_file = data.join("config.json");
    let backup_file = data.join("config.backup.json");
    let mixed_bytes = serde_json::to_vec(&mixed).unwrap();
    std::fs::write(&config_file, &mixed_bytes).unwrap();
    std::fs::write(&backup_file, &mixed_bytes).unwrap();

    let bootstrap = engine.execute(Request::Bootstrap).unwrap();
    assert_eq!(bootstrap["config"], expected);
    assert_eq!(std::fs::read(&config_file).unwrap(), mixed_bytes);
    for app in ["opencode", "unknown"] {
        assert!(
            engine
                .execute(Request::SaveProfile {
                    profile: ProfileInput {
                        app: app.into(),
                        ..retired.input.clone()
                    },
                    id: None,
                })
                .is_err()
        );
    }
    assert!(engine.execute(Request::Start { id: retired.id }).is_err());
    std::fs::write(&config_file, "{bad").unwrap();
    let restored = engine.execute(Request::Restore).unwrap();
    assert_eq!(restored["config"], expected);
    assert_eq!(
        engine.execute(Request::Bootstrap).unwrap()["config"],
        expected
    );
    assert_eq!(std::fs::read(&backup_file).unwrap(), mixed_bytes);
    assert_eq!(
        std::fs::read_to_string(chatgpt_marker).unwrap(),
        "chatgpt data"
    );
    assert_eq!(
        std::fs::read_to_string(retired_marker).unwrap(),
        "retired data"
    );
}
#[test]
fn instance_order_persists_and_requires_every_current_id_once() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("manager");
    let engine = Engine::new(data.clone(), host()).unwrap();
    for (name, source, root) in [
        ("ChatGPT default", "default", PathBuf::new()),
        (
            "ChatGPT independent",
            "managed",
            temp.path().join("independent"),
        ),
    ] {
        engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    name: name.into(),
                    source: source.into(),
                    ..draft(root)
                },
                id: None,
            })
            .unwrap();
    }
    let mut config = engine.storage.read().unwrap();
    let first = config.profiles[0].id.clone();
    let second = config.profiles[1].id.clone();
    let config_file = data.join("config.json");
    let before = std::fs::read(&config_file).unwrap();
    for ids in [
        vec![first.clone()],
        vec![first.clone(), first.clone()],
        vec![first.clone(), uuid::Uuid::new_v4().to_string()],
        vec![first.clone(), second.clone(), first.clone()],
    ] {
        assert!(engine.execute(Request::ReorderProfiles { ids }).is_err());
    }
    let unchanged = engine
        .execute(Request::ReorderProfiles {
            ids: vec![first.clone(), second.clone()],
        })
        .unwrap();
    assert_eq!(unchanged, json!(config));
    assert_eq!(std::fs::read(config_file).unwrap(), before);

    let reordered = engine
        .execute(Request::ReorderProfiles {
            ids: vec![second, first],
        })
        .unwrap();
    config.profiles.reverse();
    config.revision += 1;
    assert_eq!(reordered, json!(config));
    let reopened = Engine::new(data, host()).unwrap();
    assert_eq!(
        reopened.execute(Request::Bootstrap).unwrap()["config"],
        reordered
    );
}
#[test]
fn config_paths_and_recovery() {
    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(temp.path().join("manager"), host()).unwrap();
    let mut profile = draft(temp.path().join("profiles/b"));
    let saved = engine
        .execute(Request::SaveProfile {
            profile: profile.clone(),
            id: None,
        })
        .unwrap();
    profile.root = saved["profile"]["root"].as_str().unwrap().into();
    let id = saved["profile"]["id"].as_str().unwrap();
    assert!(temp.path().join("profiles/b/desktop-data").is_dir());
    assert!(
        engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    name: "Duplicate".into(),
                    ..profile.clone()
                },
                id: None
            })
            .is_err()
    );
    assert!(
        engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    name: "Nested".into(),
                    root: temp
                        .path()
                        .join("profiles/b/nested")
                        .to_string_lossy()
                        .into_owned(),
                    ..profile.clone()
                },
                id: None
            })
            .is_err()
    );
    let alias = temp.path().join("alias");
    std::os::windows::fs::symlink_dir(temp.path().join("profiles/b"), &alias).unwrap();
    assert!(
        engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    name: "Alias".into(),
                    root: alias.to_string_lossy().into_owned(),
                    ..profile.clone()
                },
                id: None
            })
            .is_err()
    );
    assert!(
        engine
            .execute(Request::SaveProfile {
                profile: draft(temp.path().join("moved")),
                id: Some(id.into())
            })
            .is_err()
    );
    engine
        .execute(Request::SaveProfile {
            profile: ProfileInput {
                name: "Renamed".into(),
                ..profile.clone()
            },
            id: Some(id.into()),
        })
        .unwrap();
    let config_before = std::fs::read(engine.storage.data.join("config.json")).unwrap();
    engine.execute(Request::Bootstrap).unwrap();
    assert_eq!(
        config_before,
        std::fs::read(engine.storage.data.join("config.json")).unwrap()
    );
    std::fs::write(engine.storage.data.join("config.json"), "{bad").unwrap();
    let error = engine.execute(Request::Bootstrap).unwrap_err();
    assert_eq!(error.code, "CONFIG_CORRUPT");
    assert!(error.backup_available);
    let restored = engine.execute(Request::Restore).unwrap();
    assert_eq!(restored["config"]["profiles"][0]["id"], id);
    assert!(
        std::fs::read_dir(&engine.storage.data)
            .unwrap()
            .flatten()
            .any(|p| p
                .file_name()
                .to_string_lossy()
                .starts_with("config.corrupt-"))
    );
    engine
        .execute(Request::RemoveProfile { id: id.into() })
        .unwrap();
    assert!(temp.path().join("profiles/b/desktop-data").is_dir());
    assert!(!paths::overlap(
        &temp.path().join("b"),
        &temp.path().join("bb")
    ));
    assert!(paths::same(
        "C:\\Program Files\\ChatGPT\\app/ChatGPT.exe",
        "c:\\Program Files\\ChatGPT\\app\\ChatGPT.exe"
    ));
    assert!(!paths::same(
        "C:\\ChatGPT\\app\\ChatGPT.exe",
        "C:\\Other\\ChatGPT.exe"
    ));
}
#[test]
fn proxy_and_id_validation() {
    for url in [
        "http://u:secret@localhost:7890",
        "socks5://localhost:7890",
        "http://localhost:7890/path",
        "bad",
    ] {
        assert!(
            multi_awe_engine::proxy::validate(&ProxyConfig {
                mode: "manual".into(),
                url: url.into()
            })
            .is_err()
        );
    }
    assert!(
        multi_awe_engine::proxy::validate(&ProxyConfig {
            mode: "manual".into(),
            url: "http://127.0.0.1:7890".into()
        })
        .is_ok()
    );
    assert!(!process::same_creation(
        "2026-11-13T01:00:00Z",
        "2026-11-13T01:00:01Z"
    ));
    let mut input = draft(PathBuf::from("C:\\Profiles"));
    input.color = "#fff".into();
    assert!(storage::validate_profile(&input).is_err());
}
#[test]
fn process_ownership_and_termination() {
    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(temp.path().join("manager"), host()).unwrap();
    let mut profile = draft(temp.path().join("profiles/b"));
    let value = engine
        .execute(Request::SaveProfile {
            profile: profile.clone(),
            id: None,
        })
        .unwrap();
    profile.root = value["profile"]["root"].as_str().unwrap().into();
    let id = value["profile"]["id"].as_str().unwrap().to_string();
    let fixtures = temp.path().join("fixtures");
    std::fs::create_dir(&fixtures).unwrap();
    for name in ["ChatGPT.exe", "codex.exe"] {
        std::fs::copy(host(), fixtures.join(name)).unwrap();
    }
    let pidfile = temp.path().join("codex.pid");
    let mut main = launcher::hidden(&fixtures.join("ChatGPT.exe"))
        .arg(format!("--user-data-dir={}\\desktop-data", profile.root))
        .arg(format!("--pid-file={}", pidfile.display()))
        .spawn()
        .unwrap();
    let mut sentinel = launcher::hidden(&fixtures.join("codex.exe"))
        .spawn()
        .unwrap();
    struct Cleanup(Vec<u32>);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for pid in &self.0 {
                if let Ok(items) = process::scan()
                    && let Some(p) = items.iter().find(|p| p.pid == *pid)
                {
                    let _ = process::terminate(*pid, &p.created_at);
                }
            }
        }
    }
    let mut cleanup = Cleanup(vec![main.id(), sentinel.id()]);
    for _ in 0..30 {
        if pidfile.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let child: u32 = std::fs::read_to_string(pidfile).unwrap().parse().unwrap();
    cleanup.0.push(child);
    let snapshot = engine.refresh().unwrap();
    let own: Vec<_> = snapshot
        .processes
        .iter()
        .filter(|p| p.profile_id.as_deref() == Some(&id))
        .collect();
    assert!(own.iter().any(|p| p.pid == main.id() && p.role == "main"));
    assert!(own.iter().any(|p| p.pid == child && p.role == "codex"));
    assert!(!own.iter().any(|p| p.pid == sentinel.id()));
    std::fs::write(
        PathBuf::from(&profile.root).join("codex-home/config.toml"),
        "cli_auth_credentials_store = \"file\"\n",
    )
    .unwrap();
    for scope in ["login", "instance"] {
        let package = temp.path().join(format!("running-{scope}.mawemig"));
        let request = serde_json::from_value(json!({
            "action": "exportInstance",
            "id": id,
            "path": package,
            "password": "synthetic-test-password",
            "scope": scope,
        }))
        .unwrap();
        let error = engine.execute(request).unwrap_err();
        assert_eq!(error.message_key, Some("migration.stopToExport"));
        assert_eq!(error.message, "请先停止实例，再导出迁移包。");
        assert!(!package.exists());
    }
    assert!(
        engine
            .execute(Request::RemoveProfile { id: id.clone() })
            .is_err()
    );
    let before = own
        .iter()
        .find(|p| p.pid == main.id())
        .unwrap()
        .created_at
        .clone();
    assert!(process::terminate(main.id(), "2026-01-01T00:00:00Z").is_err());
    assert!(multi_awe_engine::profiles::alive(main.id(), &before));
    // A headless fixture cannot close gracefully; restart must not silently force-kill it.
    assert!(engine.execute(Request::Restart { id: id.clone() }).is_err());
    assert!(multi_awe_engine::profiles::alive(main.id(), &before));
    assert!(process::terminate(0, &before).is_err());
    let mut record = engine.storage.runtime(&id);
    record.phase = "stopping".into();
    record.requested_at = "2020-01-01T00:00:00Z".into();
    engine.storage.write_runtime(&id, &record).unwrap();
    let timed_out = engine.refresh().unwrap();
    assert_eq!(timed_out.profiles[0].state, "running");
    assert!(
        timed_out.profiles[0]
            .error
            .as_deref()
            .unwrap()
            .contains("停止超时")
    );
    engine.execute(Request::Stop { id: id.clone() }).unwrap();
    main.wait().unwrap();
    assert!(sentinel.try_wait().unwrap().is_none());
    assert!(!process::scan().unwrap().iter().any(|p| p.pid == child));
    let after = engine.refresh().unwrap();
    assert_eq!(after.profiles[0].state, "stopped");
    engine.execute(Request::RemoveProfile { id }).unwrap();
}

#[test]
fn termination_waits_for_exit_without_hiding_access_denied() {
    use multi_awe_engine::platform::windows::ffi::{OwnedHandle, wide};
    use std::{ffi::c_void, os::windows::io::AsRawHandle};
    use windows_sys::Win32::{
        Security::{
            AdjustTokenPrivileges, ImpersonateSelf, LookupPrivilegeValueW, RevertToSelf,
            SE_DEBUG_NAME, SecurityImpersonation, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES,
        },
        System::Threading::{GetCurrentThread, OpenThreadToken},
    };
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            text: *const u16,
            revision: u32,
            descriptor: *mut *mut c_void,
            size: *mut u32,
        ) -> i32;
        fn SetKernelObjectSecurity(
            handle: *mut c_void,
            info: u32,
            descriptor: *const c_void,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }
    struct ChildGuard(std::process::Child);
    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let exe = temp.path().join("codex.exe");
    std::fs::copy(host(), &exe).unwrap();
    let gate = temp.path().join("exit-now");
    let mut child = ChildGuard(
        launcher::hidden(&exe)
            .arg(format!("--exit-when={}", gate.display()))
            .spawn()
            .unwrap(),
    );
    let pid = child.0.id();
    let created =
        unsafe { process::created_at(process::ticks(child.0.as_raw_handle()).unwrap().0) };
    // Elevated Windows runners can bypass the fixture's DACL via SeDebugPrivilege.
    // Disable it on a copy of our own token for this test thread only.
    struct RestoreThreadToken;
    impl Drop for RestoreThreadToken {
        fn drop(&mut self) {
            assert_ne!(unsafe { RevertToSelf() }, 0);
        }
    }
    assert_ne!(unsafe { ImpersonateSelf(SecurityImpersonation) }, 0);
    let _restore = RestoreThreadToken;
    unsafe {
        use std::ptr::{null, null_mut};
        let mut token = OwnedHandle(null_mut());
        assert_ne!(
            OpenThreadToken(GetCurrentThread(), TOKEN_ADJUST_PRIVILEGES, 1, &mut token.0),
            0
        );
        let mut disable = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            ..Default::default()
        };
        assert_ne!(
            LookupPrivilegeValueW(null(), SE_DEBUG_NAME, &mut disable.Privileges[0].Luid),
            0
        );
        // A standard user's token may already lack this privilege.
        assert_ne!(
            AdjustTokenPrivileges(token.0, 0, &disable, 0, null_mut(), null_mut()),
            0
        );
    }
    // This DACL belongs only to the disposable fixture. Keep our original full-access child
    // handle for cleanup, but deny new PROCESS_TERMINATE handles while permitting observation.
    unsafe {
        let mut descriptor = std::ptr::null_mut();
        assert_ne!(
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide("D:(D;;0x1;;;WD)(A;;0x1ffffe;;;WD)").as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut()
            ),
            0
        );
        let applied = SetKernelObjectSecurity(child.0.as_raw_handle(), 4, descriptor);
        LocalFree(descriptor);
        assert_ne!(applied, 0);
        let query = OwnedHandle(multi_awe_engine::platform::windows::ffi::OpenProcess(
            0x1000 | 0x100000,
            0,
            pid,
        ));
        assert!(!query.0.is_null());
        let denied = OwnedHandle(multi_awe_engine::platform::windows::ffi::OpenProcess(
            1, 0, pid,
        ));
        assert!(
            denied.0.is_null(),
            "fixture must deny termination permission"
        );
        assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(5));
    }
    let error = process::terminate(pid, &created).unwrap_err();
    assert!(
        error.message.contains("os error 5"),
        "genuine denial must remain an error: {error}"
    );
    assert!(
        child.0.try_wait().unwrap().is_none(),
        "permission error must not claim process exit"
    );
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        std::fs::write(gate, b"exit").unwrap();
    });
    process::terminate(pid, &created).expect("concurrent exit must resolve access-denied error");
    release.join().unwrap();
    assert!(
        child.0.try_wait().unwrap().is_some(),
        "success requires confirmed exit"
    );
    process::terminate(pid, &created).expect("already exited fixture is idempotent");
}

#[test]
fn concurrent_termination_is_idempotent() {
    use std::{
        os::windows::io::AsRawHandle,
        sync::{Arc, Barrier},
    };
    let temp = tempfile::tempdir().unwrap();
    let exe = temp.path().join("codex.exe");
    std::fs::copy(host(), &exe).unwrap();
    for _ in 0..16 {
        let mut child = launcher::hidden(&exe).spawn().unwrap();
        let pid = child.id();
        let created =
            unsafe { process::created_at(process::ticks(child.as_raw_handle()).unwrap().0) };
        let barrier = Arc::new(Barrier::new(3));
        let callers: Vec<_> = (0..2)
            .map(|_| {
                let barrier = barrier.clone();
                let created = created.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    process::terminate(pid, &created)
                })
            })
            .collect();
        barrier.wait();
        let results: Vec<_> = callers.into_iter().map(|c| c.join().unwrap()).collect();
        let _ = child.kill();
        let _ = child.wait();
        assert!(
            results.iter().all(Result::is_ok),
            "concurrent termination failed: {results:?}"
        );
    }
}
#[test]
fn separate_process_protocol() {
    let temp = tempfile::tempdir().unwrap();
    let mut child = Command::new(host())
        .arg("--data-dir")
        .arg(temp.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(json!({"action":"bootstrap"}).to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["data"]["config"]["version"], 1);
}

#[test]
fn fresh_snapshot_failure_log_and_helper_path_guard() {
    let temp = fixture::tempdir();
    let engine = Engine::new(temp.path().join("manager"), host()).unwrap();
    let first = engine.execute(Request::Snapshot).unwrap();
    std::thread::sleep(Duration::from_millis(15));
    let second = engine.execute(Request::Snapshot).unwrap();
    assert_ne!(
        first["sampledAt"], second["sampledAt"],
        "manual refresh must sample again"
    );
    let id = uuid::Uuid::new_v4().to_string();
    let error = engine
        .execute(Request::RemoveProfile { id: id.clone() })
        .unwrap_err();
    let logs = multi_awe_engine::logging::read(&engine.storage.data);
    assert!(logs.iter().any(|entry| entry.action == "removeProfile"
        && entry.profile_id.as_deref() == Some(&id)
        && entry.message == error.message));
    assert!(
        engine
            .storage
            .write_runtime("../../outside", &RuntimeRecord::default())
            .is_err()
    );
    let args = vec![
        "host".into(),
        "--package-launch".into(),
        "--data-dir".into(),
        engine.storage.data.to_string_lossy().into_owned(),
        "--profile".into(),
        "../../outside".into(),
    ];
    assert!(multi_awe_engine::helpers::dispatch(&args).unwrap().is_err());
    assert!(!temp.path().join("outside.json").exists());
    // Importing and editing existing credentials must leave their bytes intact.
    let root = temp.path().join("imported");
    std::fs::create_dir_all(root.join("desktop-data")).unwrap();
    std::fs::create_dir_all(root.join("codex-home")).unwrap();
    let credential = root.join("codex-home/auth.json");
    let settings = root.join("codex-home/config.toml");
    std::fs::write(&credential, b"fixture credential marker").unwrap();
    std::fs::write(&settings, b"fixture custom configuration\n").unwrap();
    let input = ProfileInput {
        source: "imported".into(),
        ..draft(root)
    };
    let saved = engine
        .execute(Request::SaveProfile {
            profile: input.clone(),
            id: None,
        })
        .unwrap();
    let id = saved["profile"]["id"].as_str().unwrap().to_owned();
    engine
        .execute(Request::SaveProfile {
            profile: ProfileInput {
                name: "Edited".into(),
                ..input
            },
            id: Some(id.clone()),
        })
        .unwrap();
    engine.execute(Request::RemoveProfile { id }).unwrap();
    assert_eq!(
        std::fs::read(credential).unwrap(),
        b"fixture credential marker"
    );
    assert_eq!(
        std::fs::read(settings).unwrap(),
        b"fixture custom configuration\n"
    );
    let root = temp.path().join("imported-without-config");
    std::fs::create_dir_all(root.join("desktop-data")).unwrap();
    std::fs::create_dir_all(root.join("codex-home")).unwrap();
    let path = root.join("codex-home/config.toml");
    engine
        .execute(Request::SaveProfile {
            profile: ProfileInput {
                source: "imported".into(),
                ..draft(root)
            },
            id: None,
        })
        .unwrap();
    assert!(
        !path.exists(),
        "import must preserve the default credential store when config is absent"
    );
}

#[test]
fn imported_subdirectories_must_be_distinct() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("imported");
    std::fs::create_dir_all(root.join("desktop-data")).unwrap();
    std::os::windows::fs::symlink_dir(root.join("desktop-data"), root.join("codex-home")).unwrap();
    let engine = Engine::new(temp.path().join("manager"), host()).unwrap();
    assert!(
        engine
            .execute(Request::SaveProfile {
                profile: ProfileInput {
                    source: "imported".into(),
                    ..draft(root)
                },
                id: None
            })
            .is_err()
    );
}

#[test]
fn installer_releases_and_restores_only_matching_appearance_helpers() {
    use std::os::windows::io::AsRawHandle;

    let temp = fixture::tempdir();
    let setup_executable = host();
    let copy = |name: &str| {
        let file = temp.path().join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::copy(&setup_executable, &file).unwrap();
        file
    };
    let old = copy("old install/multi-awe.exe");
    let new = copy("new install/multi-awe.exe");
    let different_install = copy("unrelated install/multi-awe.exe");
    let fixture = copy("codex.exe");
    let data = temp.path().join("manager data");
    let unrelated_data = temp.path().join("other data");
    for dir in [&data, &unrelated_data] {
        std::fs::create_dir(dir).unwrap();
    }

    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for p in process::scan().unwrap_or_default() {
                if paths::overlap(&self.0, PathBuf::from(&p.executable).as_path()) {
                    let _ = process::terminate(p.pid, &p.created_at);
                }
            }
        }
    }
    let _cleanup = Cleanup(temp.path().to_owned());
    let mut app = launcher::hidden(&fixture).spawn().unwrap();
    let created = unsafe { process::created_at(process::ticks(app.as_raw_handle()).unwrap().0) };
    let launch = |exe, dir, id: &str| {
        launcher::appearance(exe, dir, id, app.id(), &created).unwrap();
    };
    let find_helper = |exe: &std::path::Path, id: &str| {
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        loop {
            if let Some(p) = process::scan().unwrap().into_iter().find(|p| {
                paths::same(&p.executable, &exe.to_string_lossy())
                    && multi_awe_engine::parse_windows_args(&p.command)
                        .windows(2)
                        .any(|pair| pair == ["--profile", id])
            }) {
                return p;
            }
            assert!(std::time::Instant::now() < deadline, "helper did not start");
            std::thread::sleep(Duration::from_millis(100));
        }
    };
    let uid = || uuid::Uuid::new_v4().to_string();
    let unrelated_path_id = uid();
    let unrelated_data_id = uid();
    launch(&different_install, &data, &unrelated_path_id);
    launch(&old, &unrelated_data, &unrelated_data_id);
    let unrelated = [
        find_helper(&different_install, &unrelated_path_id),
        find_helper(&old, &unrelated_data_id),
    ];
    for completed in [true, false] {
        let id = uid();
        launch(&old, &data, &id);
        let original = find_helper(&old, &id);
        let mut installer = launcher::hidden(&fixture).spawn().unwrap();
        let mut worker = launcher::hidden(&setup_executable)
            .arg("--appearance-upgrade-worker")
            .args([&data, &old, &new])
            .arg(installer.id().to_string())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut ready = [0];
        std::io::Read::read_exact(worker.stdout.as_mut().unwrap(), &mut ready).unwrap();
        assert_eq!(ready, [1]);
        assert!(!multi_awe_engine::profiles::alive(
            original.pid,
            &original.created_at
        ));
        for p in &unrelated {
            assert!(multi_awe_engine::profiles::alive(p.pid, &p.created_at));
        }
        let restored = if completed {
            assert!(
                launcher::hidden(&setup_executable)
                    .arg("--appearance-upgrade-finish")
                    .arg(&data)
                    .status()
                    .unwrap()
                    .success()
            );
            let restored = find_helper(&new, &id);
            installer.kill().unwrap();
            restored
        } else {
            installer.kill().unwrap();
            find_helper(&old, &id)
        };
        installer.wait().unwrap();
        assert!(worker.wait().unwrap().success());
        assert_ne!(restored.created_at, original.created_at);
        assert!(multi_awe_engine::profiles::alive(app.id(), &created));
        process::terminate(restored.pid, &restored.created_at).unwrap();
    }
    assert!(app.try_wait().unwrap().is_none());
}

#[test]
fn owned_appearance_helper_recovers_without_restarting_the_instance() {
    let temp = tempfile::tempdir().unwrap();
    let fixtures = temp.path().join("appearance-fixtures");
    std::fs::create_dir(&fixtures).unwrap();
    for name in ["ChatGPT.exe", "codex.exe"] {
        std::fs::copy(host(), fixtures.join(name)).unwrap();
    }
    let data = temp.path().join("manager");
    let engine = Engine::new(data.clone(), host()).unwrap();
    let value = engine
        .execute(Request::SaveProfile {
            profile: draft(temp.path().join("profile")),
            id: None,
        })
        .unwrap();
    let id = value["profile"]["id"].as_str().unwrap().to_string();
    let root = value["profile"]["root"].as_str().unwrap();
    struct Cleanup {
        fixtures: PathBuf,
        id: String,
    }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for p in process::scan().unwrap_or_default() {
                let fixture = ["ChatGPT.exe", "codex.exe"].iter().any(|name| {
                    paths::same(&p.executable, &self.fixtures.join(name).to_string_lossy())
                });
                let helper = paths::same(&p.executable, &host().to_string_lossy())
                    && p.command.contains("--appearance-helper")
                    && multi_awe_engine::parse_windows_args(&p.command)
                        .windows(2)
                        .any(|a| a == ["--profile", self.id.as_str()]);
                if fixture || helper {
                    let _ = process::terminate(p.pid, &p.created_at);
                }
            }
        }
    }
    let _cleanup = Cleanup {
        fixtures: fixtures.clone(),
        id: id.clone(),
    };
    let mut main = launcher::hidden(&fixtures.join("ChatGPT.exe"))
        .arg(format!("--user-data-dir={root}\\desktop-data"))
        .spawn()
        .unwrap();
    let snapshot = engine.refresh().unwrap();
    assert_eq!(snapshot.profiles[0].main_pid, Some(main.id()));
    assert!(
        !snapshot
            .processes
            .iter()
            .any(|p| p.profile_id.as_deref() == Some(&id) && p.role == "helper"),
        "Observed instances must not be taken over"
    );
    let mut record = engine.storage.runtime(&id);
    record.appearance_owned = true;
    engine.storage.write_runtime(&id, &record).unwrap();
    let starting = engine.refresh().unwrap();
    assert!(
        starting.profiles[0].appearance_error.is_none(),
        "Do not report a missing helper while it is starting"
    );
    let find_helper = |engine: &Engine| {
        for _ in 0..50 {
            let snapshot = engine.refresh().unwrap();
            assert_eq!(snapshot.profiles[0].main_pid, Some(main.id()));
            if let Some(helper) = snapshot
                .processes
                .iter()
                .find(|p| p.profile_id.as_deref() == Some(&id) && p.role == "helper")
            {
                return helper.clone();
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        panic!("Appearance helper did not recover");
    };
    let first = find_helper(&engine);
    for _ in 0..3 {
        let snapshot = engine.refresh().unwrap();
        assert_eq!(
            snapshot
                .processes
                .iter()
                .filter(|p| p.profile_id.as_deref() == Some(&id) && p.role == "helper")
                .count(),
            1
        );
    }
    process::terminate(first.pid, &first.created_at).unwrap();
    let second = find_helper(&engine);
    assert_ne!(first.pid, second.pid);
    process::terminate(second.pid, &second.created_at).unwrap();
    drop(engine);
    let reopened = Engine::new(data, host()).unwrap();
    let third = find_helper(&reopened);
    assert_ne!(second.pid, third.pid);
    assert!(
        main.try_wait().unwrap().is_none(),
        "Recovery must not restart or stop the instance"
    );
}

#[test]
fn stale_ui_or_cli_write_never_overwrites_a_newer_revision() {
    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(
        temp.path().join("manager"),
        std::env::current_exe().unwrap(),
    )
    .unwrap();
    let initial = engine.storage.read().unwrap();
    let mut newer = initial.settings.clone();
    newer.theme = "dark".into();
    engine
        .execute_checked(
            Request::SaveSettings { settings: newer },
            Some(initial.revision),
        )
        .unwrap();
    let err = engine
        .execute_checked(
            Request::SaveSettings {
                settings: initial.settings,
            },
            Some(initial.revision),
        )
        .unwrap_err();
    assert_eq!(err.code, "CONFLICT");
    let persisted = engine.storage.read().unwrap();
    assert_eq!(persisted.settings.theme, "dark");
    assert_eq!(persisted.revision, initial.revision + 1);
}
