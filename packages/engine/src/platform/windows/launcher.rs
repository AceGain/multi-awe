//! Package activation ABI is version-sensitive. Keep this adapter isolated and live-tested.
use super::ffi::*;
use crate::{
    error::{Error, Result},
    models::Installation,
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
struct Module(Handle);
impl Drop for Module {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}
pub fn packaged(installation: &Installation, exe: &Path, data: &Path, id: &str) -> Result<()> {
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
        let args = wide(format!(
            "--package-launch --data-dir \"{}\" --profile {}",
            data.display(),
            id
        ));
        let mut process = std::ptr::null_mut();
        hr(activate(
            activator.0,
            aumid.as_ptr(),
            program.as_ptr(),
            args.as_ptr(),
            16 | 32 | 4 | 8,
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
