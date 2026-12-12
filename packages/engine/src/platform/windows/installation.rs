use super::ffi::*;
use crate::{
    error::Result,
    models::{ANTIGRAVITY, CHATGPT, CLAUDE, Installation, SourcePreferences},
};
use std::path::{Path, PathBuf};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FindClose, FindFirstFileW, WIN32_FIND_DATAW,
    },
};

pub(crate) const FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";
pub(crate) const CLAUDE_FAMILY: &str = "Claude_pzs8sxrjxfjjc";
pub(crate) const ANTIGRAVITY_EXE: &str = "Antigravity.exe";
pub(crate) const CHATGPT_EXE: &str = "ChatGPT.exe";
pub(crate) const CLAUDE_EXE: &str = "Claude.exe";

pub fn for_app(app: &str) -> Option<Installation> {
    resolve(None, app)
}

pub(crate) fn resolve(prefs: Option<&SourcePreferences>, app: &str) -> Option<Installation> {
    inspect(prefs, app).ok()
}

type Detection = std::result::Result<Installation, &'static str>;

pub(crate) fn inspect(prefs: Option<&SourcePreferences>, app: &str) -> Detection {
    if let Some(root) = prefs.and_then(|p| p.roots.get(app)) {
        // Do not silently switch a pinned desktop to another installation.
        return from_root(app, Path::new(root)).ok_or("invalidRoot");
    }
    match app {
        CHATGPT => detect_package(FAMILY, CHATGPT_EXE),
        ANTIGRAVITY => detect_antigravity(),
        CLAUDE => detect_package(CLAUDE_FAMILY, CLAUDE_EXE).or_else(|issue| {
            let root = claude_root().ok_or(issue)?;
            from_root(app, &root).ok_or(if root.is_dir() { "incomplete" } else { issue })
        }),
        _ => Err("missing"),
    }
}

pub(crate) fn from_root(app: &str, root: &Path) -> Option<Installation> {
    if !root.is_absolute() || root.to_string_lossy().starts_with(r"\\") || !root.is_dir() {
        return None;
    }
    match app {
        CLAUDE => claude_squirrel_installation(root),
        ANTIGRAVITY => antigravity_installation(root.join(ANTIGRAVITY_EXE)),
        _ => None,
    }
}

pub(crate) fn running_chatgpt_package(processes: &[crate::models::ProcessInfo]) -> bool {
    processes.iter().any(|p| {
        crate::runtime::source_candidate(p, CHATGPT)
            && was_chatgpt_image(Path::new(&p.executable), None)
            && super::process::same_user(p.pid).unwrap_or(false)
    })
}

// A process is only a hint for the directory picker. Never adopt its path automatically.
pub(crate) fn suggestions(
    app: &str,
    installed: Option<&Installation>,
    processes: &[crate::models::ProcessInfo],
) -> Vec<String> {
    if app == CHATGPT {
        return Vec::new();
    }
    let mut roots = Vec::new();
    if app == CLAUDE
        && let Some(root) = claude_root()
    {
        roots.push(root);
    }
    for p in processes.iter().filter(|p| {
        crate::runtime::source_candidate(p, app)
            && super::process::same_user(p.pid).unwrap_or(false)
    }) {
        let Some(dir) = Path::new(&p.executable).parent() else {
            continue;
        };
        let root = match app {
            CLAUDE
                if dir
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("app-")) =>
            {
                dir.parent()
            }
            ANTIGRAVITY => Some(dir),
            _ => None,
        };
        if let Some(root) = root
            && !roots.iter().any(|r| r == root)
        {
            roots.push(root.to_owned());
        }
    }
    roots
        .into_iter()
        .filter_map(|root| {
            let found = from_root(app, &root)?;
            if installed.is_some_and(|i| super::paths::same(&i.path, &found.path)) {
                return None;
            }
            Some(root.to_string_lossy().into_owned())
        })
        .collect()
}

