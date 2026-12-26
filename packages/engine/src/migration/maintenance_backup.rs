//! Local recovery points for scheduled maintenance. Only the existing login-only
//! exporter and same-account update path handle application credentials.
use super::{
    CHATGPT, Config, Engine, Error, ExportScope, ImportScope, Password, Profile, Result,
    desktop_login, fs, generate_password, require, windows,
};
use chrono::{DateTime, Utc};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

pub(crate) const KEEP: usize = 3;
const PACKAGE: &str = "login.mawemig";
const KEY: &str = "key.dpapi";

fn root(data: &Path, id: &str) -> Result<PathBuf> {
    let id = uuid::Uuid::parse_str(id).map_err(|_| Error::new("实例 ID 无效。"))?;
    let path = data.join("maintenance-backups").join(id.to_string());
    windows::no_links(&path)?;
    Ok(path)
}

fn entries(root: &Path) -> Result<Vec<DateTime<Utc>>> {
    scan(root, &mut false)
}

fn scan(root: &Path, extras: &mut bool) -> Result<Vec<DateTime<Utc>>> {
    if !root.try_exists()? {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(time) = name
            .to_str()
            .and_then(|s| s.parse().ok())
            .and_then(DateTime::from_timestamp_millis)
        else {
            continue;
        };
        if name != time.timestamp_millis().to_string().as_str() || !entry.file_type()?.is_dir() {
            continue;
        }
        let dir = entry.path();
        windows::no_links(&dir)?;
        let complete = |name| -> Result<bool> {
            let path = dir.join(name);
            windows::no_links(&path)?;
            Ok(path.try_exists()? && fs::metadata(path)?.is_file())
        };
        if complete(PACKAGE)? && complete(KEY)? {
            list.push(time);
        } else if has_unmanaged_files(&dir)? {
            *extras = true;
        }
    }
    list.sort_unstable_by(|a, b| b.cmp(a));
    Ok(list)
}

pub(crate) fn inventory(data: &Path, id: &str) -> Result<(Vec<String>, bool)> {
    let mut extras = false;
    let times = scan(&root(data, id)?, &mut extras)?
        .iter()
        .map(DateTime::to_rfc3339)
        .collect();
    Ok((times, extras))
}

#[cfg(test)]
fn times(data: &Path, id: &str) -> Result<Vec<String>> {
    Ok(inventory(data, id)?.0)
}

// Keep the password in the Windows user's protection boundary. Bind each key
// to its original instance and timestamp, even if directories are swapped.
fn password(dir: &Path, id: &str, stamp: i64) -> Result<Password> {
    let path = dir.join(KEY);
    windows::no_links(&path)?;
    windows::no_links(&dir.join(PACKAGE))?;
    let invalid = || Error::new("无法读取此实例的维护备份。");
    require(fs::metadata(&path)?.len() <= 4096, "维护备份密钥无效。")?;
    let data = desktop_login::unprotect(&fs::read(path)?)?;
    let prefix = format!("{id}/{stamp}/");
    let secret = data.strip_prefix(prefix.as_bytes()).ok_or_else(invalid)?;
    let text = std::str::from_utf8(secret).map_err(|_| invalid())?;
    Ok(Password(Zeroizing::new(text.to_owned())))
}

fn rotation_error() -> Error {
    let mut error = Error::new("无法清理旧凭证备份，未启动实例。请检查文件占用和目录权限。");
    error.code = "BACKUP_ROTATION".into();
    error
}

// Never move or delete unrelated files. A nonempty directory is not a
// recovery point once both managed files have been removed.
fn has_unmanaged_files(dir: &Path) -> Result<bool> {
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        if name != PACKAGE && name != KEY {
            return Ok(true);
        }
    }
    Ok(false)
}

fn discard(dir: &Path) -> Result<()> {
    windows::no_links(dir)?;
    for name in [PACKAGE, KEY] {
        let path = dir.join(name);
        windows::no_links(&path)?;
        if path.try_exists()? {
            fs::remove_file(path)?;
        }
    }
    if !has_unmanaged_files(dir)? {
        fs::remove_dir(dir)?;
    }
    Ok(())
}

// The caller owns the instance lease. Never delete arbitrary contents or
// follow links. Interrupted staging and retired pairs use the same private prefix.
fn clean_pending(root: &Path) -> Result<()> {
    if !root.try_exists()? {
        return Ok(());
    }
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(suffix) = name
            .to_str()
            .and_then(|name| name.strip_prefix(".pending-"))
            && uuid::Uuid::parse_str(suffix).is_ok_and(|id| id.to_string() == suffix)
            && entry.file_type()?.is_dir()
        {
            discard(&entry.path())?;
        }
    }
    Ok(())
}

