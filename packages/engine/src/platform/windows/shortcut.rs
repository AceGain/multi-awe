use super::ffi::*;
use crate::error::{Error, Result, require};
use crate::models::{CHATGPT, CLAUDE, Locale, Profile};
use std::collections::HashMap;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows_sys::Win32::{
    Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
    UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Downloads, FOLDERID_UserPinned, SHCNE_UPDATEITEM, SHCNF_PATHW,
        SHChangeNotify, SHGetKnownFolderItem, SHGetKnownFolderPath,
    },
};
const SHELL_LINK: Guid = Guid::new(0x00021401, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
const LINK_W: Guid = Guid::new(0x000214f9, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
const PERSIST_FILE: Guid = Guid::new(0x10b, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
#[link(name = "shell32")]
unsafe extern "system" {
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
    known_folder(&FOLDERID_Desktop)
}

fn known_folder(folder: &windows_sys::core::GUID) -> Result<PathBuf> {
    unsafe {
        let mut path = std::ptr::null_mut();
        hr(SHGetKnownFolderPath(
            folder,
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

fn source_icon(prefs: Option<&crate::models::SourcePreferences>, app: &str) -> Option<PathBuf> {
    let installation = super::installation::resolve(prefs, app)?;
    Some(super::icon::source_shortcut(app, installation.path.into()))
}

pub(crate) fn profile_icon(
    data: &Path,
    profile: &Profile,
    prefs: Option<&crate::models::SourcePreferences>,
) -> Result<PathBuf> {
    if profile.source == "default" {
        return source_icon(prefs, &profile.app).ok_or_else(|| {
            Error::new("未检测到对应桌面应用，请先安装并在设置中重新检测。")
                .with_message_key("native.desktopAppMissing")
        });
    }
    super::icon::for_shell(data, profile)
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
            message_key: Some("native.shortcutExists"),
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

pub(crate) fn refresh_icons(
    data: &Path,
    exe: &Path,
    profiles: &[Profile],
    prefs: Option<&crate::models::SourcePreferences>,
) -> Result<()> {
    if profiles.is_empty() {
        return Ok(());
    }
    if profiles.iter().any(|profile| profile.source != "default") {
        super::icon::refresh_legacy_icons(data)?;
    }
    refresh_icons_in(
        desktop(),
        known_folder(&FOLDERID_UserPinned).ok().as_deref(),
        data,
        exe,
        profiles,
        |app| source_icon(prefs, app),
    )
}

fn refresh_icons_in(
    folder: Result<PathBuf>,
    user_pinned: Option<&Path>,
    data: &Path,
    exe: &Path,
    profiles: &[Profile],
    resolve_source_icon: impl Fn(&str) -> Option<PathBuf>,
) -> Result<()> {
    let _com = Apartment::new()?;
    let mut first_error = None;
    let mut icons = HashMap::new();
    // Explorer keeps its own copy when a shortcut is pinned. Publish the new
    // pixels even when the user has removed the original desktop shortcut.
    for profile in profiles {
        if profile.source == "default" {
            // Resolve again on startup so links follow updates to the app installation.
            if let Some(icon) = resolve_source_icon(&profile.app) {
                icons.insert(profile.id.as_str(), (profile, icon));
            }
            continue;
        }
        match super::icon::for_shell(data, profile) {
            Ok(icon) => {
                icons.insert(profile.id.as_str(), (profile, icon));
            }
            Err(error) => {
                first_error.get_or_insert(error);
            }
        }
    }
    let mut folders = Vec::new();
    match folder {
        Ok(desktop) => folders.push((desktop, false)),
        Err(error) => {
            first_error.get_or_insert(error);
        }
    }
    if let Some(root) = user_pinned.filter(|p| ordinary_directory(p)) {
        let taskbar = root.join("TaskBar");
        if ordinary_directory(&taskbar) {
            folders.push((taskbar, true));
        }
        let implicit = root.join("ImplicitAppShortcuts");
        if ordinary_directory(&implicit) {
            for group in std::fs::read_dir(implicit)?.flatten() {
                let name = group.file_name();
                if name
                    .to_str()
                    .is_some_and(|s| s.len() == 16 && s.bytes().all(|c| c.is_ascii_hexdigit()))
                    && ordinary_directory(&group.path())
                {
                    folders.push((group.path(), true));
                }
            }
        }
    }
    for (folder, pinned) in folders {
        let entries = match std::fs::read_dir(folder) {
            Ok(entries) => entries,
            Err(e) => {
                first_error.get_or_insert(e.into());
                continue;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
                && std::fs::symlink_metadata(&path).is_ok_and(|meta| {
                    meta.is_file() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                })
                && let Err(error) = update_owned_link(&path, data, exe, &icons, pinned)
            {
                first_error.get_or_insert(error);
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

fn ordinary_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| {
        meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
    })
}

fn update_owned_link(
    path: &Path,
    data: &Path,
    exe: &Path,
    icons: &HashMap<&str, (&Profile, PathBuf)>,
    pinned: bool,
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
        if get_path(link.0, buffer.as_mut_ptr(), length, std::ptr::null_mut(), 4) < 0 {
            return Ok(());
        }
        let ours = super::paths::same(&string(buffer.as_ptr()), &exe.to_string_lossy());
        if !ours && !pinned {
            return Ok(());
        }
        let get_text = |index| -> Result<String> {
            let get: unsafe extern "system" fn(*mut *mut usize, *mut u16, i32) -> i32 =
                link.method(index);
            let mut text = vec![0u16; 32768];
            hr(get(link.0, text.as_mut_ptr(), text.len() as i32))?;
            Ok(string(text.as_ptr()))
        };
        let store = link.query(&super::window::STORE)?;
        let group = super::window::get(&store, 5)?;
        let entry = if ours {
            get_text(10)?
                .strip_prefix("--profile ")
                .and_then(|id| icons.get(id))
        } else {
            // Older taskbar buttons could be pinned using the app's original
            // launch command and the MultiAWE group. The icon is checked below.
            icons.values().find(|(profile, _)| {
                profile.source == "default" && group == crate::identity::taskbar_id(profile)
            })
        };
        let Some((profile, icon)) = entry else {
            return Ok(());
        };
        if !pinned && !get_text(6)?.starts_with("通过 MultiAWE 打开 ") {
            return Ok(());
        }
        let get_icon: unsafe extern "system" fn(*mut *mut usize, *mut u16, i32, *mut i32) -> i32 =
            link.method(16);
        let mut index = 0;
        hr(get_icon(link.0, buffer.as_mut_ptr(), length, &mut index))?;
        let old = string(buffer.as_ptr());
        let same_icon = super::paths::same(&old, &icon.to_string_lossy());
        if index != 0 {
            return Ok(());
        }
        let id = crate::identity::taskbar_id(profile);
        let same_group = group == id;
        if same_icon && same_group {
            notify_update(path);
            return Ok(());
        }
        let old = Path::new(&old);
        // Explorer's autogenerated relaunch links have no MultiAWE description.
        // The exact group and our generated icon identify an old MultiAWE pin.
        let owned = if pinned {
            same_group
                && (cached_icon_name(old, data)
                    .is_some_and(|name| super::icon::is_shell_name(name, profile))
                    || profile.source == "default" && was_native_icon(old, profile, icon))
        } else {
            was_instance_icon(old, data, exe, profile, icon)
        };
        if !owned {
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

fn was_instance_icon(
    icon: &Path,
    data: &Path,
    exe: &Path,
    profile: &Profile,
    current: &Path,
) -> bool {
    let same = |other: &Path| super::paths::same(&icon.to_string_lossy(), &other.to_string_lossy());
    let assets = data.join("assets");
    if same(&assets.join("chatgpt-shortcut.ico")) && profile.app == CHATGPT {
        return true;
    }
    if cached_icon_name(icon, data).is_some_and(|name| {
        super::icon::is_cache_name(name, &profile.app) || super::icon::is_shell_name(name, profile)
    }) {
        return true;
    }
    if profile.app != CHATGPT && same(exe) {
        return true;
    }
    (profile.app != CHATGPT || profile.source == "default")
        && was_native_icon(icon, profile, current)
}

fn cached_icon_name<'a>(path: &'a Path, data: &Path) -> Option<&'a str> {
    let dir = path.parent()?;
    let assets = data.join("assets");
    if super::paths::same(&dir.to_string_lossy(), &assets.to_string_lossy()) {
        path.file_name()?.to_str()
    } else {
        None
    }
}

fn was_native_icon(icon: &Path, profile: &Profile, current: &Path) -> bool {
    let installed = super::installation::for_app(&profile.app);
    installed
        .as_ref()
        .is_some_and(|app| super::paths::same(&icon.to_string_lossy(), &app.path))
        || profile.app == CLAUDE
            && super::installation::was_claude_image(icon, installed.as_ref(), current)
        || profile.app == CHATGPT
            && super::installation::was_chatgpt_image(icon, installed.as_ref())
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
        shell_item_path(Com(item.cast())).map(Some)
    }
}

fn shell_item_path(item: Com) -> Result<String> {
    unsafe {
        let display: unsafe extern "system" fn(*mut *mut usize, u32, *mut *mut u16) -> i32 =
            item.method(5);
        let mut path = std::ptr::null_mut();
        hr(display(item.0, 0x80058000, &mut path))?;
        let value = string(path);
        CoTaskMemFree(path as _);
        Ok(value)
    }
}

fn export_file_name(name: &str) -> String {
    let stem = name
        .trim()
        .trim_end_matches(['.', ' '])
        .replace(super::paths::invalid_child_char, "_");
    if stem.is_empty() {
        return "MultiAWE.mawemig".into();
    }
    // Windows reserves device names even when they have a file extension.
    let prefix = if super::paths::valid_child_name(&stem) {
        ""
    } else {
        "_"
    };
    format!("{prefix}{stem}.mawemig")
}

pub(crate) fn default_export_path(name: &str) -> Option<PathBuf> {
    Some(
        known_folder(&FOLDERID_Downloads)
            .ok()?
            .join(export_file_name(name)),
    )
}

fn set_downloads_folder(dialog: &Com) -> Result<()> {
    const SHELL_ITEM: windows_sys::core::GUID =
        windows_sys::core::GUID::from_u128(0x43826d1e_e718_42ee_bc55_a1e261c37bfe);
    unsafe {
        let mut item = std::ptr::null_mut();
        hr(SHGetKnownFolderItem(
            &FOLDERID_Downloads,
            0,
            std::ptr::null_mut(),
            &SHELL_ITEM,
            &mut item,
        ))?;
        let folder = Com(item.cast());
        // SetFolder overrides the last location remembered by the shell.
        let set_folder: unsafe extern "system" fn(*mut *mut usize, *mut *mut usize) -> i32 =
            dialog.method(12);
        hr(set_folder(dialog.0, folder.0))
    }
}

/// Both IFileOpenDialog and IFileSaveDialog inherit IFileDialog's first 27 methods.
fn migration_dialog(save: bool, locale: Locale, profile_name: Option<&str>) -> Result<Com> {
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
        let name = wide(locale.text(
            "MultiAWE 实例迁移包",
            "MultiAWE 實例移轉套件",
            "MultiAWE instance migration package",
        ));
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
                locale.text(
                    "导出实例（请选择新文件名）",
                    "匯出實例（請選擇新檔名）",
                    "Export instance (choose a new filename)",
                )
            } else {
                locale.text(
                    "选择实例迁移包",
                    "選擇實例移轉套件",
                    "Choose instance migration package",
                )
            },
        )?;
        set_text(22, "mawemig")?;
        if save {
            // Still allow choosing another directory if Downloads is unavailable.
            let _ = set_downloads_folder(&dialog);
            set_text(15, &export_file_name(profile_name.unwrap_or("MultiAWE")))?;
        }
        Ok(dialog)
    }
}

pub fn choose_migration_file(
    save: bool,
    locale: Locale,
    profile_name: Option<&str>,
) -> Result<Option<String>> {
    let _com = Apartment::new()?;
    let dialog = migration_dialog(save, locale, profile_name)?;
    unsafe {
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
        shell_item_path(Com(item.cast())).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_file_uses_a_single_valid_windows_filename() {
        for (name, expected) in [
            ("ChatGPT-C", "ChatGPT-C.mawemig"),
            ("我的 Claude 2.0", "我的 Claude 2.0.mawemig"),
            (r"Work:A/B\C?*.", "Work_A_B_C__.mawemig"),
            ("NUL.txt", "_NUL.txt.mawemig"),
            ("...", "MultiAWE.mawemig"),
        ] {
            let file = export_file_name(name);
            assert_eq!(file, expected);
            assert!(super::super::paths::valid_child_name(&file));
        }
    }

    #[test]
    fn export_dialog_matches_the_suggested_download_path() {
        let _com = Apartment::new().unwrap();
        let name = "ChatGPT-C";
        let dialog = migration_dialog(true, Locale::default(), Some(name)).unwrap();
        unsafe {
            let get_name: unsafe extern "system" fn(*mut *mut usize, *mut *mut u16) -> i32 =
                dialog.method(16);
            let mut filename = std::ptr::null_mut();
            hr(get_name(dialog.0, &mut filename)).unwrap();
            let file = string(filename);
            CoTaskMemFree(filename.cast());
            assert_eq!(file, "ChatGPT-C.mawemig");
            if let Some(expected) = default_export_path(name) {
                let get_folder: unsafe extern "system" fn(*mut *mut usize, *mut Handle) -> i32 =
                    dialog.method(13);
                let mut folder = std::ptr::null_mut();
                hr(get_folder(dialog.0, &mut folder)).unwrap();
                let directory = shell_item_path(Com(folder.cast())).unwrap();
                assert_eq!(Path::new(&directory).join(file), expected);
            }
        }
    }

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
    fn source_desktop_links_and_old_multiawe_pins_use_the_native_icon() {
        let temp = tempfile::tempdir().unwrap();
        let desktop = temp.path().join("Desktop");
        let pinned = temp.path().join("User Pinned");
        let taskbar = pinned.join("TaskBar");
        std::fs::create_dir(&desktop).unwrap();
        std::fs::create_dir_all(&taskbar).unwrap();
        let manager = std::env::current_exe().unwrap();
        let data = temp.path().join("data");
        let profile: Profile = serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4().to_string(), "createdAt":"", "app":"chatgpt",
            "name":"GPT Origin", "note":"", "color":"#123456", "source":"default", "root":"",
            "proxy":{"mode":"system","url":""}
        }))
        .unwrap();
        let group = "MultiAWE.Source.ChatGPT";
        let official_exe = temp.path().join("ChatGPT.exe");
        let native_icon = temp.path().join("icon-chatgpt.ico");
        let old = data.join(concat!(
            "assets/taskbar-a3789323c8549317cacd38dc1e822dde7030e77980929ed5cccba174370b100d-",
            "lobe-chatgpt-e8ac4c97a320b392-brand.ico"
        ));
        let desktop_link = desktop.join("renamed.lnk");
        let launch_pin = taskbar.join("manager-launch.lnk");
        let window_pin = taskbar.join("legacy-window.lnk");
        for path in [&desktop_link, &launch_pin] {
            create_for_profile(path, &manager, &profile, "GPT Origin", &old, false).unwrap();
        }
        // Older app windows used the MultiAWE group and their own relaunch target.
        write_link(
            &window_pin,
            &official_exe,
            &profile.id,
            "Window",
            &old,
            false,
            Some(group),
        )
        .unwrap();

        let mut protected = Vec::new();
        for (name, id, icon) in [
            ("official", "Vendor.App", &native_icon),
            ("other-group", "Vendor.App", &old),
            ("custom", group, &temp.path().join("custom.ico")),
        ] {
            let path = taskbar.join(format!("{name}.lnk"));
            write_link(
                &path,
                &official_exe,
                &profile.id,
                name,
                icon,
                false,
                Some(id),
            )
            .unwrap();
            protected.push((path.clone(), std::fs::read(&path).unwrap()));
        }
        refresh_icons_in(
            Ok(desktop),
            Some(&pinned),
            &data,
            &manager,
            &[profile],
            |app| (app == CHATGPT).then(|| native_icon.clone()),
        )
        .unwrap();
        for path in [&desktop_link, &launch_pin, &window_pin] {
            assert_eq!(
                read_icon_and_group(path),
                (native_icon.clone(), group.to_owned())
            );
        }
        for (path, original) in protected {
            assert_eq!(std::fs::read(path).unwrap(), original);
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
            refresh_icons_in(
                Ok(folder.clone()),
                None,
                &data,
                &exe,
                std::slice::from_ref(p),
                |_| None,
            )
            .unwrap()
        };
        update(&profile);
        let migrated = std::fs::read(&ours).unwrap();
        assert_ne!(migrated, original);
        update(&profile);
        assert_eq!(std::fs::read(&ours).unwrap(), migrated);
        let pinned = temp.path().join("pin.lnk");
        std::fs::rename(&ours, &pinned).unwrap();
        let (first_icon, group) = read_icon_and_group(&pinned);
        assert_eq!(group, format!("Local.MultiGPT.{}", profile.id));
        let original_cache = super::super::icon::ensure(&data, &profile).unwrap();
        let first_pixels = std::fs::read(&first_icon).unwrap();
        assert_eq!(first_pixels, std::fs::read(&original_cache).unwrap());
        let mut neighbor = profile.clone();
        neighbor.id = uuid::Uuid::new_v4().to_string();
        let neighbor_icon = super::super::icon::for_shell(&data, &neighbor).unwrap();
        profile.color = "#654321".into();
        update(&profile);
        assert_eq!(std::fs::read(&pinned).unwrap(), migrated);
        assert_eq!(read_icon_and_group(&pinned), (first_icon.clone(), group));
        let first_after_update = std::fs::read(&first_icon).unwrap();
        assert_eq!(first_after_update, first_pixels);
        assert_eq!(std::fs::read(original_cache).unwrap(), first_pixels);
        let recolored = super::super::icon::ensure(&data, &profile).unwrap();
        let changed = std::fs::read(&recolored).unwrap();
        assert_ne!(changed, first_pixels);
        let new_path = super::super::icon::for_shell(&data, &profile).unwrap();
        assert_ne!(new_path, first_icon);
        assert_eq!(std::fs::read(&new_path).unwrap(), changed);
        assert_eq!(std::fs::read(neighbor_icon).unwrap(), first_pixels);
        assert_eq!(
            super::super::icon::shell_resource(&recolored, &crate::identity::taskbar_id(&profile)),
            format!("{},0", new_path.display())
        );
        for (path, bytes) in preserved {
            assert_eq!(std::fs::read(path).unwrap(), bytes);
        }
    }

    #[test]
    fn refreshes_only_pinned_links_owned_by_the_exact_profile() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("User Pinned");
        let taskbar = root.join("TaskBar");
        let implicit = root.join("ImplicitAppShortcuts/0123456789abcdef");
        let outside = root.join("ImplicitAppShortcuts/unrelated");
        for dir in [&taskbar, &implicit, &outside] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let data = temp.path().join("data");
        let exe = std::env::current_exe().unwrap();
        let mut profile: Profile = serde_json::from_value(serde_json::json!({
            "id":uuid::Uuid::new_v4().to_string(),"createdAt":"","app":"chatgpt",
            "name":"Pin","note":"","color":"#123456","source":"imported","root":"",
            "proxy":{"mode":"system","url":""}
        }))
        .unwrap();
        let mut other = profile.clone();
        other.id = uuid::Uuid::new_v4().to_string();
        let wrong_icon = super::super::icon::for_shell(&data, &other).unwrap();
        let old = super::super::icon::for_shell(&data, &profile).unwrap();
        let group = crate::identity::taskbar_id(&profile);
        let good = [taskbar.join("good.lnk"), implicit.join("relaunch.lnk")];
        let other_exe = temp.path().join("official.exe");
        for path in &good {
            create_for_profile(path, &exe, &profile, "Pin", &old, false).unwrap();
            let _com = Apartment::new().unwrap();
            unsafe {
                let link = Com::create(&SHELL_LINK, &LINK_W).unwrap();
                let file = link.query(&PERSIST_FILE).unwrap();
                let load: unsafe extern "system" fn(*mut *mut usize, *const u16, u32) -> i32 =
                    file.method(5);
                hr(load(file.0, wide(path).as_ptr(), 2)).unwrap();
                let clear: unsafe extern "system" fn(*mut *mut usize, *const u16) -> i32 =
                    link.method(7);
                hr(clear(link.0, wide("").as_ptr())).unwrap();
                let save: unsafe extern "system" fn(*mut *mut usize, *const u16, i32) -> i32 =
                    file.method(6);
                hr(save(file.0, wide(path).as_ptr(), 1)).unwrap();
            }
        }
        let mut controls = Vec::new();
        for (dir, name, file, id, app_id, icon) in [
            (
                &taskbar,
                "target",
                &other_exe,
                &profile.id,
                group.as_str(),
                &old,
            ),
            (&implicit, "args", &exe, &other.id, group.as_str(), &old),
            (&implicit, "group", &exe, &profile.id, "Official.App", &old),
            (
                &taskbar,
                "icon",
                &exe,
                &profile.id,
                group.as_str(),
                &wrong_icon,
            ),
            (
                &outside,
                "location",
                &exe,
                &profile.id,
                group.as_str(),
                &old,
            ),
        ] {
            let path = dir.join(format!("{name}.lnk"));
            write_link(&path, file, id, name, icon, false, Some(app_id)).unwrap();
            controls.push((path.clone(), std::fs::read(path).unwrap()));
        }
        profile.color = "#654321".into();
        // A missing desktop must not prevent Shell's own two copies from refreshing.
        assert!(
            refresh_icons_in(
                Err(Error::new("no desktop")),
                Some(&root),
                &data,
                &exe,
                std::slice::from_ref(&profile),
                |_| None,
            )
            .is_err()
        );
        let new_icon = super::super::icon::for_shell(&data, &profile).unwrap();
        for path in &good {
            assert_eq!(read_icon_and_group(path), (new_icon.clone(), group.clone()));
        }
        for (path, bytes) in controls {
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
        let native_icon = temp.path().join("Claude.exe");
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
                None,
                &data,
                &exe,
                std::slice::from_ref(&profile),
                |_| Some(native_icon.clone()),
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