pub(crate) fn executable_name(app: &str) -> &'static str {
    match app {
        ANTIGRAVITY => ANTIGRAVITY_EXE,
        CLAUDE => CLAUDE_EXE,
        _ => CHATGPT_EXE,
    }
}

pub(crate) fn is_app_executable(name: &str) -> bool {
    [CHATGPT_EXE, ANTIGRAVITY_EXE, CLAUDE_EXE]
        .iter()
        .any(|app| name.eq_ignore_ascii_case(app))
}

fn claude_root() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("AnthropicClaude"))
}

// An updater may already have removed the version stored in a desktop link.
pub(super) fn was_claude_image(
    icon: &Path,
    current: Option<&Installation>,
    selected_icon: &Path,
) -> bool {
    if !icon
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(CLAUDE_EXE))
    {
        return false;
    }
    let Some(parent) = icon.parent() else {
        return false;
    };
    let Some(directory) = parent.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let same = |left: &Path, right: &Path| {
        super::paths::same(&left.to_string_lossy(), &right.to_string_lossy())
    };
    if let Some(version) = directory.strip_prefix("app-") {
        return version.split('.').count() >= 3
            && version
                .split('.')
                .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit()))
            && parent.parent().is_some_and(|root| {
                std::env::var_os("LOCALAPPDATA")
                    .is_some_and(|local| same(root, &Path::new(&local).join("AnthropicClaude")))
                    || selected_icon
                        .parent()
                        .filter(|dir| {
                            dir.file_name()
                                .is_some_and(|n| n.to_string_lossy().starts_with("app-"))
                        })
                        .and_then(Path::parent)
                        .is_some_and(|selected| same(root, selected))
            });
    }
    was_packaged_file(icon, current, CLAUDE_FAMILY, Path::new("app/Claude.exe"))
}

pub(super) fn was_chatgpt_image(icon: &Path, current: Option<&Installation>) -> bool {
    was_packaged_file(icon, current, FAMILY, Path::new("app/ChatGPT.exe"))
        || was_packaged_file(
            icon,
            current,
            FAMILY,
            &Path::new("app").join(super::icon::CHATGPT_ICON_PATH),
        )
}

fn was_packaged_file(
    icon: &Path,
    current: Option<&Installation>,
    expected_family: &str,
    relative: &Path,
) -> bool {
    let Some(package) = icon.ancestors().nth(relative.components().count()) else {
        return false;
    };
    let same = |left: &Path, right: &Path| {
        super::paths::same(&left.to_string_lossy(), &right.to_string_lossy())
    };
    if !same(icon, &package.join(relative)) {
        return false;
    }
    let Some(root) = package.parent() else {
        return false;
    };
    let registered_root = current
        .filter(|installed| installed.family == expected_family)
        .and_then(|installed| Path::new(&installed.path).ancestors().nth(3));
    let standard_root =
        std::env::var_os("ProgramFiles").map(|dir| Path::new(&dir).join("WindowsApps"));
    if ![registered_root, standard_root.as_deref()]
        .into_iter()
        .flatten()
        .any(|known| same(root, known))
    {
        return false;
    }
    let Some(full_name) = package.file_name() else {
        return false;
    };
    let mut family = [0u16; 128];
    let mut length = family.len() as u32;
    unsafe {
        PackageFamilyNameFromFullName(wide(full_name).as_ptr(), &mut length, family.as_mut_ptr())
            == 0
            && string(family.as_ptr()).eq_ignore_ascii_case(expected_family)
    }
}