fn retire(root: &Path, time: &DateTime<Utc>) -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let old = root.join(time.timestamp_millis().to_string());
    // Detect a locked half of a pair before changing either file.
    for name in [PACKAGE, KEY] {
        let path = old.join(name);
        windows::no_links(&path)?;
        require(
            !fs::metadata(&path)?.permissions().readonly(),
            "备份文件为只读。",
        )?;
        fs::OpenOptions::new().read(true).share_mode(0).open(path)?;
    }
    if has_unmanaged_files(&old)? {
        return discard(&old);
    }
    let pending = root.join(format!(".pending-{}", uuid::Uuid::new_v4()));
    fs::rename(old, &pending)?;
    discard(&pending)
}

fn publish(
    data: &Path,
    id: &str,
    stamp: i64,
    export: impl FnOnce(&Path, &Password) -> Result<()>,
    verify: impl FnOnce(&Path, &Password) -> Result<()>,
) -> Result<()> {
    let root = root(data, id)?;
    clean_pending(&root).map_err(|_| rotation_error())?;
    let stage = root.join(format!(".pending-{}", uuid::Uuid::new_v4()));
    windows::create_root(&stage)?;
    let result = (|| {
        let key = Password(generate_password()?);
        let mut bound = Zeroizing::new(format!("{id}/{stamp}/"));
        bound.push_str(&key.0);
        super::write_package(&stage.join(KEY), |out| {
            out.write_all(&desktop_login::protect(bound.as_bytes())?)?;
            Ok(())
        })?;
        let package = stage.join(PACKAGE);
        export(&package, &key)?;
        verify(&package, &password(&stage, id, stamp)?)?;
        let previous = entries(&root)?;
        let destination = root.join(stamp.to_string());
        require(
            previous
                .first()
                .is_none_or(|t| t.timestamp_millis() < stamp),
            "备份时间冲突，请检查系统时间。",
        )?;
        fs::rename(&stage, &destination)?;
        for old in previous.iter().skip(KEEP - 1).rev() {
            if retire(&root, old).is_err() {
                // Roll back the new point only if the previous three are still intact.
                if entries(&root)?.len() > KEEP {
                    fs::rename(&destination, &stage).map_err(|_| rotation_error())?;
                }
                return Err(rotation_error());
            }
        }
        Ok(())
    })();
    if result.is_err() && stage.try_exists()? {
        discard(&stage).map_err(|_| rotation_error())?;
    }
    result
}

pub(crate) fn create(data: &Path, config: &Config, profile: &Profile) -> Result<()> {
    if profile.source != "default" {
        let root = crate::storage::validate_root(profile, config, data, false)?;
        crate::storage::check_app_root(&root, &profile.app, false)?;
    }
    publish(
        data,
        &profile.id,
        Utc::now().timestamp_millis(),
        |path, key| {
            super::export(profile, path, key, ExportScope::Login, config, data)?;
            Ok(())
        },
        |path, key| {
            if profile.app == CHATGPT {
                super::read_package(path, key, ImportScope::Login)?;
            } else {
                desktop_login::read_bundle(path, key, &profile.app, ImportScope::Login)?;
            }
            Ok(())
        },
    )
}

