use super::ffi::*;
use crate::error::{Error, Result, require};
use crate::models::{CHATGPT, CLAUDE, Profile};
use std::collections::HashMap;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows_sys::Win32::UI::Shell::{SHCNE_UPDATEITEM, SHCNF_PATHW, SHChangeNotify};
const SHELL_LINK: Guid = Guid::new(0x00021401, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
const LINK_W: Guid = Guid::new(0x000214f9, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
const PERSIST_FILE: Guid = Guid::new(0x10b, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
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
    write_link(target, exe, id, name, icon, replace, None)
}

pub(crate) fn create_for_profile(
    target: &Path,
    exe: &Path,
    profile: &Profile,
    name: &str,
    icon: &Path,
    replace: bool,
) -> Result<()> {
    let group = crate::identity::taskbar_id(profile);
    write_link(target, exe, &profile.id, name, icon, replace, Some(&group))
}

fn write_link(
    target: &Path,
    exe: &Path,
    id: &str,
    name: &str,
    icon: &Path,
    replace: bool,
    taskbar_id: Option<&str>,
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
        if let Some(id) = taskbar_id {
            let store = link.query(&super::window::STORE)?;
            super::window::set_app_id(&store, 5, id)?;
            super::window::commit(&store)?;
        }
        let file = link.query(&PERSIST_FILE)?;
        let save: unsafe extern "system" fn(*mut *mut usize, *const u16, i32) -> i32 =
            file.method(6);
        hr(save(file.0, wide(target).as_ptr(), 1))?;
        if replace {
            notify_update(target);
        }
        Ok(())
    }
}

pub(super) fn notify_update(path: &Path) {
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM as i32,
            SHCNF_PATHW,
            wide(path).as_ptr().cast(),
            std::ptr::null(),
        );
    }
}

pub(super) fn notify_icon_update(path: &Path) {
    use windows_sys::Win32::UI::Shell::{SHUpdateImageW, Shell_GetCachedImageIndexW};
    let icon = wide(path);
    unsafe {
        let index = Shell_GetCachedImageIndexW(icon.as_ptr(), 0, 0);
        if index >= 0 {
            SHUpdateImageW(icon.as_ptr(), 0, 0, index);
        }
    }
    notify_update(path);
}

pub(crate) fn refresh_icons(data: &Path, exe: &Path, profiles: &[Profile]) -> Result<()> {
    super::icon::refresh_legacy_icons(data)?;
    if profiles.is_empty() {
        return Ok(());
    }
    refresh_icons_in(desktop(), data, exe, profiles)
}

