//! Data records inside encrypted instance bundles.
use super::{ExportDirectory, ExportScope, ImportedRoot, MAX_SIZE, StoredLogin, windows};
use crate::{
    error::{Error, Result, require},
    models::Profile,
    platform::windows::paths,
};
use std::{
    fs,
    io::{self, Read, Write},
    os::windows::fs::MetadataExt,
    path::PathBuf,
};
use zeroize::Zeroizing;

const MAX_PATH_BYTES: usize = 128 * 1024;
const DIR: u64 = u64::MAX;
pub(super) const CONFIG_PATH: &str = "codex-home/config.toml";
pub(super) const LOGIN_PATH: &str = "codex-home/secrets/codex_auth.age";
pub(super) const FILE_AUTH_PATH: &str = "codex-home/auth.json";

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct Metadata {
    pub note: String,
    pub color: String,
}

impl Metadata {
    pub(super) fn from_profile(profile: &Profile) -> Self {
        Self {
            note: profile.note.clone(),
            color: profile.color.clone(),
        }
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DataHeader {
    pub app: String,
    pub metadata: Metadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<super::ExportScope>,
}

pub(super) fn write_data_header(mut output: impl Write, profile: &Profile) -> Result<()> {
    let bytes = serde_json::to_vec(&DataHeader {
        app: profile.app.clone(),
        metadata: Metadata::from_profile(profile),
        scope: None,
    })?;
    output.write_all(&(bytes.len() as u32).to_le_bytes())?;
    output.write_all(&bytes)?;
    Ok(())
}

pub(super) fn read_data_header(mut input: impl Read) -> Result<DataHeader> {
    let header: DataHeader = serde_json::from_slice(&read_field(&mut input, 4096)?)
        .map_err(|_| Error::new("实例包配置无效。"))?;
    require(
        matches!(
            header.scope,
            Some(ExportScope::Login | ExportScope::Instance)
        ),
        "凭证包导出范围无效。",
    )?;
    Ok(header)
}

pub(super) fn read_data_only_header(mut input: impl Read) -> Result<(String, Metadata)> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct FlatHeader {
        app: String,
        note: String,
        color: String,
    }
    #[derive(serde::Deserialize)]
    #[serde(untagged)]
    enum Layout {
        Nested(DataHeader),
        Flat(FlatHeader),
    }

    let header: Layout = serde_json::from_slice(&read_field(&mut input, 4096)?)
        .map_err(|_| Error::new("实例包配置无效。"))?;
    match header {
        Layout::Nested(header) => {
            require(header.scope.is_none(), "迁移包格式标记与内容不匹配。")?;
            Ok((header.app, header.metadata))
        }
        Layout::Flat(FlatHeader { app, note, color }) => Ok((app, Metadata { note, color })),
    }
}

pub(super) struct Header {
    pub login: StoredLogin,
    pub metadata: Metadata,
    pub config: Zeroizing<Vec<u8>>,
}

pub(super) fn write_header(
    mut output: impl Write,
    profile: Option<&Profile>,
    login: &StoredLogin,
    config: &[u8],
) -> Result<()> {
    let metadata = Metadata {
        note: profile.map_or_else(String::new, |p| p.note.clone()),
        color: profile.map_or_else(String::new, |p| p.color.clone()),
    };
    let metadata = serde_json::to_vec(&metadata)?;
    for bytes in [&login.encode()[..], &metadata, config] {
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
    let login = StoredLogin::decode(&read_field(&mut input, MAX_SIZE)?)?;
    let metadata = serde_json::from_slice(&read_field(&mut input, 4096)?)
        .map_err(|_| Error::new("实例包配置无效。"))?;
    let config = read_field(&mut input, MAX_SIZE)?;
    Ok(Header {
        login,
        metadata,
        config,
    })
}

fn parse_path(path: &str, roots: &[&str]) -> Result<PathBuf> {
    let mut parts = path.split('/');
    let mut relative = PathBuf::from(
        parts
            .next()
            .filter(|part| roots.contains(part))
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

fn write_directory(mut output: impl Write, path: &str, roots: &[&str]) -> Result<()> {
    parse_path(path, roots)?;
    output.write_all(&(path.len() as u32).to_le_bytes())?;
    output.write_all(&DIR.to_le_bytes())?;
    output.write_all(path.as_bytes())?;
    Ok(())
}

pub(super) fn write_entries(
    mut output: impl Write,
    directories: &[(&str, &ExportDirectory)],
    roots: &[&str],
    allowed_children: Option<(&str, &[&str])>,
) -> Result<()> {
    for &(root_name, root) in directories {
        windows::no_links(&root.path)?;
        if root_name.contains('/') {
            write_directory(&mut output, root_name, roots)?;
        }
        let mut dirs = vec![(root_name.to_string(), fs::read_dir(&root.path)?)];
        while let Some((relative, children)) = dirs.last_mut() {
            let Some(child) = children.next() else {
                dirs.pop();
                continue;
            };
            let child = child?;
            let name = child.file_name();
            if let Some((directory, allowed)) = allowed_children
                && relative == directory
                && !allowed
                    .iter()
                    .any(|entry| name.eq_ignore_ascii_case(*entry))
            {
                continue;
            }
            let metadata = child.metadata()?;
            if metadata.file_attributes() & 0x400 != 0 {
                continue;
            }
            let name = name
                .into_string()
                .map_err(|_| Error::new("实例资料含有无法迁移的文件名。"))?;
            let path = format!("{relative}/{name}");
            if is_special(&path) || path.eq_ignore_ascii_case(FILE_AUTH_PATH) {
                continue;
            }
            require(path.len() <= MAX_PATH_BYTES, "实例资料路径过长。")?;
            let relative_path = parse_path(&path, roots)?;
            output.write_all(&(path.len() as u32).to_le_bytes())?;
            let child_path = child.path();
            if metadata.is_dir() {
                windows::no_links(&child_path)?;
                output.write_all(&DIR.to_le_bytes())?;
                output.write_all(path.as_bytes())?;
                dirs.push((path, fs::read_dir(child_path)?));
            } else {
                // Open the file itself to guard against a link replacing the scanned entry.
                let source = root.open(relative_path.strip_prefix(root_name).unwrap())?;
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

pub(super) fn restore_entries(
    mut input: impl Read,
    transaction: &mut ImportedRoot,
    roots: &[&str],
    file_login: bool,
) -> Result<()> {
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
        let relative = parse_path(path, roots)?;
        require(
            !file_login || !path.eq_ignore_ascii_case(FILE_AUTH_PATH),
            "实例包包含重复的登录文件。",
        )?;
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
    use std::path::Path;

    #[test]
    fn desktop_headers_reject_scope_and_layout_confusion() {
        let field = |value: serde_json::Value| {
            let bytes = serde_json::to_vec(&value).unwrap();
            [(bytes.len() as u32).to_le_bytes().as_slice(), &bytes].concat()
        };
        let nested = |scope| {
            field(serde_json::json!({
                "app": "claude", "metadata": {"note": "note", "color": "#123456"}, "scope": scope,
            }))
        };
        for scope in ["login", "instance"] {
            assert!(read_data_header(nested(Some(scope)).as_slice()).is_ok());
            assert!(read_data_only_header(nested(Some(scope)).as_slice()).is_err());
        }
        let data_only = nested(None::<&str>);
        assert!(read_data_only_header(data_only.as_slice()).is_ok());
        assert!(read_data_header(data_only.as_slice()).is_err());
        let invalid_scope = nested(Some("data"));
        assert!(read_data_only_header(invalid_scope.as_slice()).is_err());
        assert!(read_data_header(invalid_scope.as_slice()).is_err());

        let flat = serde_json::json!({"app": "claude", "note": "note", "color": "#123456"});
        assert!(read_data_only_header(field(flat.clone()).as_slice()).is_ok());
        assert!(read_data_header(field(flat.clone()).as_slice()).is_err());
        for key in ["scope", "metadata"] {
            let mut ambiguous = flat.clone();
            ambiguous[key] = serde_json::Value::Null;
            assert!(read_data_only_header(field(ambiguous).as_slice()).is_err());
        }
    }

    #[test]
    fn restricts_archive_paths_to_safe_windows_children() {
        let roots = ["codex-home", "desktop-data"];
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
            assert!(
                parse_path(path, &roots).is_err(),
                "unexpectedly accepted {path:?}"
            );
        }
        assert_eq!(
            parse_path("codex-home/sessions/资料.jsonl", &roots).unwrap(),
            Path::new("codex-home/sessions/资料.jsonl")
        );
    }
}
