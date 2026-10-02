use super::*;
use crate::platform::windows::process;
use windows_sys::Win32::{
    Storage::Packaging::Appx::GetApplicationUserModelId,
    System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
    UI::WindowsAndMessaging::{
        SM_CXICON, SM_CXSMICON, SMTO_ABORTIFHUNG, SMTO_ERRORONEXIT, WM_GETICON, WM_SETICON,
    },
};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetSystemWindowsDirectoryW(buffer: *mut u16, size: u32) -> u32;
}

struct SourceGroup {
    id: String,
    name: String,
    launch: String,
    keep_native_command: bool,
}

impl SourceGroup {
    fn new(image: &Path, package_id: Option<&str>) -> Option<Self> {
        let name = image.file_stem()?.to_str()?;
        // These are the three desktop images accepted by the runtime classifier.
        let name = ["ChatGPT", "Claude", "Antigravity"]
            .into_iter()
            .find(|brand| name.eq_ignore_ascii_case(brand))?;
        if !image.is_absolute() {
            return None;
        }
        let launch = if let Some(id) = package_id {
            let mut dir = [0u16; 32768];
            let length =
                unsafe { GetSystemWindowsDirectoryW(dir.as_mut_ptr(), dir.len() as u32) } as usize;
            if length == 0 || length >= dir.len() {
                return None;
            }
            let explorer =
                PathBuf::from(String::from_utf16(&dir[..length]).ok()?).join("explorer.exe");
            format!(r#""{}" "shell:AppsFolder\{}""#, explorer.display(), id)
        } else {
            format!(r#""{}""#, image.display())
        };
        Some(Self {
            id: format!("MultiAWE.Source.{name}"),
            name: name.to_owned(),
            launch,
            keep_native_command: package_id.is_none(),
        })
    }

    fn for_process(process: &OwnedHandle) -> Option<Self> {
        let image = unsafe { process::image_path(process.0) }?;
        let mut id = [0u16; 256];
        let mut len = id.len() as u32;
        let package_id =
            (unsafe { GetApplicationUserModelId(process.0, &mut len, id.as_mut_ptr()) } == 0)
                .then(|| unsafe { string(id.as_ptr()) })
                .filter(|id| !id.is_empty());
        Self::new(Path::new(&image), package_id.as_deref())
    }
}

fn verified_process(pid: u32, created: u64) -> Option<OwnedHandle> {
    let process = OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
    (!process.0.is_null()
        && unsafe { process::ticks(process.0) }.is_some_and(|(time, _)| time == created))
    .then_some(process)
}

fn owns_window(pid: u32, hwnd: Handle) -> bool {
    let mut owner = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut owner) != 0 && owner == pid }
}

fn icon_message(hwnd: Handle, msg: u32, slot: usize, icon: usize) -> Result<usize> {
    let mut value = 0;
    require(
        unsafe {
            SendMessageTimeoutW(
                hwnd,
                msg,
                slot,
                icon as isize,
                SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
                150,
                &mut value,
            ) != 0
        },
        "源实例窗口未响应图标请求。",
    )?;
    Ok(value)
}

#[derive(Default)]
struct ChangedProperty(Option<(String, String)>);

impl ChangedProperty {
    fn set(&mut self, store: &Com, key: u32, desired: &str, keep_nonempty: bool) -> Result<bool> {
        let current = unsafe { get(store, key)? };
        if current == desired || keep_nonempty && !current.is_empty() {
            return Ok(false);
        }
        unsafe {
            set_app_id(store, key, desired)?;
        }
        let original = self
            .0
            .take()
            .filter(|(_, supplied)| supplied == &current)
            .map_or(current, |(old, _)| old);
        self.0 = Some((original, desired.to_owned()));
        Ok(true)
    }

