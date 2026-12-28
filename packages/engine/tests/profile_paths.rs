//! Path isolation regressions. Fixtures never open apps or use real login data.
#[path = "support/fixture.rs"]
mod fixture;
use multi_awe_engine::{Engine, Request, Storage, models::*, platform::windows::paths, storage};
use std::{fs, path::Path};

fn profile(root: &Path) -> Profile {
    Profile {
        id: uuid::Uuid::new_v4().to_string(),
        created_at: now(),
        input: ProfileInput {
            app: default_app(),
            name: "Path fixture".into(),
            note: String::new(),
            color: "#be185d".into(),
            source: "managed".into(),
            root: root.to_string_lossy().into_owned(),
            proxy: ProxyConfig {
                mode: "direct".into(),
                url: String::new(),
            },
        },
    }
}

#[test]
fn windows_paths_are_consistent_for_new_and_existing_settings() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let mut config = store.read().unwrap();
    assert!(
        config
            .settings
            .default_root
            .ends_with(r"\MultiAWE\Profiles")
    );

    // Simulate a config written by an older build without going through save().
    let base = temp.path().display();
    config.settings.default_root = format!(r"{base}\MultiAWE/Profiles");
    config.settings.default_proxy.mode = "manual".into();
    config.settings.default_proxy.url = "http://127.0.0.1:7890".into();
    config
        .profiles
        .push(profile(&temp.path().join("MultiAWE/Profiles/work")));
    config
        .sources
        .as_mut()
        .unwrap()
        .roots
        .insert(CLAUDE.into(), format!(r"{base}\Apps/Claude"));
    let file = store.data.join("config.json");
    let original = serde_json::to_vec(&config).unwrap();
    fs::write(&file, &original).unwrap();
    let mut loaded = store.read().unwrap();
    assert_eq!(fs::read(&file).unwrap(), original);
    assert_eq!(
        loaded.settings.default_root,
        format!(r"{base}\MultiAWE\Profiles")
    );
    assert_eq!(
        loaded.profiles[0].root,
        format!(r"{base}\MultiAWE\Profiles\work")
    );
    assert_eq!(
        loaded.sources.as_ref().unwrap().roots[CLAUDE],
        format!(r"{base}\Apps\Claude")
    );
    assert_eq!(loaded.settings.default_proxy.url, "http://127.0.0.1:7890");

    loaded.settings.default_root = format!(r"{base}\Custom/Profiles");
    store.save(&mut loaded).unwrap();
    assert_eq!(
        loaded.settings.default_root,
        format!(r"{base}\Custom\Profiles")
    );
    assert_eq!(
        store.read().unwrap().settings.default_root,
        loaded.settings.default_root
    );
}

#[test]
fn rejects_ambiguous_windows_path_components() {
    let temp = tempfile::tempdir().unwrap();
    for suffix in [
        "new./child",
        "new /child",
        "new/../child",
        "new/./child",
        "NUL/child",
        "COM1.log/child",
        "new:stream/child",
    ] {
        assert!(
            paths::real(&temp.path().join(suffix)).is_err(),
            "accepted {suffix}"
        );
    }
    assert!(paths::real(Path::new("//server/share/profile")).is_err());
    assert!(paths::real(&temp.path().join("valid new/child")).is_ok());
}

#[test]
fn dangling_directory_links_are_not_treated_as_unused_paths() {
    let temp = tempfile::tempdir().unwrap();
    let link = temp.path().join("link");
    std::os::windows::fs::symlink_dir(temp.path().join("missing"), &link).unwrap();
    assert!(paths::real(&link).is_err());
    assert!(paths::real(&link.join("child")).is_err());
}

#[test]
fn configuration_operations_reject_relinked_profile_children() {
    let child = "codex-home";
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let mut config = store.read().unwrap();
    let a = profile(&temp.path().join("a"));
    let b = profile(&temp.path().join("b"));
    storage::initialize_root(Path::new(&a.root), false).unwrap();
    storage::initialize_root(Path::new(&b.root), false).unwrap();
    config.profiles = vec![a.clone(), b.clone()];
    store.save(&mut config).unwrap();
    store.save(&mut config).unwrap(); // Also retain a structurally valid backup.
    let replaced = Path::new(&a.root).join(child);
    fs::remove_dir(&replaced).unwrap();
    std::os::windows::fs::symlink_dir(Path::new(&b.root).join(child), &replaced).unwrap();
    assert!(
        storage::validate_config(&config).is_err(),
        "config accepted external child"
    );
    assert!(store.read().is_err(), "read accepted external child");
    assert!(
        store.save(&mut config).is_err(),
        "save accepted external child"
    );
    assert!(store.restore().is_err(), "restore accepted external child");
    let original = fs::read(store.data.join("config.json")).unwrap();
    let engine = Engine::new(store.data.clone(), std::env::current_exe().unwrap()).unwrap();
    for request in [
        Request::Start { id: a.id.clone() },
        Request::ForceStop { id: a.id.clone() },
        Request::Snapshot,
    ] {
        assert!(
            engine.execute(request).is_err(),
            "command accepted invalid config"
        );
    }
    assert_eq!(fs::read(store.data.join("config.json")).unwrap(), original);
}