fn refresh_icons_in(
    folder: Result<PathBuf>,
    data: &Path,
    exe: &Path,
    profiles: &[Profile],
) -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    let _com = Apartment::new()?;
    let mut first_error = None;
    let mut icons = HashMap::new();
    // Explorer keeps its own copy when a shortcut is pinned. Publish the new
    // pixels even when the user has removed the original desktop shortcut.
    for profile in profiles {
        match super::icon::for_shell(data, profile) {
            Ok(icon) => {
                icons.insert(profile.id.as_str(), (profile, icon));
            }
            Err(error) => {
                first_error.get_or_insert(error);
            }
        }
    }
    for entry in std::fs::read_dir(folder?)?.flatten() {
        let path = entry.path();
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
            && std::fs::symlink_metadata(&path).is_ok_and(|meta| {
                meta.is_file() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            })
            && let Err(error) = update_owned_link(&path, data, exe, &icons)
        {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

fn update_owned_link(
    path: &Path,
    data: &Path,
    exe: &Path,
    icons: &HashMap<&str, (&Profile, PathBuf)>,
) -> Result<()> {
    unsafe {
        let link = Com::create(&SHELL_LINK, &LINK_W)?;
        let file = link.query(&PERSIST_FILE)?;
        let load: unsafe extern "system" fn(*mut *mut usize, *const u16, u32) -> i32 =
            file.method(5);
        // An unrelated, broken shortcut should have no effect on the other shortcuts.
        if load(file.0, wide(path).as_ptr(), 0) < 0 {
            return Ok(());
        }
        let get_path: unsafe extern "system" fn(
            *mut *mut usize,
            *mut u16,
            i32,
            *mut std::ffi::c_void,
            u32,
        ) -> i32 = link.method(3);
        let mut buffer = vec![0u16; 32768];
        let length = buffer.len() as i32;
        // SLGP_RAWPATH reads the stored target without resolving or launching it.
        if get_path(link.0, buffer.as_mut_ptr(), length, std::ptr::null_mut(), 4) < 0
            || !super::paths::same(&string(buffer.as_ptr()), &exe.to_string_lossy())
        {
            return Ok(());
        }
        let get_text = |index| -> Result<String> {
            let get: unsafe extern "system" fn(*mut *mut usize, *mut u16, i32) -> i32 =
                link.method(index);
            let mut text = vec![0u16; 32768];
            hr(get(link.0, text.as_mut_ptr(), text.len() as i32))?;
            Ok(string(text.as_ptr()))
        };
        let args = get_text(10)?;
        let Some((profile, icon)) = args.strip_prefix("--profile ").and_then(|id| icons.get(id))
        else {
            return Ok(());
        };
        if !get_text(6)?.starts_with("通过 MultiAWE 打开 ") {
            return Ok(());
        }
        let get_icon: unsafe extern "system" fn(*mut *mut usize, *mut u16, i32, *mut i32) -> i32 =
            link.method(16);
        let mut index = 0;
        hr(get_icon(link.0, buffer.as_mut_ptr(), length, &mut index))?;
        let old = string(buffer.as_ptr());
        let same_icon = super::paths::same(&old, &icon.to_string_lossy());
        if index != 0 || (!same_icon && !was_instance_icon(Path::new(&old), data, exe, profile)) {
            return Ok(());
        }
        let id = crate::identity::taskbar_id(profile);
        let store = link.query(&super::window::STORE)?;
        if same_icon && super::window::get(&store, 5)? == id {
            notify_update(path);
            return Ok(());
        }
        drop(store);
        let set_icon: unsafe extern "system" fn(*mut *mut usize, *const u16, i32) -> i32 =
            link.method(17);
        let save: unsafe extern "system" fn(*mut *mut usize, *const u16, i32) -> i32 =
            file.method(6);
        let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let temp_wide = wide(&temp);
        let saved = (|| {
            // A link loaded with STGM_READ has a read-only property store.
            // Commit both the icon and group to a writable copy before replacing the original.
            hr(save(file.0, temp_wide.as_ptr(), 0))?;
            hr(load(file.0, temp_wide.as_ptr(), 2))?;
            hr(set_icon(link.0, wide(icon).as_ptr(), 0))?;
            let store = link.query(&super::window::STORE)?;
            super::window::set_app_id(&store, 5, &id)?;
            super::window::commit(&store)?;
            hr(save(file.0, temp_wide.as_ptr(), 1))
        })();
        drop(file);
        drop(link);
        if let Err(error) = saved.and_then(|()| super::paths::replace(&temp, path, None)) {
            let _ = std::fs::remove_file(temp);
            return Err(error);
        }
        notify_update(path);
        Ok(())
    }
}

fn was_instance_icon(icon: &Path, data: &Path, exe: &Path, profile: &Profile) -> bool {
    let same = |other: &Path| super::paths::same(&icon.to_string_lossy(), &other.to_string_lossy());
    let assets = data.join("assets");
    if same(&assets.join("chatgpt-shortcut.ico")) && profile.app == CHATGPT {
        return true;
    }
    if icon
        .parent()
        .is_some_and(|dir| super::paths::same(&dir.to_string_lossy(), &assets.to_string_lossy()))
        && icon
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|name| {
                name.strip_prefix(&format!("lobe-{}-", profile.app))
                    .and_then(|tail| tail.split_once('-'))
                    .is_some_and(|(hash, tone)| {
                        hash.len() == 16
                            && hash.bytes().all(|c| c.is_ascii_hexdigit())
                            && (tone == "brand"
                                || tone.len() == 6 && tone.bytes().all(|c| c.is_ascii_hexdigit()))
                    })
            })
        && icon
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("ico"))
    {
        return true;
    }
    if profile.app == CHATGPT {
        return false;
    }
    if same(exe) {
        return true;
    }
    let installed = super::installation::for_app(&profile.app);
    installed
        .as_ref()
        .is_some_and(|app| same(Path::new(&app.path)))
        || profile.app == CLAUDE && super::installation::was_claude_image(icon, installed.as_ref())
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

    fn read_icon_and_group(path: &Path) -> (PathBuf, String) {
        let _com = Apartment::new().unwrap();
        unsafe {
            let link = Com::create(&SHELL_LINK, &LINK_W).unwrap();
            let file = link.query(&PERSIST_FILE).unwrap();
            let load: unsafe extern "system" fn(*mut *mut usize, *const u16, u32) -> i32 =
                file.method(5);
            hr(load(file.0, wide(path).as_ptr(), 0)).unwrap();
            let get_icon: unsafe extern "system" fn(
                *mut *mut usize,
                *mut u16,
                i32,
                *mut i32,
            ) -> i32 = link.method(16);
            let mut buffer = vec![0u16; 32768];
            let mut index = -1;
            hr(get_icon(
                link.0,
                buffer.as_mut_ptr(),
                buffer.len() as i32,
                &mut index,
            ))
            .unwrap();
            assert_eq!(index, 0);
            let store = link.query(&super::super::window::STORE).unwrap();
            (
                PathBuf::from(string(buffer.as_ptr())),
                super::super::window::get(&store, 5).unwrap(),
            )
        }
    }

    #[test]
    fn branded_desktop_links_match_each_source_window_identity() {
        let temp = tempfile::tempdir().unwrap();
        let exe = std::env::current_exe().unwrap();
        for brand in ["ChatGPT", "Claude", "Antigravity"] {
            let profile: Profile = serde_json::from_value(serde_json::json!({
                "id": uuid::Uuid::new_v4().to_string(), "createdAt":"", "app":brand.to_ascii_lowercase(),
                "name":brand, "note":"", "color":"#123456", "source":"default", "root":"",
                "proxy":{"mode":"direct","url":""}
            })).unwrap();
            let icon = super::super::icon::for_shell(temp.path(), &profile).unwrap();
            let link = temp.path().join(format!("{brand}.lnk"));
            create_for_profile(&link, &exe, &profile, brand, &icon, false).unwrap();
            assert_eq!(
                read_icon_and_group(&link),
                (icon.clone(), format!("MultiAWE.Source.{brand}"))
            );
            assert_eq!(
                std::fs::read(icon).unwrap(),
                std::fs::read(super::super::icon::ensure(temp.path(), &profile).unwrap()).unwrap()
            );
        }
    }

    #[test]
    fn migration_updates_only_generated_desktop_links_and_tracks_color_changes() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("desktop");
        let data = temp.path().join("manager");
        let assets = data.join("assets");
        std::fs::create_dir_all(&assets).unwrap();
        std::fs::create_dir(&folder).unwrap();
        let exe = std::env::current_exe().unwrap();
        let mut profile: Profile = serde_json::from_value(serde_json::json!({
            "id":uuid::Uuid::new_v4().to_string(),"createdAt":"","app":"chatgpt",
            "name":"Test","note":"","color":"#123456","source":"managed","root":"",
            "proxy":{"mode":"direct","url":""}
        }))
        .unwrap();
        let legacy = assets.join("chatgpt-shortcut.ico");
        std::fs::write(&legacy, b"legacy shortcut cache").unwrap();
        let custom = temp.path().join("custom.ico");
        std::fs::copy(&legacy, &custom).unwrap();
        let ours = folder.join("ours.lnk");
        create(&ours, &exe, &profile.id, "Test", &legacy, false).unwrap();
        let mut preserved = Vec::new();
        let nested = folder.join("nested");
        std::fs::create_dir(&nested).unwrap();
        for (path, target, id, icon) in [
            (
                folder.join("custom.lnk"),
                exe.clone(),
                profile.id.clone(),
                custom,
            ),
            (
                folder.join("other.lnk"),
                exe.clone(),
                uuid::Uuid::new_v4().to_string(),
                legacy.clone(),
            ),
            (
                folder.join("unrelated.lnk"),
                temp.path().join("other.exe"),
                profile.id.clone(),
                legacy.clone(),
            ),
            (
                nested.join("nested.lnk"),
                exe.clone(),
                profile.id.clone(),
                legacy.clone(),
            ),
        ] {
            create(&path, &target, &id, "Test", &icon, false).unwrap();
            preserved.push((path.clone(), std::fs::read(path).unwrap()));
        }
        std::fs::write(folder.join("broken.lnk"), b"broken").unwrap();
        let original = std::fs::read(&ours).unwrap();
        let update = |p: &Profile| {
            refresh_icons_in(Ok(folder.clone()), &data, &exe, std::slice::from_ref(p)).unwrap()
        };
        update(&profile);
        let migrated = std::fs::read(&ours).unwrap();
        assert_ne!(migrated, original);
        update(&profile);
        assert_eq!(std::fs::read(&ours).unwrap(), migrated);
        let pinned = temp.path().join("pin.lnk");
        std::fs::rename(&ours, &pinned).unwrap();
        let (stable_icon, group) = read_icon_and_group(&pinned);
        assert_eq!(group, format!("Local.MultiGPT.{}", profile.id));
        let original_cache = super::super::icon::ensure(&data, &profile).unwrap();
        let first_pixels = std::fs::read(&stable_icon).unwrap();
        assert_eq!(first_pixels, std::fs::read(&original_cache).unwrap());
        profile.color = "#654321".into();
        update(&profile);
        assert_eq!(std::fs::read(&pinned).unwrap(), migrated);
        assert_eq!(read_icon_and_group(&pinned), (stable_icon.clone(), group));
        let changed = std::fs::read(&stable_icon).unwrap();
        assert_ne!(changed, first_pixels);
        assert_eq!(std::fs::read(original_cache).unwrap(), first_pixels);
        let recolored = super::super::icon::ensure(&data, &profile).unwrap();
        assert_eq!(changed, std::fs::read(recolored).unwrap());
        for (path, bytes) in preserved {
            assert_eq!(std::fs::read(path).unwrap(), bytes);
        }
    }

    #[test]
    fn migrations_recognize_retired_claude_images_and_preserve_custom_icons() {
        let temp = tempfile::tempdir().unwrap();
        let desktop = temp.path().join("desktop");
        std::fs::create_dir(&desktop).unwrap();
        let exe = std::env::current_exe().unwrap();
        let data = temp.path().join("data");
        let profile: Profile = serde_json::from_value(serde_json::json!({
            "id":"default-claude","createdAt":"","app":"claude","name":"Claude","note":"",
            "color":"#123456","source":"default","root":"","proxy":{"mode":"direct","url":""}
        }))
        .unwrap();
        let store =
            std::path::PathBuf::from(std::env::var_os("ProgramFiles").unwrap()).join("WindowsApps");
        let squirrel = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
            .join("AnthropicClaude");
        let old_package = "Claude_0.0.1.0_x64__pzs8sxrjxfjjc/app/Claude.exe";
        let cases = [
            (store.join(old_package), true),
            (squirrel.join("app-0.0.1/Claude.exe"), true),
            (
                store.join("Other_0.0.1.0_x64__pzs8sxrjxfjjc/app/Claude.exe"),
                false,
            ),
            (
                store.join("Claude_0.0.1.0_x64__2p2nqsd0c76g0/app/Claude.exe"),
                false,
            ),
            (temp.path().join(old_package), false),
            (squirrel.join("app-0.0.1/Claude.ico"), false),
            (squirrel.join("app-development/Claude.exe"), false),
            (temp.path().join("app-0.0.1/Claude.exe"), false),
        ];
        for (i, (old, expected)) in cases.into_iter().enumerate() {
            let path = desktop.join(format!("{i}.lnk"));
            create(&path, &exe, &profile.id, "Claude", &old, false).unwrap();
            let before = std::fs::read(&path).unwrap();
            refresh_icons_in(
                Ok(desktop.clone()),
                &data,
                &exe,
                std::slice::from_ref(&profile),
            )
            .unwrap();
            assert_eq!(
                std::fs::read(&path).unwrap() != before,
                expected,
                "{}",
                old.display()
            );
        }
    }

    #[test]
    fn shortcut_roundtrip_and_collision() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("Profile B.lnk");
        let exe = std::env::current_exe().unwrap();
        let id = "60718c07-770d-4a1b-8b4e-f9a5c83154b7";
        let chatgpt = temp.path().join("chatgpt-shortcut.ico");
        std::fs::write(&chatgpt, include_bytes!("../../../assets/lobe/chatgpt.ico")).unwrap();
        let replacement = temp.path().join("replacement.ico");
        std::fs::copy(&chatgpt, &replacement).unwrap();
        assert_eq!(chatgpt.file_name().unwrap(), "chatgpt-shortcut.ico");
        create(&path, &exe, id, "Profile B", &chatgpt, false).unwrap();
        assert_eq!(
            create(&path, &exe, id, "Profile B", &replacement, false)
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
            create(&path, &exe, id, "Profile B", &replacement, true).unwrap();
            check_link(&replacement);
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
