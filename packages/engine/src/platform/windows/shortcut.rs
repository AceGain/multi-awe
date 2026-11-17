use super::ffi::*;
use crate::error::{Error, Result, require};
use std::path::Path;
use windows_sys::Win32::UI::Shell::{SHCNE_UPDATEITEM, SHCNF_PATHW, SHChangeNotify};
const SHELL_LINK: Guid = Guid::new(0x00021401, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
const LINK_W: Guid = Guid::new(0x000214f9, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
#[link(name = "shell32")]
unsafe extern "system" {
    fn SHGetKnownFolderPath(
        folder: *const Guid,
        flags: u32,
        token: Handle,
        path: *mut *mut u16,
    ) -> i32;
    fn ShellExecuteW(
        window: Handle,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show: i32,
    ) -> Handle;
}
pub fn desktop() -> Result<std::path::PathBuf> {
    unsafe {
        let mut path = std::ptr::null_mut();
        hr(SHGetKnownFolderPath(
            &Guid::new(
                0xb4bfcc3a,
                0xdb2c,
                0x424c,
                [0xb0, 0x29, 0x7f, 0xe9, 0x9a, 0x87, 0xc6, 0x41],
            ),
            0,
            std::ptr::null_mut(),
            &mut path,
        ))?;
        let result = string(path);
        CoTaskMemFree(path as _);
        Ok(result.into())
    }
}
pub fn create(
    target: &Path,
    exe: &Path,
    id: &str,
    name: &str,
    icon: &Path,
    replace: bool,
) -> Result<()> {
    require(
        !name.trim().is_empty()
            && name.chars().count() <= 80
            && !name
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
            && !name.ends_with(['.', ' ']),
        "快捷方式名称无效。",
    )?;
    if target.exists() && !replace {
        return Err(Error {
            code: "SHORTCUT_EXISTS".into(),
            message: "同名快捷方式已存在，请选择替换或修改名称。".into(),
            backup_available: false,
        });
    }
    let _com = Apartment::new()?;
    unsafe {
        let link = Com::create(&SHELL_LINK, &LINK_W)?;
        let set = |index: usize, value: &str| -> Result<()> {
            let f: unsafe extern "system" fn(*mut *mut usize, *const u16) -> i32 =
                link.method(index);
            hr(f(link.0, wide(value).as_ptr()))
        };
        set(20, &exe.to_string_lossy())?;
        set(11, &format!("--profile {id}"))?;
        set(9, &exe.parent().unwrap().to_string_lossy())?;
        set(7, &format!("通过 MultiAWE 打开 {name}"))?;
        let set_icon: unsafe extern "system" fn(*mut *mut usize, *const u16, i32) -> i32 =
            link.method(17);
        hr(set_icon(link.0, wide(icon).as_ptr(), 0))?;
        let file = link.query(&Guid::new(0x10b, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]))?;
        let save: unsafe extern "system" fn(*mut *mut usize, *const u16, i32) -> i32 =
            file.method(6);
        let target = wide(target);
        hr(save(file.0, target.as_ptr(), 1))?;
        if replace {
            SHChangeNotify(
                SHCNE_UPDATEITEM as i32,
                SHCNF_PATHW,
                target.as_ptr().cast(),
                std::ptr::null(),
            );
        }
        Ok(())
    }
}
pub fn open(path: &Path) -> Result<()> {
    unsafe {
        let result = ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(path).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        );
        require(result as usize > 32, "无法打开目录。")
    }
}
pub fn choose_directory() -> Result<Option<String>> {
    let _com = Apartment::new()?;
    unsafe {
        let dialog = Com::create(
            &Guid::new(
                0xdc1c5a9c,
                0xe88a,
                0x4dde,
                [0xa5, 0xa1, 0x60, 0xf8, 0x2a, 0x20, 0xae, 0xf7],
            ),
            &Guid::new(
                0xd57c7288,
                0xd4ad,
                0x4768,
                [0xbe, 0x02, 0x9d, 0x96, 0x95, 0x32, 0xd9, 0x60],
            ),
        )?;
        let options: unsafe extern "system" fn(*mut *mut usize, u32) -> i32 = dialog.method(9);
        hr(options(dialog.0, 0x20 | 0x40 | 0x800))?;
        let show: unsafe extern "system" fn(*mut *mut usize, Handle) -> i32 = dialog.method(3);
        let result = show(dialog.0, std::ptr::null_mut());
        if result as u32 == 0x800704c7 {
            return Ok(None);
        }
        hr(result)?;
        let get: unsafe extern "system" fn(*mut *mut usize, *mut *mut std::ffi::c_void) -> i32 =
            dialog.method(20);
        let mut item = std::ptr::null_mut();
        hr(get(dialog.0, &mut item))?;
        let item = Com(item as _);
        let display: unsafe extern "system" fn(*mut *mut usize, u32, *mut *mut u16) -> i32 =
            item.method(5);
        let mut path = std::ptr::null_mut();
        hr(display(item.0, 0x80058000, &mut path))?;
        let value = string(path);
        CoTaskMemFree(path as _);
        Ok(Some(value))
    }
}