    fn restore(&mut self, store: &Com, key: u32) -> Result<()> {
        if let Some((original, supplied)) = &self.0
            && unsafe { get(store, key)? } == *supplied
        {
            unsafe {
                set_property(store, key, (!original.is_empty()).then_some(original))?;
            }
        }
        self.0 = None;
        Ok(())
    }
}

#[derive(Default)]
struct SourceWindow {
    owner: (u32, u64),
    // Original and supplied handles; originals remain owned by the app.
    icons: [Option<(usize, usize)>; 2],
    command: ChangedProperty,
    resource: ChangedProperty,
    name: ChangedProperty,
    app_id: ChangedProperty,
    refresh: bool,
}

impl SourceWindow {
    fn apply(
        &mut self,
        hwnd: Handle,
        path: &Path,
        icons: &mut IconCache,
        group: &SourceGroup,
    ) -> Result<()> {
        let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
        for (slot, metric) in [SM_CXSMICON, SM_CXICON].into_iter().enumerate() {
            let icon = icons.load(path, unsafe { GetSystemMetricsForDpi(metric, dpi) })?;
            let current = icon_message(hwnd, WM_GETICON, slot, 0)?;
            if current != icon {
                let original = self.icons[slot]
                    .filter(|(_, supplied)| *supplied == current)
                    .map_or(current, |(original, _)| original);
                // A window might process WM_SETICON before its handler times out.
                self.icons[slot] = Some((original, icon));
                icon_message(hwnd, WM_SETICON, slot, icon)?;
            }
        }
        let store = unsafe { property_store(hwnd)? };
        self.refresh |= self
            .command
            .set(&store, 2, &group.launch, group.keep_native_command)?;
        self.refresh |= self
            .resource
            .set(&store, 3, &format!("{},0", path.display()), false)?;
        self.refresh |= self.name.set(&store, 4, &group.name, true)?;
        // A pre-existing official pin keeps its old icon. Publishing a distinct
        // group after the relaunch fields gives the running source its own full
        // taskbar icon. SetValue applies immediately to this window property store.
        if !self.app_id.set(&store, 5, &group.id, false)? && self.refresh {
            unsafe {
                set_app_id(&store, 5, &group.id)?;
            }
        }
        self.refresh = false;
        Ok(())
    }

    fn restore(&mut self, hwnd: Handle) -> Result<()> {
        let Some(_process) = verified_process(self.owner.0, self.owner.1) else {
            return Ok(());
        };
        if !owns_window(self.owner.0, hwnd) {
            return Ok(());
        }
        for (slot, pair) in self.icons.iter().enumerate() {
            if let Some((original, supplied)) = pair
                && icon_message(hwnd, WM_GETICON, slot, 0)? == *supplied
            {
                icon_message(hwnd, WM_SETICON, slot, *original)?;
            }
        }
        let store = unsafe { property_store(hwnd)? };
        self.command.restore(&store, 2)?;
        self.resource.restore(&store, 3)?;
        self.name.restore(&store, 4)?;
        self.app_id.restore(&store, 5)?;
        Ok(())
    }
}

#[derive(Default)]
pub struct SourceIcons {
    icons: IconCache,
    windows: HashMap<usize, SourceWindow>,
    groups: HashMap<(u32, u64), Option<SourceGroup>>,
}