#[test]
fn configuration_cannot_bypass_manager_directory_reservation() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let mut config = store.read().unwrap();
    config.profiles.push(profile(&store.data.join("profile")));
    let bytes = serde_json::to_vec(&config).unwrap();
    fs::write(store.data.join("config.json"), &bytes).unwrap();
    fs::write(store.data.join("config.backup.json"), &bytes).unwrap();
    assert!(store.read().is_err());
    assert!(store.save(&mut config).is_err());
    assert!(store.restore().is_err());
    assert_eq!(fs::read(store.data.join("config.json")).unwrap(), bytes);
}

#[test]
fn antigravity_protects_source_and_backend_directories() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let mut config = store.read().unwrap();
    let root = temp.path().join("antigravity");
    let mut fixture = profile(&root);
    fixture.input.app = ANTIGRAVITY.into();
    let user = std::path::PathBuf::from(std::env::var_os("USERPROFILE").unwrap());
    let roaming = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap());
    for reserved in [
        user.join(".gemini/antigravity"),
        roaming.join("Antigravity"),
    ] {
        fixture.input.root = reserved.to_string_lossy().into_owned();
        assert!(storage::validate_root(&fixture, &config, &store.data, false).is_err());
    }
    fixture.input.root = root.to_string_lossy().into_owned();
    fs::create_dir_all(root.join("home/.gemini")).unwrap();
    fs::create_dir_all(root.join("desktop-data")).unwrap();
    fs::create_dir_all(temp.path().join("shared")).unwrap();
    std::os::windows::fs::symlink_dir(
        temp.path().join("shared"),
        root.join("home/.gemini/antigravity"),
    )
    .unwrap();
    assert!(storage::validate_root(&fixture, &config, &store.data, false).is_err());

    let mut chatgpt = profile(&root);
    chatgpt.input.source = "default".into();
    chatgpt.input.root.clear();
    fixture.input.source = "default".into();
    fixture.input.root.clear();
    config.profiles = vec![chatgpt, fixture.clone()];
    assert!(storage::validate_config(&config).is_ok());
    fixture.id = uuid::Uuid::new_v4().to_string();
    config.profiles.push(fixture);
    assert!(storage::validate_config(&config).is_err());
}

#[test]
fn default_chatgpt_data_is_reserved_without_registering_default_instance() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let config = store.read().unwrap();
    let local = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    let roaming = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap());
    for root in [
        local.join("Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache"),
        roaming.join("ChatGPT"),
    ] {
        let candidate = profile(&root);
        assert!(
            storage::validate_root(&candidate, &config, &store.data, false).is_err(),
            "accepted {}",
            root.display()
        );
    }
}

#[test]
fn claude_import_uses_desktop_and_claude_directories_and_reserves_source_data() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let config = store.read().unwrap();
    let root = temp.path().join("Claude A");
    let mut candidate = profile(&root);
    candidate.input.app = CLAUDE.into();
    candidate.input.source = "imported".into();
    fs::create_dir_all(root.join("desktop-data")).unwrap();
    fs::create_dir_all(root.join("codex-home")).unwrap();
    assert!(storage::validate_root(&candidate, &config, &store.data, true).is_err());
    fs::create_dir(root.join("claude-config")).unwrap();
    assert!(storage::validate_root(&candidate, &config, &store.data, true).is_ok());
    candidate.input.source = "managed".into();
    let local = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    for reserved in ["Claude-Data", "Packages/Claude_pzs8sxrjxfjjc/LocalCache"] {
        candidate.input.root = local.join(reserved).to_string_lossy().into_owned();
        assert!(storage::validate_root(&candidate, &config, &store.data, false).is_err());
    }
}

