//! Path isolation regressions. Fixtures never open apps or use real login data.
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