impl SourceIcons {
    /// Externally started independent profiles get only their taskbar identity and icon.
    /// Relaunching their button must reopen the same registered profile.
    pub(crate) fn use_profile_group(
        &mut self,
        pid: u32,
        created: u64,
        profile: &Profile,
        manager: &Path,
    ) {
        let group = SourceGroup {
            id: format!("{}.{}", crate::identity::TASKBAR_ID_PREFIX, profile.id),
            launch: format!(r#""{}" --profile {}"#, manager.display(), profile.id),
            name: profile.name.clone(),
            keep_native_command: false,
        };
        self.groups.insert((pid, created), Some(group));
    }

    /// Synchronize the icons of verified source processes (PID, creation ticks, ICO).
    /// An empty target list releases the windows previously managed by this monitor.
    pub fn reconcile(&mut self, targets: &[(u32, u64, PathBuf)]) -> Result<()> {
        let _com = Apartment::new()?;
        let mut visible = HashSet::new();
        let mut error = None;
        self.groups.retain(|owner, _| {
            targets
                .iter()
                .any(|(pid, ticks, _)| owner == &(*pid, *ticks))
        });
        for (pid, ticks, path) in targets {
            let owner = (*pid, *ticks);
            let Some(process) = verified_process(*pid, *ticks) else {
                continue;
            };
            for (window, _, _) in windows_for(Some(*pid)) {
                if !owns_window(*pid, window as Handle) {
                    continue;
                }
                visible.insert(window);
                let state = self.windows.entry(window).or_default();
                if state.owner != owner {
                    *state = SourceWindow {
                        owner,
                        ..Default::default()
                    };
                }
                let group = self
                    .groups
                    .entry(owner)
                    .or_insert_with(|| SourceGroup::for_process(&process));
                if let Some(group) = group
                    && let Err(e) = state.apply(window as Handle, path, &mut self.icons, group)
                {
                    error.get_or_insert(e);
                }
            }
        }
        self.windows.retain(|window, state| {
            if visible.contains(window) {
                return true;
            }
            if let Err(e) = state.restore(*window as Handle) {
                error.get_or_insert(e);
                return true;
            }
            false
        });
        error.map_or(Ok(()), Err)
    }
}

impl Drop for SourceIcons {
    fn drop(&mut self) {
        let _ = self.reconcile(&[]);
        // A hung window might still hold one of our handles. Leave those specific
        // HICONs to the OS on process exit instead of destroying live icons.
        for window in self.windows.values() {
            for (_, supplied) in window.icons.iter().flatten() {
                self.icons.0.retain(|_, icon| icon != supplied);
            }
        }
    }
}

#[cfg(test)]
#[test]
fn relaunches_the_original_package_or_verified_desktop_executable() {
    let image = Path::new(r"C:\Program Files\Vendor\chatgpt.exe");
    let desktop = SourceGroup::new(image, None).unwrap();
    assert_eq!(desktop.id, "MultiAWE.Source.ChatGPT");
    assert_eq!(desktop.launch, r#""C:\Program Files\Vendor\chatgpt.exe""#);
    let packaged = SourceGroup::new(image, Some("Fixture_cw5n1h2txyewy!App")).unwrap();
    assert!(!packaged.keep_native_command);
    assert!(
        packaged
            .launch
            .ends_with(r#"\explorer.exe" "shell:AppsFolder\Fixture_cw5n1h2txyewy!App""#)
    );
    assert!(SourceGroup::new(Path::new("chatgpt.exe"), None).is_none());
}

#[cfg(test)]
pub(super) fn test_source_window(hwnd: Handle, tool: Handle) {
    let _com = Apartment::new().unwrap();
    let pid = std::process::id();
    let process = OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
    let created = unsafe { process::ticks(process.0) }.unwrap().0;
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/lobe/chatgpt-source.ico");
    let targets = [(pid, created, path.clone())];
    let old = [0, 1].map(|slot| icon_message(hwnd, WM_GETICON, slot, 0).unwrap());
    let resource = format!("{},0", path.display());
    unsafe {
        let store = property_store(hwnd).unwrap();
        set_app_id(&store, 2, "native.exe --official").unwrap();
        set_app_id(&store, 3, "native.exe,0").unwrap();
        set_app_id(&store, 4, "Native display name").unwrap();
        set_app_id(&store, 5, "Native.App").unwrap();
        let mut state = SourceIcons::default();
        let seed = |state: &mut SourceIcons| {
            state.groups.insert(
                (pid, created),
                SourceGroup::new(Path::new(r"C:\Vendor\ChatGPT.exe"), None),
            );
        };
        state
            .reconcile(&[(pid, created + 1, path.clone())])
            .unwrap();
        assert_eq!(get(&store, 3).unwrap(), "native.exe,0");
        seed(&mut state);
        state.reconcile(&targets).unwrap();
        state.reconcile(&targets).unwrap();
        assert_eq!(get(&store, 2).unwrap(), "native.exe --official");
        assert_eq!(get(&store, 3).unwrap(), resource);
        assert_eq!(get(&store, 4).unwrap(), "Native display name");
        assert_eq!(get(&store, 5).unwrap(), "MultiAWE.Source.ChatGPT");
        assert_eq!(title(pid).unwrap(), "Focus fixture");
        assert_eq!(get(&property_store(tool).unwrap(), 3).unwrap(), "");
        for (slot, original) in old.iter().enumerate() {
            assert_ne!(icon_message(hwnd, WM_GETICON, slot, 0).unwrap(), *original);
        }
        state.reconcile(&[]).unwrap();
        assert_eq!(get(&store, 3).unwrap(), "native.exe,0");
        assert_eq!(get(&store, 5).unwrap(), "Native.App");
        for (slot, original) in old.iter().enumerate() {
            assert_eq!(icon_message(hwnd, WM_GETICON, slot, 0).unwrap(), *original);
        }
        // Keep app-side changes on release; restore an originally absent ID.
        set_property(&store, 5, None).unwrap();
        seed(&mut state);
        state.reconcile(&targets).unwrap();
        assert_eq!(get(&store, 5).unwrap(), "MultiAWE.Source.ChatGPT");
        set_app_id(&store, 3, "native-update.ico,0").unwrap();
        drop(state);
        assert_eq!(get(&store, 3).unwrap(), "native-update.ico,0");
        assert_eq!(get(&store, 5).unwrap(), "");

        for id in 2..=5 {
            set_property(&store, id, None).unwrap();
        }
        let mut state = SourceIcons::default();
        seed(&mut state);
        state.reconcile(&targets).unwrap();
        assert_eq!(get(&store, 2).unwrap(), r#""C:\Vendor\ChatGPT.exe""#);
        assert_eq!(get(&store, 4).unwrap(), "ChatGPT");
        assert_eq!(get(&store, 5).unwrap(), "MultiAWE.Source.ChatGPT");
        assert_eq!(get(&store, 3).unwrap(), resource);
        state.reconcile(&[]).unwrap();
        for id in 2..=5 {
            assert_eq!(get(&store, id).unwrap(), "");
        }

        let temp = tempfile::tempdir().unwrap();
        let mut profile: Profile = serde_json::from_value(serde_json::json!({
            "id": "e9ac3ff7-e351-473b-aa56-11ffd220228a", "createdAt": "",
            "name": "Work", "note": "", "app": "chatgpt", "source": "imported",
            "color": "#bc2940", "root": "C:/Profiles/Work", "proxy": {"mode":"system","url":""}
        }))
        .unwrap();
        let manager = Path::new(r"C:\MultiAWE\multi-awe.exe");
        for color in ["#bc2940", "#2940bc"] {
            profile.color = color.to_owned();
            let path = crate::platform::windows::icon::ensure(temp.path(), &profile).unwrap();
            state.use_profile_group(pid, created, &profile, manager);
            state.reconcile(&[(pid, created, path.clone())]).unwrap();
            assert_eq!(
                get(&store, 5).unwrap(),
                format!("Local.MultiGPT.{}", profile.id)
            );
            assert_eq!(get(&store, 3).unwrap(), format!("{},0", path.display()));
            assert_eq!(
                get(&store, 2).unwrap(),
                format!(r#""{}" --profile {}"#, manager.display(), profile.id)
            );
        }
        state.reconcile(&[]).unwrap();
        assert_eq!(get(&store, 5).unwrap(), "");
    }
}