#[test]
fn sibling_profiles_remain_valid_and_aliases_are_rejected() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let mut config = store.read().unwrap();
    let a = profile(&temp.path().join("profile"));
    storage::initialize_root(Path::new(&a.root), false).unwrap();
    config.profiles.push(a.clone());
    let sibling = profile(&temp.path().join("profile-other"));
    assert!(storage::validate_root(&sibling, &config, &store.data, false).is_ok());
    let alias = temp.path().join("alias");
    std::os::windows::fs::symlink_dir(&a.root, &alias).unwrap();
    for root in [alias.clone(), alias.join("nested"), temp.path().to_owned()] {
        let b = profile(&root);
        assert!(storage::validate_root(&b, &config, &store.data, false).is_err());
    }
    store.save(&mut config).unwrap();
    assert_eq!(store.read().unwrap().profiles.len(), 1);
}

#[test]
fn inherited_default_profile_paths_are_reserved_before_creating_directories() {
    use std::{io::Write, process::Stdio};
    for key in ["CODEX_HOME", "CODEX_ELECTRON_USER_DATA_PATH"] {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("manager");
        let root = temp.path().join("default-profile");
        let request = Request::SaveProfile {
            profile: profile(&root).input,
            id: None,
        };
        // Set environment only on a fixture subprocess; never mutate the test runner's
        // environment while other tests may be reading default paths.
        let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_engine-test-host"))
            .arg("--data-dir")
            .arg(&data)
            .env(key, &root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&request).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        let result: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(result["ok"], false, "{key}: {result}");
        assert!(
            result["error"]["message"]
                .as_str()
                .unwrap()
                .contains("系统默认资料冲突")
        );
        assert!(!root.exists(), "{key} touched default data");
        assert!(!data.join("config.json").exists());
    }
}

#[test]
fn configuration_rejects_children_aliased_inside_the_same_root() {
    let temp = tempfile::tempdir().unwrap();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let mut config = store.read().unwrap();
    let fixture = profile(&temp.path().join("profile"));
    storage::initialize_root(Path::new(&fixture.root), false).unwrap();
    config.profiles.push(fixture.clone());
    store.save(&mut config).unwrap();
    let replaced = Path::new(&fixture.root).join("codex-home");
    fs::remove_dir(&replaced).unwrap();
    std::os::windows::fs::symlink_dir(Path::new(&fixture.root).join("desktop-data"), &replaced)
        .unwrap();
    assert!(store.read().is_err(), "accepted overlapping children");
}

fn edit_note(profile: &Profile, note: &str) -> Request {
    let mut input = profile.input.clone();
    input.note = note.into();
    Request::SaveProfile {
        profile: input,
        id: Some(profile.id.clone()),
    }
}

#[test]
fn registered_profile_operations_require_the_original_directories() {
    for (app, backend) in [(CHATGPT, "codex-home"), (ANTIGRAVITY, "home")] {
        let temp = fixture::tempdir();
        let engine = Engine::new(
            temp.path().join("manager"),
            temp.path().join("no-helper.exe"),
        )
        .unwrap();
        let root = temp.path().join("original profile");
        let mut fixture = profile(&root);
        fixture.input.app = app.into();
        for child in ["desktop-data", backend] {
            fs::create_dir_all(root.join(child)).unwrap();
        }
        let marker = root.join(backend).join("fixture-marker");
        fs::write(&marker, b"original directory").unwrap();
        let mut config = engine.storage.read().unwrap();
        config.profiles.push(fixture.clone());
        engine.storage.save(&mut config).unwrap();

        let saved = temp.path().join("disconnected");
        for missing in [&root, &root.join("desktop-data"), &root.join(backend)] {
            fs::rename(missing, &saved).unwrap();
            for request in [
                edit_note(&fixture, "edited"),
                Request::OpenFolder {
                    target: "profile".into(),
                    id: Some(fixture.id.clone()),
                },
                Request::Start {
                    id: fixture.id.clone(),
                },
            ] {
                let error = engine.execute(request).unwrap_err();
                assert!(
                    error.message.contains(missing.to_str().unwrap()),
                    "{app}: {error}"
                );
                assert!(
                    error.message.contains("恢复") || error.message.contains("重新连接"),
                    "{app}: {error}"
                );
                assert!(!missing.exists(), "{app} recreated {}", missing.display());
            }
            assert_eq!(engine.storage.read().unwrap().revision, config.revision);
            fs::rename(&saved, missing).unwrap();
        }
        let result = engine.execute(edit_note(&fixture, "reconnected")).unwrap();
        assert_eq!(result["profile"]["note"], "reconnected");
        assert_eq!(fs::read(marker).unwrap(), b"original directory");
    }
}

