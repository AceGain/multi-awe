use super::*;
use crate::{
    Request,
    migration::ImportDestination,
    models::{ProfileInput, ProxyConfig},
};
use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt, sync::Arc};

const ACCOUNT: &str = "6ad81281-fb05-483b-a162-962c17c34fd4";
const OTHER_ACCOUNT: &str = "18e88df9-f4ea-4eb9-8a34-997606c2c799";

fn password() -> Password {
    serde_json::from_value(serde_json::json!("synthetic-migration-password")).unwrap()
}

fn engine(base: &Path) -> Arc<Engine> {
    Engine::new(base.join("manager"), std::env::current_exe().unwrap()).unwrap()
}

fn profile(engine: &Arc<Engine>, root: &Path, name: &str, account: &str, value: &str) -> Profile {
    let saved = engine
        .execute(Request::SaveProfile {
            id: None,
            profile: ProfileInput {
                app: CLAUDE.into(),
                name: name.into(),
                note: format!("{name} note"),
                color: "#123456".into(),
                source: "managed".into(),
                root: root.to_string_lossy().into_owned(),
                proxy: ProxyConfig {
                    mode: "direct".into(),
                    url: String::new(),
                },
            },
        })
        .unwrap();
    let profile: Profile = serde_json::from_value(saved["profile"].clone()).unwrap();
    let login = Login {
        app: CLAUDE.into(),
        bytes: super::claude::fixture(account, value),
    };
    restore(
        &login,
        &root.join("desktop-data"),
        &root.join("claude-config"),
    )
    .unwrap()
    .commit();
    profile
}

fn export(engine: &Arc<Engine>, profile: &Profile, file: &Path, scope: ExportScope) {
    engine
        .execute(Request::ExportInstance {
            id: profile.id.clone(),
            path: file.to_string_lossy().into_owned(),
            password: password(),
            scope,
        })
        .unwrap();
    assert!(fs::read(file).unwrap().starts_with(MAGIC));
}

fn import_request(file: &Path, target: &Path, name: &str, scope: ImportScope) -> Request {
    Request::ImportInstance {
        path: file.to_string_lossy().into_owned(),
        destination: ImportDestination {
            app: Some(CLAUDE.into()),
            root: target.to_string_lossy().into_owned(),
            name: name.into(),
            ..Default::default()
        },
        password: password(),
        scope,
    }
}

fn snapshot(profile: &Profile) -> Zeroizing<Vec<u8>> {
    let (desktop, backend) = directories(profile, None).unwrap();
    capture(CLAUDE, &desktop, &backend).unwrap()
}

#[test]
fn engine_round_trips_login_and_full_bundles_and_selects_only_credentials() {
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(temp.path());
    let source_root = temp.path().join("source");
    let source = profile(
        &engine,
        &source_root,
        "Source",
        ACCOUNT,
        "synthetic-session",
    );
    fs::write(
        source_root.join("desktop-data/history.json"),
        b"source history",
    )
    .unwrap();
    fs::write(
        source_root.join("claude-config/project.json"),
        b"source project",
    )
    .unwrap();
    let expected = snapshot(&source);

    for (label, export_scope, import_scope, has_data) in [
        ("login", ExportScope::Login, ImportScope::Package, false),
        ("full", ExportScope::Instance, ImportScope::Package, true),
        (
            "full-login",
            ExportScope::Instance,
            ImportScope::Login,
            false,
        ),
    ] {
        let package = temp.path().join(format!("{label}.mawemig"));
        export(&engine, &source, &package, export_scope);
        let target = temp.path().join(format!("target-{label}"));
        let result = engine
            .execute(import_request(&package, &target, label, import_scope))
            .unwrap();
        let imported: Profile = serde_json::from_value(result["profile"].clone()).unwrap();
        assert_ne!(imported.id, source.id);
        assert_eq!(*snapshot(&imported), *expected);
        assert_eq!(target.join("desktop-data/history.json").exists(), has_data);
        assert_eq!(target.join("claude-config/project.json").exists(), has_data);
        if has_data {
            assert_eq!(
                fs::read(target.join("desktop-data/history.json")).unwrap(),
                b"source history"
            );
            assert_eq!(imported.note, source.note);
            assert_eq!(imported.color, source.color);
        } else {
            assert!(imported.note.is_empty());
        }
    }
}

