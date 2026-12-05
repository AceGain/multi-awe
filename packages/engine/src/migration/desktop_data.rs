use super::{
    ExportDirectory, ExportScope, Password, archive, desktop_login, encrypted, open_package,
    validate_export_destination, verify_archive, write_package,
};
use crate::{
    error::{Error, Result, require},
    models::{ANTIGRAVITY, CLAUDE, Config, Profile},
    platform::windows::paths,
    storage,
};
use std::{fs::File, path::Path};

const ANTIGRAVITY_SOURCE_DIRECTORY: &str = "home/.gemini";
const ANTIGRAVITY_SOURCE_ENTRIES: &[&str] = &["antigravity", "config", "AGENTS.md", "GEMINI.md"];

pub(super) fn export(
    profile: &Profile,
    file: &Path,
    password: &Password,
    scope: ExportScope,
    config: &Config,
    manager: &Path,
) -> Result<serde_json::Value> {
    let roots = storage::profile_subdirectories(&profile.app);
    let [desktop_name, backend_name] = roots;
    let source_gemini = profile.source == "default" && profile.app == ANTIGRAVITY;
    let mut directories = Vec::new();
    if profile.source != "default" {
        let root = Path::new(&profile.root);
        for name in roots {
            directories.push((name, ExportDirectory::new(root.join(name))?));
        }
    } else {
        directories.push((
            desktop_name,
            ExportDirectory::new(paths::source_profile_directory(&profile.app)?)?,
        ));
        match profile.app.as_str() {
            ANTIGRAVITY => {
                if let Some(path) = paths::windows_user_home().map(|home| home.join(".gemini"))
                    && path.try_exists()?
                {
                    directories.push((ANTIGRAVITY_SOURCE_DIRECTORY, ExportDirectory::new(path)?));
                }
            }
            CLAUDE => {
                if let Some(path) = paths::source_claude_config()
                    && path.try_exists()?
                {
                    directories.push((backend_name, ExportDirectory::new(path)?));
                }
            }
            _ => return Err(Error::new("不支持的实例应用。")),
        }
        validate_source_roots(directories.iter().map(|(_, dir)| dir), config, manager)?;
    }
    let directories: Vec<_> = directories.iter().map(|(name, dir)| (*name, dir)).collect();
    validate_export_destination(profile, file, &directories, true)?;
    password.bytes()?;
    let credentials = if scope == ExportScope::Instance {
        let (desktop, backend) =
            desktop_login::directories(profile).map_err(full_credentials_unavailable)?;
        let login = desktop_login::capture(&profile.app, &desktop, &backend)
            .map_err(full_credentials_unavailable)?;
        require(
            login.len() <= desktop_login::MAX_LOGIN,
            "实例凭证超过迁移大小限制。",
        )
        .map_err(full_credentials_unavailable)?;
        Some((desktop, backend, login))
    } else {
        None
    };
    write_package(file, |output| {
        let mut encrypted = if let Some((_, _, login)) = &credentials {
            let mut writer = desktop_login::writer(output, password)?;
            desktop_login::write_header(&mut writer, profile, ExportScope::Instance, login)?;
            writer
        } else {
            let mut writer = encrypted::Writer::new(output, password, encrypted::DATA_MAGIC)?;
            archive::write_data_header(&mut writer, profile)?;
            writer
        };
        archive::write_entries(
            &mut encrypted,
            &directories,
            &roots,
            source_gemini.then_some((ANTIGRAVITY_SOURCE_DIRECTORY, ANTIGRAVITY_SOURCE_ENTRIES)),
        )?;
        encrypted.finish()?;
        if let Some((desktop, backend, login)) = &credentials {
            require(
                desktop_login::capture(&profile.app, desktop, backend)
                    .map_err(full_credentials_unavailable)?
                    == *login,
                "导出期间登录资料发生变化，请重试。",
            )?;
        }
        Ok(())
    })?;
    if credentials.is_some() {
        Ok(serde_json::json!({
            "path": file,
            "message": "登录状态和实例资料已加密导出。请单独保管迁移密码。",
        }))
    } else {
        Ok(serde_json::json!({
            "path": file,
            "message": "实例资料已加密导出。打开恢复的实例后可能需要重新登录。请单独保管迁移密码。",
            "messageKey": "migration.dataOnlyExportedHelp",
        }))
    }
}

fn full_credentials_unavailable(mut error: Error) -> Error {
    error.code = "DESKTOP_FULL_CREDENTIALS_UNAVAILABLE".into();
    error.message_key = None;
    error
}

