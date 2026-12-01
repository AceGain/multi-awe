use super::{
    ExportDirectory, ExportScope, FILE_AUTH, ImportScope, KEYRING_AUTH, Password, StoredLogin, fs,
    ignore_missing, parse_auth_config, read_login, read_login_config, read_package,
    target_for_home, validate_login_config, windows,
};
use crate::{
    Engine,
    error::{Error, Result},
    models::CHATGPT,
    platform::windows::{installation, paths},
    profiles, session_maintenance, storage,
};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

pub(crate) fn update_login(
    engine: &Engine,
    id: &str,
    path: &Path,
    password: &Password,
) -> Result<()> {
    let installed = installation::for_app(CHATGPT).ok_or_else(|| {
        Error::new("未检测到可用于核对账号的 ChatGPT 桌面应用。")
            .with_message_key("migration.loginAccountServiceUnavailable")
    })?;
    update_from_package(engine, id, path, password, |directory| {
        session_maintenance::chatgpt::read_account_id(&installed, directory)
    })
}

fn update_from_package(
    engine: &Engine,
    id: &str,
    path: &Path,
    password: &Password,
    read_account: impl Fn(&Path) -> Result<String>,
) -> Result<()> {
    let (incoming, _) = read_package(path, password, ImportScope::Login)?;
    let file_login = matches!(incoming, StoredLogin::File(..));
    let original = with_stopped_home(engine, id, |home| LoginSnapshot::read(home, file_login))?;

    let scratch = engine.storage.data.join("runtime");
    let previous_account = account_id(&scratch, &original.login, &read_account)?;
    let incoming_account = account_id(&scratch, &incoming, &read_account)?;
    if previous_account != incoming_account {
        return Err(Error::new("迁移包中的 ChatGPT 账号与原实例不同。")
            .with_message_key("migration.loginAccountMismatch"));
    }

    // Account inspection only reads private copies and can run while other
    // instances are in use. Recheck the destination under the engine lock.
    with_stopped_home(engine, id, |home| {
        if LoginSnapshot::read(home, file_login)? != original {
            return Err(Error::new("校验期间实例登录资料已变化，请重试。")
                .with_message_key("migration.loginChanged"));
        }
        replace_login(home, &original, &incoming)
    })
}

fn with_stopped_home<T>(
    engine: &Engine,
    id: &str,
    action: impl FnOnce(&ExportDirectory) -> Result<T>,
) -> Result<T> {
    let _gate = engine
        .gate
        .lock()
        .map_err(|_| Error::new("引擎状态不可用。"))?;
    let _lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let profile = profiles::get(&config, id)?;
    if profile.app != CHATGPT {
        return Err(Error::new("更新登录状态仅适用于 ChatGPT 实例。")
            .with_message_key("migration.loginUpdateChatgptOnly"));
    }
    session_maintenance::require_available(&engine.storage, id)?;
    profiles::require_stopped_for_migration(
        engine,
        &config,
        id,
        Error::new("请先停止实例，再更新登录状态。")
            .with_message_key("migration.stopToUpdateLogin"),
    )?;
    let home = if profile.source == "default" {
        paths::source_codex_home()?
    } else {
        let root = storage::validate_root(profile, &config, &engine.storage.data, false)?;
        storage::check_app_root(&root, CHATGPT, false)?;
        root.join("codex-home")
    };
    action(&ExportDirectory::new(home)?)
}

#[derive(PartialEq)]
struct LoginSnapshot {
    home: PathBuf,
    config: Zeroizing<Vec<u8>>,
    login: StoredLogin,
    credential_written: Option<[u32; 2]>,
}

impl LoginSnapshot {
    fn read(home: &ExportDirectory, file_login: bool) -> Result<Self> {
        let config = read_login_config(home)?;
        validate_login_config(&parse_auth_config(&config)?, file_login).map_err(|_| {
            Error::new("迁移包和原实例须使用相同的登录存储方式。")
                .with_message_key("migration.loginStorageMismatch")
        })?;
        let (login, credential_written) = read_login(home, file_login, ExportScope::Login, "")?;
        Ok(Self {
            home: home.canonical.clone(),
            config,
            login,
            credential_written,
        })
    }
}

struct PrivateDirectory(PathBuf);

impl PrivateDirectory {
    fn create(parent: &Path) -> Result<Self> {
        let path = parent.join(format!(".multiawe-login-{}", uuid::Uuid::new_v4()));
        windows::create_root(&path)?;
        Ok(Self(path))
    }
}