#[test]
fn engine_updates_the_same_account_and_preserves_target_data_and_metadata() {
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(temp.path());
    let source_root = temp.path().join("source");
    let source = profile(
        &engine,
        &source_root,
        "Source",
        ACCOUNT,
        "synthetic-new-session",
    );
    fs::write(
        source_root.join("desktop-data/history.json"),
        b"incoming history",
    )
    .unwrap();
    let package = temp.path().join("full.mawemig");
    export(&engine, &source, &package, ExportScope::Instance);

    let target_root = temp.path().join("target");
    let target = profile(
        &engine,
        &target_root,
        "Target",
        ACCOUNT,
        "synthetic-old-session",
    );
    let desktop_config = target_root.join("desktop-data/config.json");
    let mut config: serde_json::Value =
        serde_json::from_slice(&fs::read(&desktop_config).unwrap()).unwrap();
    config["locale"] = "keep-locale".into();
    fs::write(&desktop_config, serde_json::to_vec(&config).unwrap()).unwrap();
    fs::write(
        target_root.join("desktop-data/history.json"),
        b"keep target history",
    )
    .unwrap();
    fs::write(
        target_root.join("claude-config/project.json"),
        b"keep target project",
    )
    .unwrap();
    let manager_config = engine.storage.data.join("config.json");
    let before = fs::read(&manager_config).unwrap();

    engine
        .execute(Request::UpdateInstanceLogin {
            id: target.id.clone(),
            path: package.to_string_lossy().into_owned(),
            password: password(),
        })
        .unwrap();

    assert_eq!(*snapshot(&target), *snapshot(&source));
    assert_eq!(
        fs::read(target_root.join("desktop-data/history.json")).unwrap(),
        b"keep target history"
    );
    assert_eq!(
        fs::read(target_root.join("claude-config/project.json")).unwrap(),
        b"keep target project"
    );
    let config: serde_json::Value =
        serde_json::from_slice(&fs::read(desktop_config).unwrap()).unwrap();
    assert_eq!(config["locale"], "keep-locale");
    assert_eq!(fs::read(manager_config).unwrap(), before);
    assert_eq!(
        profiles::get(&engine.storage.read().unwrap(), &target.id)
            .unwrap()
            .note,
        target.note
    );
}

#[test]
fn engine_rejects_wrong_accounts_passwords_and_tampered_bundles_before_writing() {
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(temp.path());
    let source = profile(
        &engine,
        &temp.path().join("source"),
        "Source",
        ACCOUNT,
        "synthetic-session",
    );
    let package = temp.path().join("login.mawemig");
    export(&engine, &source, &package, ExportScope::Login);
    let target = profile(
        &engine,
        &temp.path().join("target"),
        "Target",
        OTHER_ACCOUNT,
        "synthetic-other-session",
    );
    let before_login = snapshot(&target);
    let manager_config = engine.storage.data.join("config.json");
    let before_config = fs::read(&manager_config).unwrap();
    let error = engine
        .execute(Request::UpdateInstanceLogin {
            id: target.id.clone(),
            path: package.to_string_lossy().into_owned(),
            password: password(),
        })
        .unwrap_err();
    assert_eq!(error.message_key, Some("migration.loginAccountMismatch"));
    assert_eq!(*snapshot(&target), *before_login);

    let wrong_app_root = temp.path().join("wrong-app");
    let mut wrong_app =
        import_request(&package, &wrong_app_root, "Wrong app", ImportScope::Package);
    if let Request::ImportInstance { destination, .. } = &mut wrong_app {
        destination.app = Some(ANTIGRAVITY.into());
    }
    assert!(engine.execute(wrong_app).is_err());
    assert!(!wrong_app_root.exists());

    let damaged = temp.path().join("damaged.mawemig");
    let mut bytes = fs::read(&package).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    fs::write(&damaged, bytes).unwrap();
    let downgraded = temp.path().join("downgraded.mawemig");
    let mut bytes = fs::read(&package).unwrap();
    bytes[..8].copy_from_slice(b"MAWEB03\n");
    fs::write(&downgraded, bytes).unwrap();

    for (label, file, wrong_password) in [
        ("wrong-password", &package, true),
        ("tampered", &damaged, false),
        ("changed-magic", &downgraded, false),
    ] {
        let root = temp.path().join(label);
        let mut request = import_request(file, &root, label, ImportScope::Package);
        if let Request::ImportInstance { password, .. } = &mut request {
            if wrong_password {
                *password =
                    serde_json::from_value(serde_json::json!("incorrect-password")).unwrap();
            }
        }
        assert!(engine.execute(request).is_err(), "accepted {label}");
        assert!(!root.exists(), "created destination for {label}");
        let incoming_password = if wrong_password {
            serde_json::from_value(serde_json::json!("incorrect-password")).unwrap()
        } else {
            password()
        };
        assert!(
            engine
                .execute(Request::UpdateInstanceLogin {
                    id: target.id.clone(),
                    path: file.to_string_lossy().into_owned(),
                    password: incoming_password,
                })
                .is_err()
        );
        assert_eq!(*snapshot(&target), *before_login);
        assert_eq!(fs::read(&manager_config).unwrap(), before_config);
    }
}

