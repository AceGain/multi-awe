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

fn brand(app: &str) -> Result<&'static [u8]> {
    match app {
        CHATGPT => Ok(include_bytes!("../../../assets/lobe/chatgpt.ico")),
        ANTIGRAVITY => Ok(include_bytes!("../../../assets/lobe/antigravity.ico")),
        CLAUDE => Ok(include_bytes!("../../../assets/lobe/claude.ico")),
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
    let template = brand(&profile.app)?;
    let tone = if profile.source == "default" {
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
            if profile.source == "default" {
                Ok(fs::write(temp, template)?)
            } else {
                recolor_bytes(template, temp, &profile.color)
            }
        })
        .or_else(|error| if path.is_file() { Ok(()) } else { Err(error) })?;
    }
    Ok(path)
}

// Shortcuts copied off the desktop may still refer to this shared cache path.
pub(super) fn refresh_legacy_chatgpt(data: &Path) -> Result<()> {
    // SHA-256 of the original chatgpt.ico shipped for MultiAWE desktop links.
    const LEGACY_SHA256: &str = "56b60f54c33d204eb6c0bfea1283fc3e82c0d3966d428fe98176a2335d2fe57c";
    refresh_cached_shortcut(data, LEGACY_SHA256)
}

fn refresh_cached_shortcut(data: &Path, expected_hash: &str) -> Result<()> {
    let path = data.join("assets/chatgpt-shortcut.ico");
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() && !meta.is_symlink() => (),
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    }
    if format!("{:x}", Sha256::digest(fs::read(&path)?)) == expected_hash {
        publish(&path, |temp| Ok(fs::write(temp, brand(CHATGPT)?)?))?;
        super::shortcut::notify_update(&path);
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
        refresh_legacy_chatgpt(temp.path()).unwrap();
        assert_eq!(fs::read(&path).unwrap(), legacy);
        refresh_cached_shortcut(temp.path(), &format!("{:x}", Sha256::digest(legacy))).unwrap();
        assert_eq!(fs::read(path).unwrap(), brand(CHATGPT).unwrap());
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
