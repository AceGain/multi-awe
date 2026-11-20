use super::{
    ExportDirectory, ExportScope, Password, archive, desktop_login, encrypted, open_package,
    validate_export_destination, verify_archive, write_package,
};
use crate::{
    error::{Error, Result, require},
    models::{ANTIGRAVITY, CLAUDE, Profile},
    platform::windows::paths,
    storage,
};
use std::{fs::File, path::Path};

pub(super) fn export(
    profile: &Profile,
    file: &Path,
    password: &Password,
) -> Result<serde_json::Value> {
    let roots = storage::profile_subdirectories(&profile.app);
    let [desktop_name, backend_name] = roots;
    let mut source_gemini = false;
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
                if let Some(home) = paths::windows_user_home() {
                    for (name, relative) in [
                        ("home/.gemini/antigravity", ".gemini/antigravity"),
                        ("home/.gemini/config", ".gemini/config"),
                    ] {
                        let path = home.join(relative);
                        if path.try_exists()? {
                            directories.push((name, ExportDirectory::new(path)?));
                            source_gemini = true;
                        }
                    }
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
    }
    let directories: Vec<_> = directories.iter().map(|(name, dir)| (*name, dir)).collect();
    validate_export_destination(profile, file, &directories, true)?;
    password.bytes()?;
    let (desktop, backend) = desktop_login::directories(profile)?;
    // Legacy full archives remain available for uninitialized or signed-out apps.
    // When credentials are available, include a portable snapshot in MAWEB04.
    let login = match desktop_login::capture(&profile.app, &desktop, &backend) {
        Ok(login) => Some(login),
        Err(error) if error.code == "LOGIN_NOT_FOUND" => None,
        Err(error) => return Err(error),
    };
    write_package(file, |output| {
        let mut encrypted = if let Some(login) = &login {
            let mut writer = desktop_login::writer(output, password)?;
            desktop_login::write_header(&mut writer, profile, ExportScope::Instance, login)?;
            writer
        } else {
            let mut writer = encrypted::Writer::new(output, password, encrypted::DATA_MAGIC)?;
            archive::write_data_header(&mut writer, profile)?;
            writer
        };
        if source_gemini {
            archive::write_directory(&mut encrypted, "home/.gemini", &roots)?;
        }
        archive::write_entries(&mut encrypted, &directories, &roots)?;
        encrypted.finish()?;
        if let Some(login) = &login {
            require(
                desktop_login::capture(&profile.app, &desktop, &backend)? == *login,
                "导出期间登录资料发生变化，请重试。",
            )?;
        }
        Ok(())
    })?;
    let message = if login.is_some() {
        "登录状态和实例资料已加密导出。请单独保管迁移密码。"
    } else {
        "实例资料已加密导出，包中未包含可迁移的登录凭证。请单独保管迁移密码。"
    };
    Ok(serde_json::json!({"path": file, "message": message}))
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
    let header = archive::read_data_header(&mut encrypted)?;
    require(header.app == app, "迁移包所属应用与所选应用不匹配。")?;
    require(header.scope.is_none(), "迁移包格式标记与内容不匹配。")?;
    verify_archive(&mut encrypted)?;
    encrypted.rewind()?;
    archive::read_data_header(&mut encrypted)?;
    Ok((encrypted, header.metadata))
}