/// Both IFileOpenDialog and IFileSaveDialog inherit IFileDialog's first 27 methods.
pub fn choose_migration_file(save: bool) -> Result<Option<String>> {
    let _com = Apartment::new()?;
    unsafe {
        let (class, iid) = if save {
            (
                Guid::new(
                    0xc0b4e2f3,
                    0xba21,
                    0x4773,
                    [0x8d, 0xba, 0x33, 0x5e, 0xc9, 0x46, 0xeb, 0x8b],
                ),
                Guid::new(
                    0x84bccd23,
                    0x5fde,
                    0x4cdb,
                    [0xae, 0xa4, 0xaf, 0x64, 0xb8, 0x3d, 0x78, 0xab],
                ),
            )
        } else {
            (
                Guid::new(
                    0xdc1c5a9c,
                    0xe88a,
                    0x4dde,
                    [0xa5, 0xa1, 0x60, 0xf8, 0x2a, 0x20, 0xae, 0xf7],
                ),
                Guid::new(
                    0xd57c7288,
                    0xd4ad,
                    0x4768,
                    [0xbe, 0x02, 0x9d, 0x96, 0x95, 0x32, 0xd9, 0x60],
                ),
            )
        };
        let dialog = Com::create(&class, &iid)?;
        let options: unsafe extern "system" fn(*mut *mut usize, u32) -> i32 = dialog.method(9);
        hr(options(
            dialog.0,
            0x40 | 0x800 | if save { 2 } else { 0x1000 },
        ))?;
        #[repr(C)]
        struct Filter {
            name: *const u16,
            pattern: *const u16,
        }
        let name = wide("MultiAWE 实例迁移包");
        let pattern = wide("*.mawemig");
        let filter = Filter {
            name: name.as_ptr(),
            pattern: pattern.as_ptr(),
        };
        let set_types: unsafe extern "system" fn(*mut *mut usize, u32, *const Filter) -> i32 =
            dialog.method(4);
        hr(set_types(dialog.0, 1, &filter))?;
        let set_text = |index: usize, text: &str| -> Result<()> {
            let method: unsafe extern "system" fn(*mut *mut usize, *const u16) -> i32 =
                dialog.method(index);
            hr(method(dialog.0, wide(text).as_ptr()))
        };
        set_text(
            17,
            if save {
                "导出实例（请选择新文件名）"
            } else {
                "选择实例迁移包"
            },
        )?;
        set_text(22, "mawemig")?;
        if save {
            set_text(15, "ChatGPT-instance.mawemig")?;
        }
        let show: unsafe extern "system" fn(*mut *mut usize, Handle) -> i32 = dialog.method(3);
        let result = show(dialog.0, std::ptr::null_mut());
        if result as u32 == 0x800704c7 {
            return Ok(None);
        }
        hr(result)?;
        let get: unsafe extern "system" fn(*mut *mut usize, *mut *mut std::ffi::c_void) -> i32 =
            dialog.method(20);
        let mut item = std::ptr::null_mut();
        hr(get(dialog.0, &mut item))?;
        let item = Com(item as _);
        let display: unsafe extern "system" fn(*mut *mut usize, u32, *mut *mut u16) -> i32 =
            item.method(5);
        let mut path = std::ptr::null_mut();
        hr(display(item.0, 0x80058000, &mut path))?;
        let result = string(path);
        CoTaskMemFree(path as _);
        Ok(Some(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shortcut_roundtrip_and_collision() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("Profile B.lnk");
        let exe = std::env::current_exe().unwrap();
        let id = "60718c07-770d-4a1b-8b4e-f9a5c83154b7";
        let chatgpt = super::super::icon::ensure_shortcut(temp.path(), "chatgpt").unwrap();
        let opencode = super::super::icon::ensure_shortcut(temp.path(), "opencode").unwrap();
        assert_eq!(chatgpt.file_name().unwrap(), "chatgpt-shortcut.ico");
        assert_eq!(opencode.file_name().unwrap(), "opencode-shortcut.ico");
        create(&path, &exe, id, "Profile B", &chatgpt, false).unwrap();
        assert_eq!(
            create(&path, &exe, id, "Profile B", &opencode, false)
                .unwrap_err()
                .code,
            "SHORTCUT_EXISTS"
        );
        let _com = Apartment::new().unwrap();
        unsafe {
            let link = Com::create(&SHELL_LINK, &LINK_W).unwrap();
            let file = link
                .query(&Guid::new(0x10b, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]))
                .unwrap();
            let load: unsafe extern "system" fn(*mut *mut usize, *const u16, u32) -> i32 =
                file.method(5);
            let get: unsafe extern "system" fn(*mut *mut usize, *mut u16, i32) -> i32 =
                link.method(10);
            let get_icon: unsafe extern "system" fn(
                *mut *mut usize,
                *mut u16,
                i32,
                *mut i32,
            ) -> i32 = link.method(16);
            let check_link = |icon: &Path| {
                hr(load(file.0, wide(&path).as_ptr(), 0)).unwrap();
                let mut buffer = vec![0u16; 2048];
                hr(get(link.0, buffer.as_mut_ptr(), buffer.len() as i32)).unwrap();
                assert_eq!(string(buffer.as_ptr()), format!("--profile {id}"));
                let mut index = -1;
                hr(get_icon(
                    link.0,
                    buffer.as_mut_ptr(),
                    buffer.len() as i32,
                    &mut index,
                ))
                .unwrap();
                assert_eq!(string(buffer.as_ptr()), icon.to_string_lossy());
                assert_eq!(index, 0);
            };
            check_link(&chatgpt);
            create(&path, &exe, id, "Profile B", &opencode, true).unwrap();
            check_link(&opencode);
        }
        assert!(
            create(
                &temp.path().join("escape.lnk"),
                &exe,
                id,
                "../escape",
                &chatgpt,
                false
            )
            .is_err()
        );
    }
}
