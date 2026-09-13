use super::ffi::*;
use crate::{
    error::Result,
    models::{ANTIGRAVITY, CHATGPT, Installation},
};
use std::path::{Path, PathBuf};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FindClose, FindFirstFileW, WIN32_FIND_DATAW,
    },
};

pub(crate) const FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";
pub(crate) const ANTIGRAVITY_EXE: &str = "Antigravity.exe";
pub(crate) const CHATGPT_EXE: &str = "ChatGPT.exe";

pub fn for_app(app: &str) -> Option<Installation> {
    match app {
        CHATGPT => detect(),
        ANTIGRAVITY => detect_antigravity(),
        _ => None,
    }
}

pub(crate) fn executable_name(app: &str) -> &'static str {
    if app == ANTIGRAVITY {
        ANTIGRAVITY_EXE
    } else {
        CHATGPT_EXE
    }
}

pub(crate) fn is_app_executable(name: &str) -> bool {
    [CHATGPT_EXE, ANTIGRAVITY_EXE]
        .iter()
        .any(|app| name.eq_ignore_ascii_case(app))
}

fn detect_antigravity() -> Option<Installation> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let app_paths = r"Software\Microsoft\Windows\CurrentVersion\App Paths\Antigravity.exe";
    let registered = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .filter_map(|key| {
            super::paths::registry_string(key, app_paths, "")
                .map(|value| PathBuf::from(value.to_string_lossy().trim_matches('"')))
        });
    let standard = [
        ("LOCALAPPDATA", "Programs/antigravity"),
        ("ProgramFiles", "Antigravity"),
        ("ProgramFiles(x86)", "Antigravity"),
    ]
    .into_iter()
    .filter_map(|(variable, directory)| {
        Some(
            PathBuf::from(std::env::var_os(variable)?)
                .join(directory)
                .join(ANTIGRAVITY_EXE),
        )
    });
    registered
        .chain(standard)
        .find_map(antigravity_installation)
}

fn antigravity_installation(exe: PathBuf) -> Option<Installation> {
    // The standalone desktop app has its own Electron runtime and language server.
    let resources = exe.parent()?.join("resources");
    if !exe.is_absolute()
        || !exe.file_name()?.eq_ignore_ascii_case(ANTIGRAVITY_EXE)
        || !exe.is_file()
        || !resources.join("app.asar").is_file()
        || !resources.join("bin/language_server.exe").is_file()
    {
        return None;
    }
    Some(Installation {
        version: file_version(&exe).unwrap_or_else(|| "unknown".into()),
        path: exe.to_string_lossy().into_owned(),
        family: String::new(),
    })
}

fn file_version(exe: &Path) -> Option<String> {
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VS_FIXEDFILEINFO, VerQueryValueW,
    };
    let exe = wide(exe);
    unsafe {
        let size = GetFileVersionInfoSizeW(exe.as_ptr(), std::ptr::null_mut());
        if size == 0 {
            return None;
        }
        let mut buffer = vec![0u32; (size as usize).div_ceil(4)];
        if GetFileVersionInfoW(exe.as_ptr(), 0, size, buffer.as_mut_ptr().cast()) == 0 {
            return None;
        }
        let mut info = std::ptr::null_mut();
        let mut length = 0;
        if VerQueryValueW(
            buffer.as_ptr().cast(),
            wide("\\").as_ptr(),
            &mut info,
            &mut length,
        ) == 0
            || (length as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
            || info.is_null()
        {
            return None;
        }
        let info = info.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        Some(format!(
            "{}.{}.{}",
            info.dwProductVersionMS >> 16,
            info.dwProductVersionMS & 0xffff,
            info.dwProductVersionLS >> 16
        ))
    }
}

pub(crate) fn chatgpt_alias() -> Result<Option<PathBuf>> {
    // An elevated lifecycle helper must only execute the protected package image.
    if super::process::is_elevated(std::process::id())? {
        return Ok(None);
    }
    let Some(local) = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
    else {
        return Ok(None);
    };
    let path = local
        .join("Microsoft/WindowsApps")
        .join(FAMILY)
        .join("chatgpt-desktop.exe");
    // The Windows SDK reports the reparse tag in dwReserved0 for an exact file lookup.
    const IO_REPARSE_TAG_APPEXECLINK: u32 = 0x8000_001b;
    let registered = unsafe {
        let mut entry = WIN32_FIND_DATAW::default();
        let search = FindFirstFileW(wide(&path).as_ptr(), &mut entry);
        if search == INVALID_HANDLE_VALUE {
            return Ok(None);
        }
        FindClose(search);
        entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            && entry.dwReserved0 == IO_REPARSE_TAG_APPEXECLINK
    };
    Ok(registered.then_some(path))
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetPackagesByPackageFamily(
        family: *const u16,
        count: *mut u32,
        names: *mut *mut u16,
        length: *mut u32,
        buffer: *mut u16,
    ) -> i32;
    fn GetPackagePathByFullName(name: *const u16, length: *mut u32, path: *mut u16) -> i32;
}

pub fn detect() -> Option<Installation> {
    unsafe {
        let family = wide(FAMILY);
        let mut count = 0;
        let mut size = 0;
        let code = GetPackagesByPackageFamily(
            family.as_ptr(),
            &mut count,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
        );
        if count == 0 || (code != 0 && code != 122) {
            return None;
        }
        let mut names = vec![std::ptr::null_mut(); count as usize];
        let mut buffer = vec![0u16; size as usize];
        if GetPackagesByPackageFamily(
            family.as_ptr(),
            &mut count,
            names.as_mut_ptr(),
            &mut size,
            buffer.as_mut_ptr(),
        ) != 0
        {
            return None;
        }
        let mut installations = Vec::new();
        for name in names {
            let full = string(name);
            let mut size = 0;
            GetPackagePathByFullName(name, &mut size, std::ptr::null_mut());
            if size == 0 {
                continue;
            }
            let mut path = vec![0u16; size as usize];
            if GetPackagePathByFullName(name, &mut size, path.as_mut_ptr()) != 0 {
                continue;
            }
            let exe = std::path::PathBuf::from(string(path.as_ptr()))
                .join("app")
                .join("ChatGPT.exe");
            if exe.is_file() {
                let version = full.split('_').nth(1).unwrap_or_default().to_string();
                installations.push(Installation {
                    version,
                    path: exe.to_string_lossy().into_owned(),
                    family: FAMILY.into(),
                });
            }
        }
        installations.sort_by_key(|p| {
            p.version
                .split('.')
                .filter_map(|s| s.parse::<u32>().ok())
                .collect::<Vec<_>>()
        });
        installations.pop()
    }
}