fn validate_source_roots<'a>(
    roots: impl Iterator<Item = &'a ExportDirectory>,
    config: &Config,
    manager: &Path,
) -> Result<()> {
    let protected = config
        .profiles
        .iter()
        .filter(|profile| profile.source != "default")
        .map(|profile| Path::new(&profile.root))
        .chain([manager])
        .map(paths::configured_location)
        .collect::<Result<Vec<_>>>()?;
    for root in roots {
        let path = paths::real(&root.path)?;
        require(
            path.parent().is_some()
                && protected
                    .iter()
                    .all(|location| !paths::overlap(&path, location)),
            "源实例资料目录与管理器或其他实例重合或嵌套。",
        )?;
    }
    Ok(())
}

pub(super) fn read_package(
    file: &Path,
    password: &Password,
    app: &str,
) -> Result<(encrypted::Reader<File>, archive::Metadata)> {
    let (file, magic) = open_package(file)?;
    require(
        magic == encrypted::DATA_MAGIC,
        "迁移包所属应用与所选应用不匹配。",
    )?;
    let mut encrypted = encrypted::Reader::new(file, password)?;
    let (package_app, metadata) = archive::read_data_only_header(&mut encrypted)?;
    require(package_app == app, "迁移包所属应用与所选应用不匹配。")?;
    verify_archive(&mut encrypted)?;
    encrypted.rewind()?;
    archive::read_data_only_header(&mut encrypted)?;
    Ok((encrypted, metadata))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Engine, migration::ImportedRoot};
    use std::fs;
    use zeroize::Zeroizing;

    #[test]
    fn source_export_protects_manager_and_independent_instance_data() {
        let temp = tempfile::tempdir().unwrap();
        let manager = temp.path().join("manager");
        let independent = temp.path().join("independent");
        fs::create_dir(&manager).unwrap();
        fs::create_dir_all(independent.join("claude-config")).unwrap();
        let engine = Engine::new(manager.clone(), std::env::current_exe().unwrap()).unwrap();
        let mut config = engine.storage.read().unwrap();
        config.profiles.push(
            serde_json::from_value(serde_json::json!({
                "id": "test", "createdAt": "", "app": "claude", "name": "Independent",
                "note": "", "color": "#123456", "source": "managed", "root": independent,
                "proxy": {"mode": "direct", "url": ""},
            }))
            .unwrap(),
        );
        for path in [
            temp.path().to_owned(),
            manager.clone(),
            independent.join("claude-config"),
        ] {
            let candidate = ExportDirectory::new(path).unwrap();
            assert!(validate_source_roots([&candidate].into_iter(), &config, &manager).is_err());
        }
        let allowed = temp.path().join("app-source");
        fs::create_dir(&allowed).unwrap();
        let candidate = ExportDirectory::new(allowed).unwrap();
        validate_source_roots([&candidate].into_iter(), &config, &manager).unwrap();
    }

    #[test]
    fn source_antigravity_archive_includes_only_app_directories_and_rules() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join(".gemini");
        let expected = [
            "antigravity/conversations/chat.db",
            "config/projects/project.json",
            "AGENTS.md",
            "GEMINI.md",
        ];
        for file in expected.into_iter().chain(["unrelated/other.json"]) {
            let path = source.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, file).unwrap();
        }
        let directory = ExportDirectory::new(source).unwrap();
        let roots = storage::profile_subdirectories(ANTIGRAVITY);
        let mut records = Vec::new();
        archive::write_entries(
            &mut records,
            &[(ANTIGRAVITY_SOURCE_DIRECTORY, &directory)],
            &roots,
            Some((ANTIGRAVITY_SOURCE_DIRECTORY, ANTIGRAVITY_SOURCE_ENTRIES)),
        )
        .unwrap();
        let root = temp.path().join("restored");
        fs::create_dir_all(root.join("home")).unwrap();
        let mut transaction = ImportedRoot {
            root: root.clone(),
            entries: Vec::new(),
            target: None,
            blob: Zeroizing::new(Vec::new()),
            committed: false,
        };
        archive::restore_entries(records.as_slice(), &mut transaction, &roots, false).unwrap();
        let restored = root.join(ANTIGRAVITY_SOURCE_DIRECTORY);
        for item in expected {
            assert_eq!(fs::read_to_string(restored.join(item)).unwrap(), item);
        }
        assert!(!restored.join("unrelated").exists());
        transaction.committed = true;
    }
}
