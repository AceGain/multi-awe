use crate::{
    error::{Error, Result, require},
    models::{ANTIGRAVITY, CHATGPT, CLAUDE, Profile},
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Cursor,
    path::{Path, PathBuf},
};

fn template(app: &str) -> Result<&'static [u8]> {
    match app {
        CHATGPT => Ok(include_bytes!("../../../assets/lobe/chatgpt.ico")),
        ANTIGRAVITY => Ok(include_bytes!("../../../assets/lobe/antigravity.ico")),
        CLAUDE => Ok(include_bytes!("../../../assets/lobe/claude.ico")),
        _ => Err(Error::new("没有对应应用的品牌图标。")),
    }
}

fn publish(path: &Path, write: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    // A taskbar cache name already contains two hashes. Appending a UUID can
    // exceed MAX_PATH in MoveFileExW even when the final icon fits.
    let temp = path.with_file_name(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = write(&temp).and_then(|()| super::paths::replace(&temp, path, None));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn ensure(data: &Path, profile: &Profile) -> Result<PathBuf> {
    require(profile.source != "default", "源实例使用原应用的桌面图标。")?;
    let template = template(&profile.app)?;
    let tone = profile
        .color
        .strip_prefix('#')
        .filter(|hex| hex.len() == 6 && hex.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or_else(|| Error::new("颜色无效。"))?
        .to_ascii_lowercase();
    let dir = data.join("assets");
    let hash = format!("{:x}", Sha256::digest(template));
    let path = dir.join(format!("lobe-{}-{}-{tone}.ico", profile.app, &hash[..16]));
    if !path.is_file() {
        fs::create_dir_all(&dir)?;
        publish(&path, |temp| recolor_bytes(template, temp, &profile.color))
            .or_else(|error| if path.is_file() { Ok(()) } else { Err(error) })?;
    }
    Ok(path)
}

pub(super) const CHATGPT_ICON_PATH: &str = "resources/icon-chatgpt.ico";

pub(super) fn source_shortcut(app: &str, executable: PathBuf) -> PathBuf {
    // ChatGPT ships a separate desktop icon. Windows reads the main icon
    // resources of the installed Claude and Antigravity executable directly.
    if app == CHATGPT {
        let icon = executable
            .parent()
            .map(|parent| parent.join(CHATGPT_ICON_PATH));
        if let Some(icon) = icon.filter(|path| path.is_file()) {
            return icon;
        }
    }
    executable
}

fn shell_prefix(taskbar_id: &str) -> String {
    let group = Sha256::digest(taskbar_id.as_bytes());
    format!("taskbar-{group:x}-")
}

fn shell_path(cache: &Path, prefix: &str) -> PathBuf {
    cache.with_file_name(format!(
        "{prefix}{}",
        cache.file_name().unwrap_or_default().to_string_lossy()
    ))
}

pub(super) fn is_cache_name(name: &str, app: &str) -> bool {
    name.strip_prefix(&format!("lobe-{app}-"))
        .and_then(|name| name.strip_suffix(".ico"))
        .and_then(|name| name.split_once('-'))
        .is_some_and(|(hash, tone)| {
            hash.len() == 16
                && hash.bytes().all(|c| c.is_ascii_hexdigit())
                && (tone == "brand"
                    || tone.len() == 6 && tone.bytes().all(|c| c.is_ascii_hexdigit()))
        })
}

pub(super) fn is_shell_name(name: &str, profile: &Profile) -> bool {
    name.strip_prefix(&shell_prefix(&crate::identity::taskbar_id(profile)))
        .is_some_and(|cache| is_cache_name(cache, &profile.app))
}

pub(super) fn shell_resource(cache: &Path, taskbar_id: &str) -> String {
    let pinned = shell_path(cache, &shell_prefix(taskbar_id));
    let path = if pinned.is_file() {
        pinned.as_path()
    } else {
        cache
    };
    format!("{},0", path.display())
}

// Explorer caches taskbar images by path. A group and color always identify
// the same pixels, even after an instance switches away and back to that color.
pub(crate) fn for_shell(data: &Path, profile: &Profile) -> Result<PathBuf> {
    let cache = ensure(data, profile)?;
    let target = shell_path(&cache, &shell_prefix(&crate::identity::taskbar_id(profile)));
    if !target.is_file() {
        publish(&target, |temp| {
            fs::copy(&cache, temp)?;
            Ok(())
        })?;
    }
    Ok(target)
}

// Older independent shortcuts copied off the desktop can refer to this shared cache path.
pub(super) fn refresh_legacy_icons(data: &Path) -> Result<()> {
    // SHA-256 of the original chatgpt.ico shipped for MultiAWE desktop links.
    const LEGACY_SHA256: &str = "56b60f54c33d204eb6c0bfea1283fc3e82c0d3966d428fe98176a2335d2fe57c";
    refresh_cached_shortcut(
        &data.join("assets/chatgpt-shortcut.ico"),
        LEGACY_SHA256,
        template(CHATGPT)?,
    )
}

fn refresh_cached_shortcut(path: &Path, expected_hash: &str, replacement: &[u8]) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.is_symlink() => (),
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    }
    let digest = format!("{:x}", Sha256::digest(fs::read(path)?));
    if digest == expected_hash {
        publish(path, |temp| Ok(fs::write(temp, replacement)?))?;
        super::shortcut::notify_update(path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrades_only_the_exact_old_shared_icon_in_place() {
        let temp = tempfile::tempdir().unwrap();
        let assets = temp.path().join("assets");
        fs::create_dir(&assets).unwrap();
        let path = assets.join("chatgpt-shortcut.ico");
        let legacy = b"old distributed cache";
        fs::write(&path, legacy).unwrap();
        refresh_legacy_icons(temp.path()).unwrap();
        assert_eq!(fs::read(&path).unwrap(), legacy);
        let replacement = template(CHATGPT).unwrap();
        refresh_cached_shortcut(&path, &format!("{:x}", Sha256::digest(legacy)), replacement)
            .unwrap();
        assert_eq!(fs::read(path).unwrap(), replacement);
    }

    #[test]
    fn source_shortcut_uses_the_app_icon_resource_or_the_installed_executable() {
        let temp = tempfile::tempdir().unwrap();
        let executable = temp.path().join("ChatGPT.exe");
        assert_eq!(source_shortcut(CHATGPT, executable.clone()), executable);
        let icon = temp.path().join(CHATGPT_ICON_PATH);
        fs::create_dir_all(icon.parent().unwrap()).unwrap();
        fs::write(&icon, b"application icon").unwrap();
        assert_eq!(source_shortcut(CHATGPT, executable), icon);
        for app in [ANTIGRAVITY, CLAUDE] {
            let executable = temp
                .path()
                .join(super::super::installation::executable_name(app));
            assert_eq!(source_shortcut(app, executable.clone()), executable);
        }
    }
}

pub fn recolor(source: &Path, target: &Path, color: &str) -> Result<()> {
    recolor_bytes(&std::fs::read(source)?, target, color)
}

fn recolor_bytes(input: &[u8], target: &Path, color: &str) -> Result<()> {
    let color = color
        .strip_prefix('#')
        .filter(|hex| hex.len() == 6)
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .ok_or_else(|| Error::new("颜色无效。"))?;
    let rgb = [(color >> 16) as u8, (color >> 8) as u8, color as u8];
    let directory = ico::IconDir::read(Cursor::new(input))?;
    require(!directory.entries().is_empty(), "图标缺少有效尺寸。")?;
    let mut output = ico::IconDir::new(ico::ResourceType::Icon);
    for entry in directory.entries() {
        let image = entry.decode()?;
        let mut rgba = image.rgba_data().to_vec();
        for pixel in rgba.chunks_exact_mut(4) {
            pixel[..3].copy_from_slice(&rgb);
        }
        let image = ico::IconImage::from_rgba_data(image.width(), image.height(), rgba);
        output.add_entry(ico::IconDirEntry::encode_as_png(&image)?);
    }
    let mut bytes = Vec::new();
    output.write(&mut bytes)?;
    for index in 0..directory.entries().len() {
        let entry = 6 + index * 16;
        bytes[entry..entry + 8].copy_from_slice(&input[entry..entry + 8]);
    }
    std::fs::write(target, bytes)?;
    Ok(())
}
