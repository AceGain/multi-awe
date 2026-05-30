//! Package activation ABI is version-sensitive. Keep this adapter isolated and live-tested.
use super::ffi::*;
use crate::{
    error::{Error, Result},
    models::{Installation, ProcessInfo, Profile},
};
use std::{
    ffi::c_void,
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
};
pub fn hidden(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    command
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

pub(crate) fn configure_proxy(command: &mut Command, proxy: Option<&str>) {
    for key in [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
    ] {
        command.env_remove(key);
    }
    if let Some(proxy) = proxy {
        command.arg(format!("--proxy-server={proxy}"));
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
            command.env(key, proxy);
        }
        command.env("NO_PROXY", "localhost,127.0.0.1,::1");
    } else {
        command.arg("--no-proxy-server");
    }
}

pub(crate) fn run_chatgpt_admin(exe: &Path, data: &Path, id: &str, action: &str) -> Result<()> {
    use windows_sys::Win32::UI::Shell::{
        SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
    };

    let _apartment = Apartment::new()?;
    let verb = wide("runas");
    let executable = wide(exe);
    let user = super::process::current_user_sid()?;
    let data = data.display().to_string();
    let quoted_end = "\\".repeat(data.chars().rev().take_while(|&c| c == '\\').count());
    let parameters = wide(format!(
        "--chatgpt-admin {action} --data-dir \"{data}{quoted_end}\" --profile {id} --user {user}"
    ));
    let mut execute = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC | SEE_MASK_NOCLOSEPROCESS,
        lpVerb: verb.as_ptr(),
        lpFile: executable.as_ptr(),
        lpParameters: parameters.as_ptr(),
        nShow: 0,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut execute) } == 0 {
        let error = std::io::Error::last_os_error();
        return Err(Error::new(if error.raw_os_error() == Some(1223) {
            "已取消 ChatGPT 的管理员授权。".into()
        } else {
            format!("无法以管理员身份运行 ChatGPT 助手：{error}")
        }));
    }
    let handle = OwnedHandle(execute.hProcess);
    crate::error::require(!handle.0.is_null(), "未能启动 ChatGPT 管理员助手。")
}

struct Module(Handle);
impl Drop for Module {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}
pub(crate) fn start_chatgpt(
    installation: &Installation,
    exe: &Path,
    data: &Path,
    profile: &Profile,
) -> Result<()> {
    if profile.source == "default" {
        return default_app(installation);
    }
    packaged(installation, exe, data, &profile.id)
        .map_err(|e| Error::new(format!("无法激活 ChatGPT 的 MSIX 启动助手：{e}")))
}

pub fn packaged(installation: &Installation, exe: &Path, data: &Path, id: &str) -> Result<()> {
    packaged_helper(
        installation,
        exe,
        &format!(
            "--package-launch --data-dir \"{}\" --profile {id}",
            data.display()
        ),
    )
}

pub(crate) fn reopen(
    installation: &Installation,
    exe: &Path,
    data: &Path,
    id: &str,
    target: &ProcessInfo,
) -> Result<()> {
    let pid = target.pid.to_string();
    let created = &target.created_at;
    if installation.family == "ai.opencode.desktop" {
        hidden(exe)
            .args(["--package-reopen", "--data-dir"])
            .arg(data)
            .args(["--profile", id, "--pid", &pid, "--created", created])
            .spawn()?;
        Ok(())
    } else {
        packaged_helper(
            installation,
            exe,
            &format!(
                "--package-reopen --data-dir \"{}\" --profile {id} --pid {pid} --created {created}",
                data.display()
            ),
        )
    }
}

fn packaged_helper(installation: &Installation, exe: &Path, arguments: &str) -> Result<()> {
    let _apartment = Apartment::new()?;
    unsafe {
        let class = Guid::new(
            0x168eb462,
            0x775f,
            0x42ae,
            [0x91, 0x11, 0xd7, 0x14, 0xb2, 0x30, 0x6c, 0x2e],
        );
        let iid = Guid::new(
            0xf158268a,
            0xd5a5,
            0x45ce,
            [0x99, 0xcf, 0, 0xd6, 0xc3, 0xf3, 0xfc, 0x0a],
        );
        let dll = std::path::PathBuf::from(
            std::env::var_os("SystemRoot").ok_or_else(|| Error::new("Windows 目录不可用。"))?,
        )
        .join("System32/twinui.appcore.dll");
        let module = Module(LoadLibraryW(wide(dll).as_ptr()));
        if module.0.is_null() {
            return Err(os_error("加载 MSIX 启动接口失败"));
        }
        let entry = GetProcAddress(module.0, c"DllGetClassObject".as_ptr() as _);
        if entry.is_null() {
            return Err(Error::new("MSIX 启动接口不可用。"));
        }
        let get: unsafe extern "system" fn(*const Guid, *const Guid, *mut *mut c_void) -> i32 =
            std::mem::transmute(entry);
        let mut factory = std::ptr::null_mut();
        hr(get(
            &class,
            &Guid::new(1, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]),
            &mut factory,
        ))?;
        let factory = Com(factory as _);
        let create: unsafe extern "system" fn(
            *mut *mut usize,
            *mut c_void,
            *const Guid,
            *mut *mut c_void,
        ) -> i32 = factory.method(3);
        let mut activator = std::ptr::null_mut();
        hr(create(
            factory.0,
            std::ptr::null_mut(),
            &iid,
            &mut activator,
        ))?;
        let activator = Com(activator as _);
        let activate: unsafe extern "system" fn(
            *mut *mut usize,
            *const u16,
            *const u16,
            *const u16,
            u32,
            u32,
            *mut Handle,
        ) -> i32 = activator.method(4);
        let aumid = wide(format!("{}!App", installation.family));
        let program = wide(exe);
        let args = wide(arguments);
        let mut process = std::ptr::null_mut();
        // Include ChatGPT in the helper's MSIX context so its updater can query the publisher.
        const DAXAO_NONPACKAGED_EXE_PROCESS_TREE: u32 = 4;
        const DAXAO_NO_ERROR_UI: u32 = 8;
        const DAXAO_CHECK_FOR_APPINSTALLER_UPDATES: u32 = 16;
        const DAXAO_CENTENNIAL_PROCESS: u32 = 32;
        hr(activate(
            activator.0,
            aumid.as_ptr(),
            program.as_ptr(),
            args.as_ptr(),
            DAXAO_NONPACKAGED_EXE_PROCESS_TREE
                | DAXAO_NO_ERROR_UI
                | DAXAO_CHECK_FOR_APPINSTALLER_UPDATES
                | DAXAO_CENTENNIAL_PROCESS,
            0,
            &mut process,
        ))?;
        let _handle = OwnedHandle(process);
        Ok(())
    }
}
pub fn default_app(installation: &Installation) -> Result<()> {
    Command::new("explorer.exe")
        .arg(format!("shell:AppsFolder\\{}!App", installation.family))
        .spawn()?;
    Ok(())
}
pub fn appearance(exe: &Path, data: &Path, id: &str, pid: u32, created: &str) -> Result<()> {
    hidden(exe)
        .args(["--appearance-helper", "--data-dir"])
        .arg(data)
        .args([
            "--profile",
            id,
            "--pid",
            &pid.to_string(),
            "--created",
            created,
        ])
        .spawn()?;
    Ok(())
}
