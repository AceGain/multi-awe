use super::ffi::*;
use crate::error::{Error, Result, require};
use std::path::{Path, PathBuf};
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
            Err(error) => return Err(error.into()),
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
    let canonical = std::fs::canonicalize(ancestor)?;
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