#[test]
fn an_unavailable_imported_profile_does_not_block_its_sibling() {
    let temp = fixture::tempdir();
    let engine = Engine::new(
        temp.path().join("manager"),
        temp.path().join("no-helper.exe"),
    )
    .unwrap();
    let root = temp.path().join("imported");
    let mut imported = profile(&root);
    imported.input.source = "imported".into();
    let sibling_root = temp.path().join("sibling");
    let mut sibling = profile(&sibling_root);
    sibling.input.name = "Sibling".into();
    storage::initialize_root(&root, false).unwrap();
    storage::initialize_root(&sibling_root, false).unwrap();
    let mut config = engine.storage.read().unwrap();
    config.profiles = vec![imported.clone(), sibling.clone()];
    engine.storage.save(&mut config).unwrap();

    let saved = temp.path().join("offline");
    fs::rename(&root, &saved).unwrap();
    engine
        .execute(edit_note(&sibling, "still available"))
        .unwrap();
    assert_eq!(engine.storage.read().unwrap().profiles.len(), 2);
    assert!(!root.exists());
    let error = engine.execute(edit_note(&imported, "edited")).unwrap_err();
    assert!(error.message.contains(root.to_str().unwrap()), "{error}");
    assert!(!root.exists());

    fs::rename(saved, &root).unwrap();
    engine.execute(edit_note(&imported, "reconnected")).unwrap();
}

#[test]
fn an_unmapped_drive_is_allowed_only_for_already_registered_profiles() {
    let drives = unsafe { windows_sys::Win32::Storage::FileSystem::GetLogicalDrives() };
    assert_ne!(drives, 0);
    let Some(letter) = (b'A'..=b'Z')
        .rev()
        .find(|c| drives & (1 << (c - b'A')) == 0)
    else {
        return; // Every drive letter is in use on this host.
    };
    let absent_drive = std::path::PathBuf::from(format!("{}:\\", char::from(letter)));
    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(
        temp.path().join("manager"),
        temp.path().join("no-helper.exe"),
    )
    .unwrap();
    let mut offline = profile(&absent_drive.join("registered"));
    offline.input.source = "imported".into();
    offline.input.app = ANTIGRAVITY.into();
    let mut sibling = profile(&temp.path().join("sibling"));
    sibling.input.name = "Available".into();
    storage::initialize_root(Path::new(&sibling.root), false).unwrap();
    let mut config = engine.storage.read().unwrap();
    config.profiles = vec![offline.clone(), sibling.clone()];
    engine.storage.save(&mut config).unwrap();
    engine.execute(edit_note(&sibling, "online")).unwrap();
    let error = engine.execute(edit_note(&offline, "offline")).unwrap_err();
    assert!(error.message.contains(&offline.root), "{error}");

    let mut candidate = profile(&absent_drive.join("new"));
    for source in ["managed", "imported"] {
        candidate.input.source = source.into();
        assert!(
            storage::validate_root(&candidate, &config, &engine.storage.data, true).is_err(),
            "accepted {source} on an unmapped drive"
        );
    }
}

#[test]
fn launch_helper_rechecks_directories_after_a_start_request() {
    let temp = fixture::tempdir();
    let store = Storage::new(temp.path().join("manager")).unwrap();
    let root = temp.path().join("profile");
    let fixture = profile(&root);
    storage::initialize_root(&root, false).unwrap();
    let mut config = store.read().unwrap();
    config.profiles.push(fixture.clone());
    store.save(&mut config).unwrap();
    store
        .write_runtime(
            &fixture.id,
            &RuntimeRecord {
                phase: "starting".into(),
                // Even a regression in the directory guard cannot launch an app with this argument.
                proxy: Some("test\0invalid".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let missing = root.join("desktop-data");
    fs::rename(&missing, temp.path().join("offline")).unwrap();
    let result = multi_awe_engine::helpers::dispatch(&[
        "fixture".into(),
        "--isolated-launch".into(),
        "--data-dir".into(),
        store.data.to_str().unwrap().into(),
        "--profile".into(),
        fixture.id.clone(),
    ])
    .unwrap();
    let error = result.unwrap_err();
    assert!(error.message.contains(missing.to_str().unwrap()), "{error}");
    assert_eq!(store.runtime(&fixture.id).error, Some(error.message));
    assert!(!missing.exists());
}
