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

fn shell_env_path(name: &str) -> Option<PathBuf> {
    use windows_sys::Win32::System::Registry::{
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW,
    };

    // AppsFolder starts the source instance from the shell environment. A manager launched
    // from a different Codex instance can inherit that instance's private overrides.
    let name = wide(name);
    for (key, subkey) in [
        (HKEY_CURRENT_USER, "Environment"),
        (
            HKEY_LOCAL_MACHINE,
            "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
        ),
    ] {
        let subkey = wide(subkey);
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
        let mut size = 0;
        let read = |buffer, size| unsafe {
            RegGetValueW(
                key,
                subkey.as_ptr(),
                name.as_ptr(),
                flags,
                std::ptr::null_mut(),
                buffer,
                size,
            )
        };
        if read(std::ptr::null_mut(), &mut size) == 0 && (2..=65_536).contains(&size) {
            let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
            if read(buffer.as_mut_ptr().cast(), &mut size) == 0 {
                let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
                let path = PathBuf::from(OsString::from_wide(&buffer[..end]));
                if path.is_absolute() {
                    return Some(path);
                }
            }
        }
    }
    None
}

pub(crate) fn source_codex_home() -> Result<PathBuf> {
    shell_env_path("CODEX_HOME")
        .or_else(|| env_path("USERPROFILE").map(|home| home.join(".codex")))
        .ok_or_else(|| Error::new("无法确定源实例的 Codex 资料位置。"))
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

pub(crate) fn source_profile_directory(app: &str) -> Result<PathBuf> {
    let directory = match app {
        "chatgpt" => source_codex_home()
            .ok()
            .filter(|home| home.is_dir())
            .or_else(source_chatgpt_desktop),
        "opencode" => shell_env_path("XDG_DATA_HOME")
            .or_else(|| env_path("USERPROFILE").map(|home| home.join(".local/share")))
            .map(|data| data.join("opencode"))
            .filter(|path| path.is_dir())
            .or_else(|| {
                env_path("APPDATA")
                    .map(|roaming| roaming.join("ai.opencode.desktop"))
                    .filter(|path| path.is_dir())
            }),
        _ => None,
    };
    directory.ok_or_else(|| Error::new("源实例的资料目录尚未初始化，请先启动应用。"))
}

pub(crate) fn validate_source_archive_root(root: &Path) -> Result<()> {
    let package_roaming = env_path("LOCALAPPDATA").map(|local| {
        local
            .join("Packages")
            .join(super::installation::FAMILY)
            .join("LocalCache/Roaming")
    });
    for protected in [
        env_path("USERPROFILE"),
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

pub fn same(a: &str, b: &str) -> bool {
    a.replace('/', "\\")
        .eq_ignore_ascii_case(&b.replace('/', "\\"))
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
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\')
        })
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