fn claude_squirrel_installation(install: &Path) -> Option<Installation> {
    // Squirrel's top-level Claude.exe is an updater stub. Claude Code also has a
    // claude.exe, so only accept a versioned Electron desktop installation.
    std::fs::read_dir(install)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let directory = entry.file_name();
            let version = directory.to_str()?.strip_prefix("app-")?;
            let parts: Vec<u32> = version
                .split('.')
                .map(str::parse)
                .collect::<std::result::Result<_, _>>()
                .ok()?;
            let exe = entry.path().join(CLAUDE_EXE);
            if parts.len() < 3
                || !exe.is_file()
                || !entry.path().join("resources/app.asar").is_file()
            {
                return None;
            }
            Some((
                parts,
                Installation {
                    version: version.into(),
                    path: exe.to_string_lossy().into_owned(),
                    family: String::new(),
                },
            ))
        })
        .max_by(|left, right| left.0.cmp(&right.0))
        .map(|(_, app)| app)
}

fn detect_antigravity() -> Detection {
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
    let mut issue = "missing";
    for exe in registered.chain(standard) {
        if exe.is_file() {
            issue = "incomplete";
            if let Some(found) = antigravity_installation(exe) {
                return Ok(found);
            }
        }
    }
    Err(issue)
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
    package_alias(FAMILY, "chatgpt-desktop.exe")
}

pub(crate) fn claude_alias() -> Result<Option<PathBuf>> {
    package_alias(CLAUDE_FAMILY, "claude-desktop.exe")
}

fn package_alias(family: &str, alias: &str) -> Result<Option<PathBuf>> {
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
    let path = local.join("Microsoft/WindowsApps").join(family).join(alias);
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
    fn PackageFamilyNameFromFullName(full: *const u16, length: *mut u32, family: *mut u16) -> i32;
}

pub fn detect() -> Option<Installation> {
    detect_package(FAMILY, CHATGPT_EXE).ok()
}

fn detect_package(family: &str, executable: &str) -> Detection {
    unsafe {
        let family_wide = wide(family);
        let mut count = 0;
        let mut size = 0;
        let code = GetPackagesByPackageFamily(
            family_wide.as_ptr(),
            &mut count,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
        );
        if code != 0 && code != 122 {
            return Err("registration");
        }
        if count == 0 {
            return Err("missing");
        }
        let mut names = vec![std::ptr::null_mut(); count as usize];
        let mut buffer = vec![0u16; size as usize];
        if GetPackagesByPackageFamily(
            family_wide.as_ptr(),
            &mut count,
            names.as_mut_ptr(),
            &mut size,
            buffer.as_mut_ptr(),
        ) != 0
        {
            return Err("registration");
        }
        let mut installations = Vec::new();
        for name in names
            .into_iter()
            .take(count as usize)
            .filter(|ptr| !ptr.is_null())
        {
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
                .join(executable);
            if exe.is_file() {
                let version = full.split('_').nth(1).unwrap_or_default().to_string();
                installations.push(Installation {
                    version,
                    path: exe.to_string_lossy().into_owned(),
                    family: family.into(),
                });
            }
        }
        installations.sort_by_key(|p| {
            p.version
                .split('.')
                .filter_map(|s| s.parse::<u32>().ok())
                .collect::<Vec<_>>()
        });
        installations.pop().ok_or("incomplete")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_squirrel_chooses_latest_complete_desktop_installation() {
        let base = tempfile::tempdir().unwrap();
        for (version, has_resources) in [("1.9.0", true), ("1.11.0", true), ("2.0.0", false)] {
            let dir = base.path().join(format!("app-{version}"));
            std::fs::create_dir_all(dir.join("resources")).unwrap();
            std::fs::write(dir.join(CLAUDE_EXE), []).unwrap();
            if has_resources {
                std::fs::write(dir.join("resources/app.asar"), []).unwrap();
            }
        }
        std::fs::write(base.path().join(CLAUDE_EXE), []).unwrap();
        let found = claude_squirrel_installation(base.path()).unwrap();
        assert_eq!(found.version, "1.11.0");
        assert_eq!(
            Path::new(&found.path),
            base.path().join("app-1.11.0").join(CLAUDE_EXE)
        );
        assert!(found.family.is_empty());
    }
}