#[test]
fn failed_configuration_save_removes_a_new_credential_import() {
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(temp.path());
    let source = profile(
        &engine,
        &temp.path().join("source"),
        "Source",
        ACCOUNT,
        "synthetic-session",
    );
    let package = temp.path().join("login.mawemig");
    export(&engine, &source, &package, ExportScope::Login);
    let config_path = engine.storage.data.join("config.json");
    let before = fs::read(&config_path).unwrap();
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&config_path)
        .unwrap();
    let target = temp.path().join("failed-import");
    assert!(
        engine
            .execute(import_request(
                &package,
                &target,
                "Failed import",
                ImportScope::Package
            ))
            .is_err()
    );
    drop(lock);
    assert!(!target.exists());
    assert_eq!(fs::read(config_path).unwrap(), before);
    assert_eq!(engine.storage.read().unwrap().profiles.len(), 1);
}

#[test]
fn a_damaged_later_archive_block_also_rejects_login_only_import() {
    let temp = tempfile::tempdir().unwrap();
    let engine = engine(temp.path());
    let source_root = temp.path().join("source");
    let source = profile(
        &engine,
        &source_root,
        "Source",
        ACCOUNT,
        "synthetic-session",
    );
    fs::write(
        source_root.join("desktop-data/history.bin"),
        vec![23; 400 * 1024],
    )
    .unwrap();
    let package = temp.path().join("large-full.mawemig");
    export(&engine, &source, &package, ExportScope::Instance);
    let mut bytes = fs::read(&package).unwrap();
    assert!(bytes.len() > 256 * 1024);
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    fs::write(&package, bytes).unwrap();
    let before = fs::read(engine.storage.data.join("config.json")).unwrap();
    for (label, scope) in [
        ("full", ImportScope::Package),
        ("login", ImportScope::Login),
    ] {
        let target = temp.path().join(label);
        assert!(
            engine
                .execute(import_request(&package, &target, label, scope))
                .is_err()
        );
        assert!(!target.exists());
    }
    assert_eq!(
        fs::read(engine.storage.data.join("config.json")).unwrap(),
        before
    );
}

#[test]
fn a_failed_file_replacement_rolls_back_prior_replacements_and_new_files() {
    let root = tempfile::tempdir().unwrap();
    let first = root.path().join("first");
    let locked = root.path().join("locked");
    let new = root.path().join("new-directory/new-file");
    fs::write(&first, b"original first").unwrap();
    fs::write(&locked, b"original locked").unwrap();
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&locked)
        .unwrap();
    let changes = vec![
        FileChange {
            path: first.clone(),
            bytes: Some(Zeroizing::new(b"updated first".to_vec())),
        },
        FileChange {
            path: new.clone(),
            bytes: Some(Zeroizing::new(b"new file".to_vec())),
        },
        FileChange {
            path: locked.clone(),
            bytes: Some(Zeroizing::new(b"updated locked".to_vec())),
        },
    ];
    assert!(FileTransaction::apply(changes, &[root.path()]).is_err());
    drop(lock);
    assert_eq!(fs::read(&first).unwrap(), b"original first");
    assert_eq!(fs::read(&locked).unwrap(), b"original locked");
    assert!(!new.parent().unwrap().exists());
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
}

#[test]
fn file_transactions_reject_parent_paths_without_touching_either_file() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("profile");
    fs::create_dir(&root).unwrap();
    let outside = temp.path().join("outside");
    fs::write(&outside, b"keep outside").unwrap();
    let changes = vec![FileChange {
        path: root.join("../outside"),
        bytes: Some(Zeroizing::new(b"incorrect replacement".to_vec())),
    }];
    assert!(FileTransaction::apply(changes, &[&root]).is_err());
    assert_eq!(fs::read(outside).unwrap(), b"keep outside");
    assert_eq!(fs::read_dir(root).unwrap().count(), 0);
}