impl Drop for PrivateDirectory {
    fn drop(&mut self) {
        if windows::no_links(&self.0).is_ok() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn account_id(
    scratch: &Path,
    login: &StoredLogin,
    read_account: &impl Fn(&Path) -> Result<String>,
) -> Result<String> {
    let directory = PrivateDirectory::create(scratch)?;
    let home = &directory.0;
    fs::write(home.join("config.toml"), login.minimal_config())?;
    let account = match login {
        StoredLogin::File(bytes, _) => {
            fs::write(home.join(FILE_AUTH), bytes)?;
            read_account(home)
        }
        StoredLogin::Keyring(payload) => {
            fs::create_dir(home.join("secrets"))?;
            fs::write(home.join(KEYRING_AUTH), &payload.age)?;
            let target = target_for_home(home)?;
            windows::write_temporary(&target, &payload.blob)?;
            let account = read_account(home);
            windows::delete_matching(&target, &payload.blob)?;
            account
        }
    };
    windows::no_links(home)?;
    ignore_missing(fs::remove_dir_all(home))?;
    account
}

fn replace_login(
    home: &ExportDirectory,
    original: &LoginSnapshot,
    incoming: &StoredLogin,
) -> Result<()> {
    let (relative, bytes, credentials) = match (&original.login, incoming) {
        (StoredLogin::File(_, _), StoredLogin::File(bytes, _)) => {
            (FILE_AUTH, bytes.as_slice(), None)
        }
        (StoredLogin::Keyring(previous), StoredLogin::Keyring(updated)) => (
            KEYRING_AUTH,
            updated.age.as_slice(),
            (previous.blob != updated.blob).then_some((previous, updated)),
        ),
        _ => return Err(Error::new("实例登录存储方式发生变化，请重试。")),
    };
    let destination = home.path.join(relative);
    windows::no_links(&destination)?;
    let stage = PrivateDirectory::create(destination.parent().expect("login directory"))?;
    let replacement = stage.0.join("replacement");
    {
        let mut file = fs::File::create_new(&replacement)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }

    if let Some((previous, updated)) = credentials {
        let written = original.credential_written.expect("keyring snapshot");
        windows::replace_matching(&previous.target, &previous.blob, written, &updated.blob)?;
    }
    // Both paths are on the same volume. A sharing failure leaves the
    // original file in place, so only the credential needs to be rolled back.
    if let Err(error) = fs::rename(&replacement, &destination) {
        if let Some((previous, updated)) = credentials {
            let rollback = windows::read(&previous.target).and_then(|current| {
                let current = current.ok_or_else(|| Error::new("目标凭据已不存在。"))?;
                windows::replace_matching(
                    &previous.target,
                    &updated.blob,
                    current.written,
                    &previous.blob,
                )
            });
            if rollback.is_err() {
                return Err(Error::new(
                    "更新登录文件失败，且无法自动恢复原登录密钥。请在原实例重新登录。",
                )
                .with_message_key("migration.loginRollbackFailed"));
            }
        }
        return Err(Error::new(format!("无法替换原实例登录文件：{error}")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Profile, ProfileInput, ProxyConfig, now};
    use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt, sync::Arc};

    fn target(base: &Path) -> (Arc<Engine>, Profile) {
        let engine = Engine::new(base.join("manager"), std::env::current_exe().unwrap()).unwrap();
        let root = base.join("target");
        storage::initialize_root(&root, false).unwrap();
        let profile = Profile {
            id: uuid::Uuid::new_v4().to_string(),
            created_at: now(),
            input: ProfileInput {
                app: CHATGPT.into(),
                name: "Existing instance".into(),
                note: "Keep this note".into(),
                color: "#123456".into(),
                source: "managed".into(),
                root: root.to_string_lossy().into_owned(),
                proxy: ProxyConfig {
                    mode: "direct".into(),
                    url: String::new(),
                },
            },
        };
        let mut config = engine.storage.read().unwrap();
        config.profiles.push(profile.clone());
        engine.storage.save(&mut config).unwrap();
        (engine, profile)
    }

    #[test]
    fn verifies_the_account_then_updates_only_login_from_a_full_package() {
        let base = tempfile::tempdir().unwrap();
        let (engine, profile) = target(base.path());
        let manager_config = engine.storage.data.join("config.json");
        let saved_config = fs::read(&manager_config).unwrap();
        let root = Path::new(&profile.root);
        let home = root.join("codex-home");
        let auth = home.join(FILE_AUTH);
        let instance_settings = b"cli_auth_credentials_store = \"file\"\nmodel = \"keep-model\"\n";
        let old_auth = br#"{"tokens":{"fixture":"old"}}"#;
        let new_auth = br#"{"tokens":{"fixture":"new"}}"#;
        fs::write(home.join("config.toml"), instance_settings).unwrap();
        fs::write(&auth, old_auth).unwrap();
        fs::write(root.join("desktop-data/existing"), "keep").unwrap();

        let source = base.path().join("source");
        storage::initialize_root(&source, false).unwrap();
        let mut source_profile = profile.clone();
        source_profile.root = source.to_string_lossy().into_owned();
        fs::write(source.join("codex-home").join(FILE_AUTH), new_auth).unwrap();
        fs::write(source.join("desktop-data/existing"), "discard").unwrap();
        let package = base.path().join("full.mawemig");
        let password = Password(Zeroizing::new("synthetic-password".into()));
        super::super::export_from(
            &source_profile,
            &package,
            &password,
            ExportScope::Instance,
            source.join("codex-home"),
            Some(source.join("desktop-data")),
        )
        .unwrap();

        let error = update_from_package(&engine, &profile.id, &package, &password, |scratch| {
            assert!(!scratch.join("desktop-data").exists());
            let bytes = fs::read(scratch.join(FILE_AUTH))?;
            Ok(if bytes == old_auth {
                "original-user"
            } else {
                "other-user"
            }
            .into())
        })
        .unwrap_err();
        assert_eq!(error.message_key, Some("migration.loginAccountMismatch"));
        assert_eq!(fs::read(&auth).unwrap(), old_auth);

        update_from_package(&engine, &profile.id, &package, &password, |_| {
            Ok("original-user".into())
        })
        .unwrap();
        assert_eq!(fs::read(&auth).unwrap(), new_auth);
        assert_eq!(
            fs::read(home.join("config.toml")).unwrap(),
            instance_settings
        );
        assert_eq!(
            fs::read_to_string(root.join("desktop-data/existing")).unwrap(),
            "keep"
        );
        assert_eq!(fs::read(manager_config).unwrap(), saved_config);
    }

    #[test]
    fn restores_the_keyring_entry_if_the_encrypted_file_cannot_be_replaced() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("codex-home");
        fs::create_dir_all(root.join("secrets")).unwrap();
        fs::write(root.join("config.toml"), super::super::LOGIN_CONFIG).unwrap();
        let auth = root.join(KEYRING_AUTH);
        let old_age = b"age-encryption.org/v1\nold-fixture";
        let old_blob = b"old-fixture-key";
        fs::write(&auth, old_age).unwrap();
        let target = target_for_home(&root).unwrap();
        windows::write_new(&target, old_blob).unwrap();
        struct RemoveTestCredential(String);
        impl Drop for RemoveTestCredential {
            fn drop(&mut self) {
                if let Ok(Some(secret)) = windows::read(&self.0) {
                    let _ = windows::delete_matching(&self.0, &secret.blob);
                }
            }
        }
        let _cleanup = RemoveTestCredential(target.clone());
        let home = ExportDirectory::new(root).unwrap();
        let previous = LoginSnapshot::read(&home, false).unwrap();
        let password = Password(Zeroizing::new("synthetic-password-1234567890".into()));
        let updated = StoredLogin::Keyring(
            super::super::open(
                include_bytes!("../../tests/fixtures/login-v1.mawemig"),
                &password,
            )
            .unwrap(),
        );
        let scratch = base.path().join("scratch");
        assert_eq!(
            account_id(&scratch, &updated, &|replica| {
                assert!(replica.join(KEYRING_AUTH).is_file());
                assert!(windows::read(&target_for_home(replica)?)?.is_some());
                Ok("fixture-user".into())
            })
            .unwrap(),
            "fixture-user"
        );
        assert!(fs::read_dir(&scratch).unwrap().next().is_none());
        let lock = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&auth)
            .unwrap();
        assert!(replace_login(&home, &previous, &updated).is_err());
        assert_eq!(fs::read(&auth).unwrap(), old_age);
        assert_eq!(
            windows::read(&target).unwrap().unwrap().blob.as_slice(),
            old_blob
        );
        drop(lock);
        let previous = LoginSnapshot::read(&home, false).unwrap();
        replace_login(&home, &previous, &updated).unwrap();
        let StoredLogin::Keyring(payload) = updated else {
            unreachable!()
        };
        assert_eq!(fs::read(&auth).unwrap(), payload.age);
        assert!(windows::read(&target).unwrap().unwrap().blob == payload.blob);
    }
}
