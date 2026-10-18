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

fn template(app: &str, source: bool) -> Result<&'static [u8]> {
    match (app, source) {
        (CHATGPT, true) => Ok(include_bytes!("../../../assets/lobe/chatgpt-source.ico")),
        (ANTIGRAVITY, true) => Ok(include_bytes!(
            "../../../assets/lobe/antigravity-source.ico"
        )),
        (CHATGPT, false) => Ok(include_bytes!("../../../assets/lobe/chatgpt.ico")),
        (ANTIGRAVITY, false) => Ok(include_bytes!("../../../assets/lobe/antigravity.ico")),
        (CLAUDE, _) => Ok(include_bytes!("../../../assets/lobe/claude.ico")),
        _ => Err(Error::new("没有对应应用的品牌图标。")),
    }
}

fn publish(path: &Path, write: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = write(&temp).and_then(|()| super::paths::replace(&temp, path, None));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn ensure(data: &Path, profile: &Profile) -> Result<PathBuf> {
    let source = profile.source == "default";
    let template = template(&profile.app, source)?;
    let tone = if source {
        "brand".to_owned()
    } else {
        let hex = profile
            .color
            .strip_prefix('#')
            .filter(|hex| hex.len() == 6 && hex.bytes().all(|c| c.is_ascii_hexdigit()))
            .ok_or_else(|| Error::new("颜色无效。"))?;
        hex.to_ascii_lowercase()
    };
    let dir = data.join("assets");
    let hash = format!("{:x}", Sha256::digest(template));
    let path = dir.join(format!("lobe-{}-{}-{tone}.ico", profile.app, &hash[..16]));
    if !path.is_file() {
        fs::create_dir_all(&dir)?;
        publish(&path, |temp| {
            if source {
                Ok(fs::write(temp, template)?)
            } else {
                recolor_bytes(template, temp, &profile.color)
            }
        })
        .or_else(|error| if path.is_file() { Ok(()) } else { Err(error) })?;
    }
    Ok(path)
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

// Shortcuts copied off the desktop may still refer to this shared cache path.
pub(super) fn refresh_legacy_icons(data: &Path) -> Result<()> {
    // SHA-256 of the original chatgpt.ico shipped for MultiAWE desktop links.
    const LEGACY_SHA256: &str = "56b60f54c33d204eb6c0bfea1283fc3e82c0d3966d428fe98176a2335d2fe57c";
    const MONO_CHATGPT: &str = "321b13a236c9da2d739d6ff4714181d8d31c2dee587457434e1c39acdbcba51f";
    const GREEN_CHATGPT: &str = "211d44b5641870aa7eb70dcd785b562fe94ba66c645e9b6b1514d81e357b929f";
    const PADDED_CHATGPT: &str = "74f8efb5121e7d475f7aaba106b5e813b0ab8f9875b5e141f1e6480587cf622b";
    const MONO_ANTIGRAVITY: &str =
        "840b955f9a1682ccfdc23e06427d359e4b59e7dc765228c67f844e66cc0232d1";
    let assets = data.join("assets");
    refresh_cached_shortcut(
        &assets.join("chatgpt-shortcut.ico"),
        &[LEGACY_SHA256],
        template(CHATGPT, false)?,
    )?;
    let flat = |app: &str, hash: &str| assets.join(format!("lobe-{app}-{}-brand.ico", &hash[..16]));
    let chatgpt = template(CHATGPT, true)?;
    // Successive releases could have updated the pixels at the original path.
    refresh_cached_shortcut(
        &flat(CHATGPT, MONO_CHATGPT),
        &[MONO_CHATGPT, GREEN_CHATGPT, PADDED_CHATGPT],
        chatgpt,
    )?;
    // A pin created from an official source window can reference our ICO while
    // keeping the vendor's launch command and shortcut properties.
    let group = shell_prefix(&crate::identity::source_taskbar_id("ChatGPT"));
    for (name_hash, allowed) in [
        (GREEN_CHATGPT, &[GREEN_CHATGPT, PADDED_CHATGPT][..]),
        (PADDED_CHATGPT, &[PADDED_CHATGPT][..]),
    ] {
        let path = flat(CHATGPT, name_hash);
        refresh_cached_shortcut(&path, allowed, chatgpt)?;
        refresh_cached_shortcut(&shell_path(&path, &group), allowed, chatgpt)?;
    }
    refresh_cached_shortcut(
        &flat(ANTIGRAVITY, MONO_ANTIGRAVITY),
        &[MONO_ANTIGRAVITY],
        template(ANTIGRAVITY, true)?,
    )
}

fn refresh_cached_shortcut(
    path: &Path,
    expected_hashes: &[&str],
    replacement: &[u8],
) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.is_symlink() => (),
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    }
    let digest = format!("{:x}", Sha256::digest(fs::read(path)?));
    if expected_hashes.contains(&digest.as_str()) {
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
        let replacement = template(CHATGPT, false).unwrap();
        refresh_cached_shortcut(
            &path,
            &[&format!("{:x}", Sha256::digest(legacy))],
            replacement,
        )
        .unwrap();
        assert_eq!(fs::read(path).unwrap(), replacement);
    }

    #[test]
    fn upgrades_moved_source_shortcuts_without_recoloring_custom_icons() {
        let data = tempfile::tempdir().unwrap();
        let assets = data.path().join("assets");
        fs::create_dir(&assets).unwrap();
        for app in [CHATGPT, ANTIGRAVITY] {
            let old = template(app, false).unwrap();
            let hash = format!("{:x}", Sha256::digest(old));
            let path = assets.join(format!("lobe-{app}-{}-brand.ico", &hash[..16]));
            fs::write(&path, old).unwrap();
            refresh_legacy_icons(data.path()).unwrap();
            assert_eq!(fs::read(&path).unwrap(), template(app, true).unwrap());
            fs::write(&path, b"custom").unwrap();
            refresh_legacy_icons(data.path()).unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"custom");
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
