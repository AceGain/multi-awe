use super::ffi::*;
use crate::models::Installation;
use std::os::windows::io::{AsRawHandle, BorrowedHandle};
use windows_sys::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_SUCCESS};

pub(crate) const FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";

pub fn for_app(app: &str) -> Option<Installation> {
    match app {
        "chatgpt" => detect(),
        "opencode" => detect_opencode(),
        _ => None,
    }
}

/// Official per-user Electron installer. Tauri releases do not expose this isolation API.
pub fn detect_opencode() -> Option<Installation> {
    let directory = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
        .join("Programs/ai.opencode.desktop");
    let exe = directory.join("OpenCode.exe");
    let resources = directory.join("resources");
    if !exe.is_file() || !resources.join("app.asar").is_file() {
        return None;
    }
    let version = std::fs::read_to_string(resources.join("opencode-cli.version")).ok()?;
    Some(Installation {
        version: version.trim().into(),
        path: exe.to_string_lossy().into_owned(),
        family: "ai.opencode.desktop".into(),
    })
}

pub fn check_opencode_isolation(installation: &Installation) -> crate::error::Result<()> {
    use std::io::Read;
    let mut file = std::fs::File::open(
        std::path::Path::new(&installation.path)
            .parent()
            .unwrap()
            .join("resources/app.asar"),
    )?;
    let marker = b"OPENCODE_DESKTOP_TEST_ROOT";
    let mut tail = Vec::new();
    let mut buffer = [0u8; 65536];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        tail.extend_from_slice(&buffer[..count]);
        if tail.windows(marker.len()).any(|w| w == marker) {
            return Ok(());
        }
        tail.drain(..tail.len().saturating_sub(marker.len() - 1));
    }
    Err(crate::error::Error::new(
        "此 OpenCode 版本未提供所需的资料隔离入口，无法启动独立实例。",
    ))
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
    fn GetPackageFamilyName(process: Handle, length: *mut u32, name: *mut u16) -> i32;
}

pub(crate) fn is_chatgpt_process(process: BorrowedHandle<'_>, installed: &Installation) -> bool {
    let process = process.as_raw_handle();
    let mut name = [0u16; 65];
    let mut length = name.len() as u32;
    let status = unsafe { GetPackageFamilyName(process, &mut length, name.as_mut_ptr()) };
    match status as u32 {
        ERROR_SUCCESS if !unsafe { string(name.as_ptr()) }.eq_ignore_ascii_case(FAMILY) => {
            return false;
        }
        // UAC can start the Store executable directly without a package identity.
        ERROR_SUCCESS | APPMODEL_ERROR_NO_PACKAGE => {}
        _ => return false,
    }
    unsafe { super::process::image_path(process) }
        .is_some_and(|path| super::paths::same(&path, &installed.path))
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
