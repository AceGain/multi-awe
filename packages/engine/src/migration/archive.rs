//! Data records inside the encrypted instance bundle. Paths are relative to the two app roots.
use super::{ImportedRoot, MAX_SIZE, Payload, decode, encode, windows};
use crate::{
    error::{Error, Result, require},
    models::Profile,
    platform::windows::paths,
};
use std::{
    fs,
    io::{self, Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

const MAX_PATH_BYTES: usize = 128 * 1024;
const DIR: u64 = u64::MAX;
const ROOTS: &[&str] = &["codex-home", "desktop-data"];
pub(super) const CONFIG_PATH: &str = "codex-home/config.toml";
pub(super) const LOGIN_PATH: &str = "codex-home/secrets/codex_auth.age";

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct Metadata {
    pub note: String,
    pub color: String,
}

pub(super) struct Header {
    pub login: Payload,
    pub metadata: Metadata,
    pub config: Zeroizing<Vec<u8>>,
}

pub(super) fn write_header(
    mut output: impl Write,
    profile: &Profile,
    login: &Payload,
    config: &[u8],
) -> Result<()> {
    let metadata = Metadata {
        note: profile.note.clone(),
        color: profile.color.clone(),
    };
    let metadata = serde_json::to_vec(&metadata)?;
    for bytes in [&encode(login)[..], &metadata, config] {
        output.write_all(&(bytes.len() as u32).to_le_bytes())?;
        output.write_all(bytes)?;
    }
    Ok(())
}

fn read_length(input: &mut impl Read) -> Result<usize> {
    let mut bytes = [0; 4];
    input.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes) as usize)
}

fn read_field(input: &mut impl Read, maximum: usize) -> Result<Zeroizing<Vec<u8>>> {
    let length = read_length(input)?;
    require((1..=maximum).contains(&length), "实例包字段长度无效。")?;
    let mut bytes = Zeroizing::new(vec![0; length]);
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

pub(super) fn read_header(mut input: impl Read) -> Result<Header> {
    let login = decode(&read_field(&mut input, MAX_SIZE)?)?;
    let metadata = serde_json::from_slice(&read_field(&mut input, 4096)?)
        .map_err(|_| Error::new("实例包配置无效。"))?;
    let config = read_field(&mut input, MAX_SIZE)?;
    Ok(Header {
        login,
        metadata,
        config,
    })
}

fn parse_path(path: &str) -> Result<PathBuf> {
    let mut parts = path.split('/');
    let mut relative = PathBuf::from(
        parts
            .next()
            .filter(|part| ROOTS.contains(part))
            .ok_or_else(|| Error::new("实例包资料路径无效。"))?,
    );
    for part in parts {
        require(paths::valid_child_name(part), "实例包资料文件名无效。")?;
        relative.push(part);
    }
    require(
        relative.components().count() > 1 && !is_special(path),
        "实例包资料路径无效。",
    )?;
    Ok(relative)
}

fn is_special(path: &str) -> bool {
    path.eq_ignore_ascii_case(CONFIG_PATH) || path.eq_ignore_ascii_case(LOGIN_PATH)
}

pub(super) fn write_entries(
    mut output: impl Write,
    root: &Path,
    canonical_root: &Path,
) -> Result<()> {
    for root_name in ROOTS {
        let dir = root.join(root_name);
        windows::no_links(&dir)?;
        let mut dirs = vec![(root_name.to_string(), fs::read_dir(&dir)?)];
        while let Some((relative, children)) = dirs.last_mut() {
            let Some(child) = children.next() else {
                dirs.pop();
                continue;
            };
            let child = child?;
            let metadata = child.metadata()?;
            if metadata.file_attributes() & 0x400 != 0 {
                continue;
            }
            let name = child
                .file_name()
                .into_string()
                .map_err(|_| Error::new("实例资料含有无法迁移的文件名。"))?;
            let path = format!("{relative}/{name}");
            if is_special(&path) {
                continue;
            }
            require(path.len() <= MAX_PATH_BYTES, "实例资料路径过长。")?;
            let relative_path = parse_path(&path)?;
            output.write_all(&(path.len() as u32).to_le_bytes())?;
            let child_path = child.path();
            if metadata.is_dir() {
                windows::no_links(&child_path)?;
                output.write_all(&DIR.to_le_bytes())?;
                output.write_all(path.as_bytes())?;
                dirs.push((path, fs::read_dir(child_path)?));
            } else {
                // Open the file itself to guard against a link replacing the scanned entry.
                let source =
                    windows::open_source_file(&child_path, &canonical_root.join(relative_path))?;
                let length = source.metadata()?.len();
                output.write_all(&length.to_le_bytes())?;
                output.write_all(path.as_bytes())?;
                require(
                    io::copy(&mut source.take(length), &mut output)? == length,
                    "实例资料在导出期间发生变化，请重试。",
                )?;
            }
        }
    }
    output.write_all(&0u32.to_le_bytes())?;
    Ok(())
}

pub(super) fn restore_entries(mut input: impl Read, transaction: &mut ImportedRoot) -> Result<()> {
    loop {
        let path_length = read_length(&mut input)?;
        if path_length == 0 {
            require(input.read(&mut [0])? == 0, "实例包结构无效。")?;
            return Ok(());
        }
        require(path_length <= MAX_PATH_BYTES, "实例包资料路径过长。")?;
        let mut length = [0; 8];
        input.read_exact(&mut length)?;
        let length = u64::from_le_bytes(length);
        let mut bytes = vec![0; path_length];
        input.read_exact(&mut bytes)?;
        let path =
            std::str::from_utf8(&bytes).map_err(|_| Error::new("实例包资料路径编码无效。"))?;
        let relative = parse_path(path)?;
        if length == DIR {
            transaction.create_dir(&relative)?;
        } else {
            let mut file = transaction.create_file(&relative)?;
            require(
                io::copy(&mut (&mut input).take(length), &mut file)? == length,
                "实例包资料文件不完整。",
            )?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_archive_paths_to_safe_windows_children() {
        for path in [
            "",
            "../desktop-data/test",
            "desktop-data",
            "desktop-data//test",
            "desktop-data/../test",
            "desktop-data/test/.",
            "desktop-data/C:/test",
            "desktop-data/test:stream",
            "desktop-data/test.",
            "desktop-data/test ",
            "desktop-data/test\\file",
            "desktop-data/NUL.txt",
            "desktop-data/COM¹",
            "codex-home/CONFIG.toml",
            "codex-home/Secrets/codex_auth.age",
            "desktop-data/\0",
        ] {
            assert!(parse_path(path).is_err(), "unexpectedly accepted {path:?}");
        }
        assert_eq!(
            parse_path("codex-home/sessions/资料.jsonl").unwrap(),
            Path::new("codex-home/sessions/资料.jsonl")
        );
    }
}