pub(crate) fn restore(engine: &Engine, id: &str, time: &str) -> Result<()> {
    let root = root(&engine.storage.data, id)?;
    let stamp = entries(&root)?
        .into_iter()
        .take(KEEP)
        .find(|t| t.to_rfc3339() == time)
        .ok_or_else(|| Error::new("未找到所选维护备份，请刷新后重试。"))?
        .timestamp_millis();
    let dir = root.join(stamp.to_string());
    let key = password(&dir, id, stamp)?;
    super::update_login(engine, id, &dir.join(PACKAGE), &key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_verified_points_rotate_and_keys_are_bound_to_the_instance() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let id = uuid::Uuid::new_v4().to_string();
        let base = root(data, &id).unwrap();
        let export = |path: &Path, _: &Password| -> Result<()> {
            fs::write(path, b"simulated package")?;
            Ok(())
        };
        for stamp in 1..=4 {
            publish(data, &id, stamp, export, |_, _| Ok(())).unwrap();
        }
        assert!(!base.join("1").exists());
        let saved = times(data, &id).unwrap();
        assert_eq!(saved.len(), KEEP);
        assert_eq!(
            saved[0],
            DateTime::from_timestamp_millis(4).unwrap().to_rfc3339()
        );
        assert!(password(&base.join("4"), "another", 4).is_err());
        assert!(password(&base.join("4"), &id, 3).is_err());
        assert!(publish(data, &id, 5, export, |_, _| Err(Error::new("bad package"))).is_err());
        assert!(
            publish(
                data,
                &id,
                6,
                |_, _| Err(Error::new("disk full")),
                |_, _| panic!()
            )
            .is_err()
        );
        assert_eq!(times(data, &id).unwrap(), saved);
        assert_eq!(fs::read_dir(&base).unwrap().count(), KEEP);
        assert!(times(data, "../invalid").is_err());
    }

    #[test]
    fn extra_files_do_not_block_future_rotations_or_get_moved_or_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let data = tmp.path();
        let base = root(data, &id).unwrap();
        let make = |n| {
            publish(
                data,
                &id,
                n,
                |p, _| {
                    fs::write(p, b"fake")?;
                    Ok(())
                },
                |_, _| Ok(()),
            )
        };
        for n in 1..=3 {
            make(n).unwrap();
        }
        let old = base.join("1");
        let pending = base.join(format!(".pending-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&pending).unwrap();
        for dir in [&old, &pending] {
            fs::write(dir.join("desktop.ini"), b"extra").unwrap();
        }
        for n in 4..=6 {
            make(n).unwrap();
            assert_eq!(
                entries(&base)
                    .unwrap()
                    .iter()
                    .map(|t| t.timestamp_millis())
                    .collect::<Vec<_>>(),
                [n, n - 1, n - 2]
            );
        }
        assert!(inventory(data, &id).unwrap().1);
        for dir in [&old, &pending] {
            assert_eq!(fs::read(dir.join("desktop.ini")).unwrap(), b"extra");
            assert!(!dir.join(PACKAGE).exists() && !dir.join(KEY).exists());
        }
    }

    #[test]
    fn locked_old_pair_blocks_publication_and_cleanup_retries_on_next_backup() {
        use std::os::windows::fs::OpenOptionsExt;
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path();
        let id = uuid::Uuid::new_v4().to_string();
        let base = root(data, &id).unwrap();
        let make = |stamp| {
            publish(
                data,
                &id,
                stamp,
                |path, _| {
                    fs::write(path, b"synthetic")?;
                    Ok(())
                },
                |_, _| Ok(()),
            )
        };
        for n in 1..=KEEP {
            make(n as i64).unwrap();
        }
        let before = times(data, &id).unwrap();
        for name in [KEY, PACKAGE] {
            let _lock = fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(base.join("1").join(name))
                .unwrap();
            assert_eq!(make(4).unwrap_err().code, "BACKUP_ROTATION");
            assert_eq!(times(data, &id).unwrap(), before);
            assert_eq!(entries(&base).unwrap().len(), KEEP);
            assert_eq!(fs::read_dir(&base).unwrap().count(), KEEP);
        }
        let interrupted = base.join(format!(".pending-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&interrupted).unwrap();
        fs::write(interrupted.join(KEY), b"fixture").unwrap();
        make(5).unwrap();
        assert!(!interrupted.exists() && !base.join("1").exists());
        assert_eq!(entries(&base).unwrap().len(), KEEP);
    }

    #[test]
    fn previous_overflow_is_reported_then_pruned_after_verified_publication() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let id = uuid::Uuid::new_v4().to_string();
        let base = root(data, &id).unwrap();
        for n in 1..=4 {
            let point = base.join(n.to_string());
            fs::create_dir_all(&point).unwrap();
            fs::write(point.join(PACKAGE), b"fixture").unwrap();
            fs::write(point.join(KEY), b"fixture").unwrap();
        }
        assert_eq!(times(data, &id).unwrap().len(), 4);
        publish(
            data,
            &id,
            5,
            |p, _| {
                fs::write(p, b"fixture")?;
                Ok(())
            },
            |_, _| Ok(()),
        )
        .unwrap();
        assert_eq!(
            entries(&base)
                .unwrap()
                .iter()
                .map(|t| t.timestamp_millis())
                .collect::<Vec<_>>(),
            [5, 4, 3]
        );
    }

    #[test]
    fn synthetic_login_backup_round_trips_locally_without_changing_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("manager");
        let dir = temp.path().join("test-profile");
        let home = dir.join("codex-home");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(dir.join("desktop-data")).unwrap();
        let auth = br#"{"OPENAI_API_KEY":"synthetic-test-value"}"#;
        fs::write(home.join("auth.json"), auth).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let profile: Profile = serde_json::from_value(serde_json::json!({
            "id":id, "app":"chatgpt", "name":"Test", "note":"", "color":"#012345",
            "root":dir, "source":"managed","createdAt":"","proxy":{"mode":"direct","url":""}
        }))
        .unwrap();
        let storage = crate::Storage::new(data.clone()).unwrap();
        let mut config = storage.read().unwrap();
        config.profiles.push(profile.clone());
        create(&data, &config, &profile).unwrap();
        let base = root(&data, &id).unwrap();
        let stamp = entries(&base).unwrap()[0].timestamp_millis();
        let saved = base.join(stamp.to_string());
        let key = password(&saved, &id, stamp).unwrap();
        let blob = fs::read(saved.join(PACKAGE)).unwrap();
        assert!(!blob.windows(auth.len()).any(|w| w == auth));
        let wrapped = fs::read(saved.join(KEY)).unwrap();
        assert!(!wrapped.windows(key.0.len()).any(|w| w == key.0.as_bytes()));
        let (login, _) =
            super::super::read_package(&saved.join(PACKAGE), &key, ImportScope::Login).unwrap();
        assert!(
            matches!(login, super::super::StoredLogin::File(bytes, ExportScope::Login) if bytes.as_slice() == auth)
        );
        assert_eq!(fs::read(home.join("auth.json")).unwrap(), auth);
    }
}
