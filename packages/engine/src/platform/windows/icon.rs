use crate::{
    error::{Error, Result, require},
    models::{ANTIGRAVITY, Installation, Profile},
};
use std::{
    io::Cursor,
    path::{Path, PathBuf},
};

pub(crate) fn ensure_shortcut(data: &Path) -> Result<PathBuf> {
    let dir = data.join("assets");
    let target = dir.join("chatgpt-shortcut.ico");
    if !target.is_file() {
        std::fs::create_dir_all(&dir)?;
        let temp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let result = std::fs::write(&temp, include_bytes!("../../../assets/chatgpt.ico"))
            .map_err(Error::from)
            .and_then(|()| super::paths::replace(&temp, &target, None));
        if let Err(error) = result {
            let _ = std::fs::remove_file(&temp);
            if !target.is_file() {
                return Err(error);
            }
        }
    }
    Ok(target)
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

pub fn ensure(data: &Path, profile: &Profile, installation: &Installation) -> Result<PathBuf> {
    let dir = data.join("assets");
    std::fs::create_dir_all(&dir)?;
    let target = dir.join(format!(
        "{}-{}-{}-rust.ico",
        profile.id,
        profile.color.trim_start_matches('#').to_lowercase(),
        installation.version
    ));
    if target.is_file() {
        return Ok(target);
    }
    let executable = Path::new(&installation.path);
    let input = if profile.app == ANTIGRAVITY {
        executable_icon(executable)?
    } else {
        let source = executable
            .with_file_name("resources")
            .join("chatgpt-app-light.ico");
        match std::fs::read(source) {
            Ok(bytes) => bytes,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::NotFound
                ) =>
            {
                include_bytes!("../../../assets/chatgpt-app-light.ico").to_vec()
            }
            Err(error) => return Err(error.into()),
        }
    };
    let temp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = recolor_bytes(&input, &temp, &profile.color)
        .and_then(|()| super::paths::replace(&temp, &target, None));
    if result.is_err() {
        let _ = std::fs::remove_file(temp);
        result?;
    }
    Ok(target)
}

fn executable_icon(executable: &Path) -> Result<Vec<u8>> {
    use super::ffi::{FreeLibrary, wide};
    use windows_sys::Win32::{
        Foundation::HMODULE,
        System::LibraryLoader::{
            EnumResourceNamesW, FindResourceW, LOAD_LIBRARY_AS_DATAFILE,
            LOAD_LIBRARY_AS_IMAGE_RESOURCE, LoadLibraryExW, LoadResource, LockResource,
            SizeofResource,
        },
    };

    struct Resources(HMODULE);
    impl Drop for Resources {
        fn drop(&mut self) {
            unsafe { FreeLibrary(self.0) };
        }
    }
    let resources = Resources(unsafe {
        LoadLibraryExW(
            wide(executable).as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE,
        )
    });
    require(!resources.0.is_null(), "无法读取 Antigravity 图标资源。")?;
    let read = |resource: windows_sys::Win32::Foundation::HRSRC| -> Option<&[u8]> {
        if resource.is_null() {
            return None;
        }
        let data = unsafe { LockResource(LoadResource(resources.0, resource)) };
        let size = unsafe { SizeofResource(resources.0, resource) } as usize;
        if data.is_null() || size == 0 {
            return None;
        }
        Some(unsafe { std::slice::from_raw_parts(data.cast(), size) })
    };
    unsafe extern "system" fn first_group(
        module: HMODULE,
        kind: *const u16,
        name: *const u16,
        target: isize,
    ) -> i32 {
        unsafe {
            *(target as *mut windows_sys::Win32::Foundation::HRSRC) =
                FindResourceW(module, name, kind)
        };
        0
    }
    let mut group = std::ptr::null_mut();
    unsafe {
        EnumResourceNamesW(
            resources.0,
            14 as *const u16,
            Some(first_group),
            (&mut group as *mut _) as isize,
        )
    };
    let group = read(group).ok_or_else(|| Error::new("Antigravity 缺少图标资源。"))?;
    require(group.len() >= 6, "图标目录损坏。")?;
    let count = u16::from_le_bytes([group[4], group[5]]) as usize;
    require(count > 0 && group.len() >= 6 + count * 14, "图标目录损坏。")?;
    // PE group icons store resource IDs where an ICO file stores frame offsets.
    let mut entries = group[..6].to_vec();
    let mut images = Vec::new();
    for entry in group[6..].chunks_exact(14).take(count) {
        let id = u16::from_le_bytes([entry[12], entry[13]]);
        let frame =
            unsafe { FindResourceW(resources.0, id as usize as *const u16, 3 as *const u16) };
        let frame = read(frame).ok_or_else(|| Error::new("Antigravity 图标帧缺失。"))?;
        let offset = (6 + count * 16 + images.len()) as u32;
        entries.extend_from_slice(&entry[..8]);
        entries.extend_from_slice(&(frame.len() as u32).to_le_bytes());
        entries.extend_from_slice(&offset.to_le_bytes());
        images.extend_from_slice(frame);
    }
    entries.extend(images);
    Ok(entries)
}
