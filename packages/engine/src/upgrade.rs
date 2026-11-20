use crate::{
    error::{Error, Result, require},
    logging,
    models::ProcessInfo,
    platform::windows::{ffi::*, launcher, process},
    profiles,
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    ffi::c_void,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
};

const PREPARE: &str = "--appearance-upgrade-prepare";
const WORKER: &str = "--appearance-upgrade-worker";
const FINISH: &str = "--appearance-upgrade-finish";
const SYNCHRONIZE: u32 = 0x0010_0000;
const EVENT_MODIFY_STATE: u32 = 2;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateEventW(
        attributes: *const c_void,
        manual: i32,
        initial: i32,
        name: *const u16,
    ) -> Handle;
    fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> Handle;
    fn SetEvent(event: Handle) -> i32;
    fn WaitForMultipleObjects(count: u32, handles: *const Handle, all: i32, timeout: u32) -> u32;
    fn SetLastError(code: u32);
}

#[link(name = "msi")]
unsafe extern "system" {
    fn MsiGetProductInfoExW(
        product: *const u16,
        user: *const u16,
        context: u32,
        property: *const u16,
        value: *mut u16,
        length: *mut u32,
    ) -> u32;
}

fn canonical_text(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    text.trim_start_matches(r"\\?\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn event_name(data: &Path) -> Vec<u16> {
    let data = data.canonicalize().unwrap_or_else(|_| data.to_owned());
    let digest = Sha256::digest(canonical_text(&data));
    wide(format!(r"Local\MultiAWE.AppearanceUpgrade.{digest:x}"))
}

pub fn appearance_paused(data: &Path) -> bool {
    let event = OwnedHandle(unsafe { OpenEventW(SYNCHRONIZE, 0, event_name(data).as_ptr()) });
    !event.0.is_null() && unsafe { WaitForSingleObject(event.0, 0) } == 258
}

pub(crate) fn dispatch(args: &[String]) -> Option<Result<()>> {
    let (mode, args) = args.get(1..)?.split_first()?;
    match (mode.as_str(), args) {
        (PREPARE, [data, old, new, installer]) => Some(prepare(data, old, new, installer)),
        (WORKER, [data, old, new, installer]) => Some(worker(data, old, new, installer)),
        (FINISH, [data]) => Some(finish(Path::new(data))),
        (PREPARE | WORKER | FINISH, _) => Some(Err(Error::new("外观助手升级参数无效。"))),
        _ => None,
    }
}

fn installed_executable(product: &str) -> Option<PathBuf> {
    let id = uuid::Uuid::parse_str(product).ok()?;
    let mut value = vec![0u16; 32_768];
    let mut len = value.len() as u32;
    let code = unsafe {
        MsiGetProductInfoExW(
            wide(format!("{{{id}}}")).as_ptr(),
            std::ptr::null(),
            4, // MSIINSTALLCONTEXT_MACHINE
            wide("InstallLocation").as_ptr(),
            value.as_mut_ptr(),
            &mut len,
        )
    };
    if code != 0 || len == 0 {
        return None;
    }
    let dir = PathBuf::from(String::from_utf16_lossy(&value[..len as usize]));
    let exe = dir.join("multi-awe.exe");
    (dir.is_absolute() && exe.is_file()).then_some(exe)
}

fn prepare(data: &str, previous_products: &str, new: &str, installer: &str) -> Result<()> {
    let Some(old) = previous_products.split(';').find_map(installed_executable) else {
        return Ok(());
    };
    if appearance_paused(Path::new(data)) {
        return Ok(());
    }
    let child = launcher::hidden(&std::env::current_exe()?)
        .args([WORKER, data])
        .arg(old)
        .args([new, installer])
        .stdout(Stdio::piped())
        .spawn()?;
    // InstallValidate must wait until the helper handles have been released.
    child.stdout.expect("piped stdout").read_exact(&mut [0])?;
    Ok(())
}

fn finish(data: &Path) -> Result<()> {
    let event =
        OwnedHandle(unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, event_name(data).as_ptr()) });
    if !event.0.is_null() {
        require(unsafe { SetEvent(event.0) } != 0, "无法恢复窗口外观助手。")?;
    }
    Ok(())
}

#[derive(Hash, PartialEq, Eq)]
struct AppearanceTarget {
    profile: String,
    pid: u32,
    created: String,
}

