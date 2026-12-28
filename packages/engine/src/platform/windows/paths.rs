use super::ffi::*;
use crate::error::{Error, Result, require};
use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
};

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

pub(crate) fn windows_user_home() -> Option<PathBuf> {
    use windows_sys::Win32::UI::Shell::{FOLDERID_Profile, SHGetKnownFolderPath};
    let mut path = std::ptr::null_mut();
    unsafe {
        // Child processes can inherit an isolated USERPROFILE from Antigravity.
        if SHGetKnownFolderPath(&FOLDERID_Profile, 0, std::ptr::null_mut(), &mut path) >= 0
            && !path.is_null()
        {
            let result = PathBuf::from(string(path));
            CoTaskMemFree(path.cast());
            return Some(result);
        }
    }
    env_path("USERPROFILE")
}

pub(super) fn shell_env_path(name: &str) -> Option<PathBuf> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    // AppsFolder starts the source instance from the shell environment. A manager launched
    // from a different Codex instance can inherit that instance's private overrides.
    [
        (HKEY_CURRENT_USER, "Environment"),
        (
            HKEY_LOCAL_MACHINE,
            "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
        ),
    ]
    .into_iter()
    .find_map(|(key, subkey)| {
        registry_string(key, subkey, name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    })
}

pub(super) fn registry_string(
    key: windows_sys::Win32::System::Registry::HKEY,
    subkey: &str,
    name: &str,
) -> Option<OsString> {
    use windows_sys::Win32::System::Registry::{RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW};
    let subkey = wide(subkey);
    let name = wide(name);
    let read = |buffer, size| unsafe {
        RegGetValueW(
            key,
            subkey.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            std::ptr::null_mut(),
            buffer,
            size,
        )
    };
    let mut size = 0;
    if read(std::ptr::null_mut(), &mut size) != 0 || !(2..=65_536).contains(&size) {
        return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    if read(buffer.as_mut_ptr().cast(), &mut size) != 0 {
        return None;
    }
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(OsString::from_wide(&buffer[..end]))
}

pub(crate) fn source_codex_home() -> Result<PathBuf> {
    shell_env_path("CODEX_HOME")
        .or_else(|| windows_user_home().map(|home| home.join(".codex")))
        .ok_or_else(|| Error::new("无法确定源实例的 Codex 资料位置。"))
}

pub(crate) fn source_claude_config() -> Option<PathBuf> {
    shell_env_path("CLAUDE_CONFIG_DIR")
        .or_else(|| shell_env_path("HOME").map(|home| home.join(".claude")))
        .or_else(|| windows_user_home().map(|home| home.join(".claude")))
}

pub(crate) fn source_claude_desktop_override() -> Option<PathBuf> {
    shell_env_path("CLAUDE_USER_DATA_DIR")
}

fn chatgpt_desktop_directory(packaged: Option<&Path>, roaming: Option<&Path>) -> Option<PathBuf> {
    [packaged, roaming]
        .into_iter()
        .flatten()
        .flat_map(|parent| [parent.join("Codex"), parent.join("ChatGPT")])
        .find(|path| path.is_dir())
}

pub(crate) fn source_chatgpt_desktop() -> Option<PathBuf> {
    if let Some(path) = source_chatgpt_desktop_override() {
        return path.is_dir().then_some(path);
    }
    let packaged = env_path("LOCALAPPDATA").map(|local| {
        local
            .join("Packages")
            .join(super::installation::FAMILY)
            .join("LocalCache/Roaming")
    });
    chatgpt_desktop_directory(packaged.as_deref(), env_path("APPDATA").as_deref())
}

pub(crate) fn source_chatgpt_desktop_override() -> Option<PathBuf> {
    shell_env_path("CODEX_ELECTRON_USER_DATA_PATH")
}

pub(crate) fn source_profile_directory(
    app: &str,
    prefs: Option<&crate::models::SourcePreferences>,
) -> Result<PathBuf> {
    use crate::models::{ANTIGRAVITY, CHATGPT, CLAUDE};
    let path = match app {
        CLAUDE => {
            if let Some(path) = source_claude_desktop_override() {
                require(path.is_dir(), "源实例的资料目录尚未初始化，请先启动应用。")?;
                return Ok(path);
            }
            // A manually selected standalone client must never pick up a stale MSIX cache.
            if prefs.is_some_and(|p| p.roots.contains_key(CLAUDE)) {
                return env_path("APPDATA")
                    .map(|p| p.join("Claude"))
                    .filter(|p| p.is_dir())
                    .ok_or_else(|| Error::new("源实例的资料目录尚未初始化，请先启动应用。"));
            }
            let family = super::installation::CLAUDE_FAMILY;
            let local = env_path("LOCALAPPDATA");
            [
                local
                    .as_ref()
                    .map(|dir| dir.join("Claude-Data").join(family)),
                local.map(|dir| {
                    dir.join("Packages")
                        .join(family)
                        .join("LocalCache/Roaming/Claude")
                }),
                env_path("APPDATA").map(|dir| dir.join("Claude")),
            ]
            .into_iter()
            .flatten()
            .find(|dir| dir.is_dir())
        }
        ANTIGRAVITY => env_path("APPDATA")
            .map(|roaming| roaming.join("Antigravity"))
            .filter(|path| path.is_dir()),
        CHATGPT => source_codex_home()
            .ok()
            .filter(|home| home.is_dir())
            .or_else(source_chatgpt_desktop),
        _ => None,
    };
    path.ok_or_else(|| Error::new("源实例的资料目录尚未初始化，请先启动应用。"))
}

pub(crate) fn validate_source_archive_root(root: &Path) -> Result<()> {
    let package_roaming = env_path("LOCALAPPDATA").map(|local| {
        local
            .join("Packages")
            .join(super::installation::FAMILY)
            .join("LocalCache/Roaming")
    });
    for protected in [
        windows_user_home(),
        env_path("USERPROFILE"),
        shell_env_path("HOME"),
        env_path("APPDATA"),
        env_path("LOCALAPPDATA"),
        package_roaming,
    ]
    .into_iter()
    .flatten()
    {
        match std::fs::canonicalize(protected) {
            Ok(protected) => require(
                root.components().count() > protected.components().count()
                    || !overlap(root, &protected),
                "源实例资料位置包含整个用户或应用数据目录，无法完整导出。",
            )?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

// Preserve raw path segments for validation. Device and verbatim paths have
// different separator rules and must not be rewritten.
pub(crate) fn normalize_separators(path: &mut String) {
    use std::path::{Component, Prefix};
    if path.contains('/')
        && let Some(Component::Prefix(prefix)) = Path::new(path).components().next()
        && matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(..))
    {
        *path = path.replace('/', r"\");
    }
}

pub(crate) fn path_string(path: &Path) -> String {
    let mut value = path.to_string_lossy().into_owned();
    normalize_separators(&mut value);
    value
}

pub fn same(a: &str, b: &str) -> bool {
    a.replace('/', "\\")
        .eq_ignore_ascii_case(&b.replace('/', "\\"))
}
/// Keep an offline drive's registered path reserved until it can be resolved again.
pub(crate) fn configured_location(path: &Path) -> Result<PathBuf> {
    let resolved = real(path);
    if resolved.is_err()
        && let Some(drive) = path.ancestors().last()
        && std::fs::symlink_metadata(drive).is_err_and(|error| {
            use windows_sys::Win32::Foundation::{
                ERROR_DEVICE_NOT_CONNECTED, ERROR_FILE_NOT_FOUND, ERROR_INVALID_DRIVE,
                ERROR_NOT_READY, ERROR_PATH_NOT_FOUND,
            };
            matches!(
                error.raw_os_error().map(|code| code as u32),
                Some(
                    ERROR_DEVICE_NOT_CONNECTED
                        | ERROR_FILE_NOT_FOUND
                        | ERROR_INVALID_DRIVE
                        | ERROR_NOT_READY
                        | ERROR_PATH_NOT_FOUND
                )
            )
        })
    {
        validate_local_path(path)?;
        return Ok(path.components().collect());
    }
    resolved
}

pub fn real(path: &Path) -> Result<PathBuf> {
    validate_local_path(path)?;
    let mut ancestor = path.to_owned();
    let mut suffix = Vec::new();
    loop {
        match std::fs::symlink_metadata(&ancestor) {
            Ok(_) => break,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => {
                return Err(Error::new(format!(
                    "无法检查资料位置 {}：{error}",
                    ancestor.display()
                )));
            }
        }
        suffix.push(
            ancestor
                .file_name()
                .ok_or_else(|| Error::new("资料位置无效。"))?
                .to_owned(),
        );
        require(ancestor.pop(), "无法解析资料位置。")?;
    }
    // Canonicalization must follow an existing link, including a dangling one. Treating
    // dangling links or inaccessible ancestors as absent would invent a different path.
    let canonical = std::fs::canonicalize(&ancestor)
        .map_err(|e| Error::new(format!("无法解析资料位置 {}：{e}", ancestor.display())))?;
    require(canonical.is_dir(), "资料位置指向文件。")?;
    let text = canonical.to_string_lossy();
    let mut resolved = PathBuf::from(text.strip_prefix("\\\\?\\").unwrap_or(&text));
    validate_local_path(&resolved)?;
    for part in suffix.into_iter().rev() {
        resolved.push(part);
    }
    Ok(resolved)
}
fn validate_local_path(path: &Path) -> Result<()> {
    let text = path.to_string_lossy().replace('/', "\\");
    require(
        path.is_absolute()
            && !text.starts_with("\\\\")
            && !text.chars().any(|c| c == '"' || c.is_control()),
        "请选择本机绝对路径，不能含引号或控制字符。",
    )?;
    // Check the raw spelling before Path::components can discard '.' segments and
    // before Win32 trims dots/spaces or interprets device names and alternate streams.
    for part in text.split('\\').skip(1).filter(|part| !part.is_empty()) {
        require(
            valid_child_name(part),
            "资料位置不能含相对路径段、末尾点或空格、设备名或特殊字符。",
        )?;
    }
    Ok(())
}
pub(super) fn invalid_child_char(c: char) -> bool {
    c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\')
}
pub(crate) fn valid_child_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|number| {
                matches!(
                    number,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.chars().any(invalid_child_char)
        && !device
}
pub fn overlap(a: &Path, b: &Path) -> bool {
    let a = a
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    let b = b
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    a == b || a.starts_with(&(b.clone() + "\\")) || b.starts_with(&(a + "\\"))
}
pub fn replace(source: &Path, target: &Path, backup: Option<&Path>) -> Result<()> {
    unsafe {
        let source = wide(source);
        let target_w = wide(target);
        if target.exists() {
            let backup = backup.map(wide);
            if ReplaceFileW(
                target_w.as_ptr(),
                source.as_ptr(),
                backup.as_ref().map_or(std::ptr::null(), |b| b.as_ptr()),
                0,
                std::ptr::null(),
                std::ptr::null(),
            ) == 0
            {
                return Err(os_error("原子保存失败"));
            }
        } else if MoveFileExW(source.as_ptr(), target_w.as_ptr(), 8) == 0 {
            return Err(os_error("保存文件失败"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_only_ordinary_windows_separators() {
        assert_eq!(
            path_string(Path::new(r"C:\Apps/bin\app.exe")),
            r"C:\Apps\bin\app.exe"
        );
        assert_eq!(
            path_string(Path::new(r"\\server\share/folder")),
            r"\\server\share\folder"
        );
        assert_eq!(path_string(Path::new(r"C:\Apps/../bin")), r"C:\Apps\..\bin");
        for path in [
            r"\\?\C:\Apps/bin",
            r"\\.\C:\Apps/bin",
            "https://example.com/a",
        ] {
            assert_eq!(path_string(Path::new(path)), path);
        }
    }

    #[test]
    fn locates_packaged_and_legacy_desktop_data() {
        let temp = tempfile::tempdir().unwrap();
        let packaged = temp.path().join("packaged");
        let roaming = temp.path().join("roaming");
        let locate = || chatgpt_desktop_directory(Some(&packaged), Some(&roaming));
        assert!(locate().is_none());
        std::fs::create_dir_all(roaming.join("Codex")).unwrap();
        assert_eq!(locate(), Some(roaming.join("Codex")));
        std::fs::create_dir_all(packaged.join("ChatGPT")).unwrap();
        assert_eq!(locate(), Some(packaged.join("ChatGPT")));
        std::fs::create_dir_all(packaged.join("Codex")).unwrap();
        assert_eq!(locate(), Some(packaged.join("Codex")));
    }
}