fn target(helper: &ProcessInfo, exe: &str, data: &str) -> Option<AppearanceTarget> {
    if canonical_text(Path::new(&helper.executable)) != exe {
        return None;
    }
    let args = crate::parse_windows_args(&helper.command);
    let [
        _,
        mode,
        data_flag,
        dir,
        profile_flag,
        profile,
        pid_flag,
        pid,
        created_flag,
        created,
    ] = args.as_slice()
    else {
        return None;
    };
    if [mode, data_flag, profile_flag, pid_flag, created_flag].map(String::as_str)
        != [
            "--appearance-helper",
            "--data-dir",
            "--profile",
            "--pid",
            "--created",
        ]
        || uuid::Uuid::parse_str(profile).is_err()
        || canonical_text(&Path::new(dir).canonicalize().ok()?) != data
    {
        return None;
    }
    Some(AppearanceTarget {
        profile: profile.clone(),
        pid: pid.parse().ok()?,
        created: created.clone(),
    })
}

fn instance_tray(helper: &ProcessInfo, exe: &str, data: &str) -> bool {
    if canonical_text(Path::new(&helper.executable)) != exe {
        return false;
    }
    let args = crate::parse_windows_args(&helper.command);
    matches!(args.as_slice(), [_, mode, dir] if mode == "--instance-trays"
        && Path::new(dir).canonicalize().is_ok_and(|path| canonical_text(&path) == data))
}

fn worker(data: &str, old: &str, new: &str, installer: &str) -> Result<()> {
    let (data, old, new) = (Path::new(data), Path::new(old), Path::new(new));
    require(
        data.is_absolute()
            && [old, new].into_iter().all(|exe| {
                exe.is_absolute()
                    && exe
                        .file_name()
                        .is_some_and(|name| name.eq_ignore_ascii_case("multi-awe.exe"))
            }),
        "MultiAWE 安装路径无效。",
    )?;
    let old_text = canonical_text(&old.canonicalize()?);
    let data_text = canonical_text(&data.canonicalize()?);
    let installer = installer
        .parse()
        .map_err(|_| Error::new("安装进程 ID 无效。"))?;
    // Keep the original installer handle so cancellation also restores the old helpers.
    let installer = OwnedHandle(unsafe { OpenProcess(SYNCHRONIZE, 0, installer) });
    require(!installer.0.is_null(), "无法监控安装进程。")?;
    let name = event_name(data);
    let event = OwnedHandle(unsafe {
        SetLastError(0);
        CreateEventW(std::ptr::null(), 1, 0, name.as_ptr())
    });
    let event_status = std::io::Error::last_os_error();
    require(!event.0.is_null(), "无法暂停窗口外观助手。")?;
    if event_status.raw_os_error() == Some(183) {
        std::io::stdout().write_all(&[1])?;
        return Ok(());
    }

    let mut resume = HashSet::new();
    let mut resume_tray = false;
    for helper in process::scan()? {
        if instance_tray(&helper, &old_text, &data_text) {
            match process::terminate(helper.pid, &helper.created_at) {
                Ok(()) => resume_tray = true,
                Err(error) => {
                    let _ = logging::write(data, None, "appearanceUpgrade", &error.message);
                }
            }
            continue;
        }
        let Some(instance) = target(&helper, &old_text, &data_text) else {
            continue;
        };
        match process::terminate(helper.pid, &helper.created_at) {
            Ok(()) => {
                resume.insert(instance);
            }
            Err(error) => {
                let _ = logging::write(
                    data,
                    Some(&instance.profile),
                    "appearanceUpgrade",
                    &error.message,
                );
            }
        }
    }
    let mut status = std::io::stdout();
    let _ = status.write_all(&[1]);
    let _ = status.flush();
    if resume.is_empty() && !resume_tray {
        return Ok(());
    }

    let handles = [event.0, installer.0];
    let completed = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, u32::MAX) } == 0;
    drop(event);
    let exe = if completed { new } else { old };
    if resume_tray
        && let Err(error) = launcher::hidden(exe)
            .arg("--instance-trays")
            .arg(data)
            .spawn()
    {
        let _ = logging::write(data, None, "appearanceUpgrade", &error.to_string());
    }
    for instance in resume {
        if profiles::alive(instance.pid, &instance.created)
            && let Err(error) = launcher::appearance(
                exe,
                data,
                &instance.profile,
                instance.pid,
                &instance.created,
            )
        {
            let _ = logging::write(
                data,
                Some(&instance.profile),
                "appearanceUpgrade",
                &error.message,
            );
        }
    }
    Ok(())
}
