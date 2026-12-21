use super::*;
use crate::platform::windows::process;
use windows_sys::Win32::{
    System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
    UI::WindowsAndMessaging::{
        SM_CXICON, SM_CXSMICON, SMTO_ABORTIFHUNG, SMTO_ERRORONEXIT, WM_GETICON, WM_SETICON,
    },
};

struct WindowGroup {
    id: String,
    name: String,
    launch: String,
}

fn verified_process(pid: u32, created: u64) -> Option<OwnedHandle> {
    let process = OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
    (!process.0.is_null()
        && unsafe { process::ticks(process.0) }.is_some_and(|(time, _)| time == created))
    .then_some(process)
}

pub(super) fn owns_window(pid: u32, hwnd: Handle) -> bool {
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
        "实例窗口未响应图标请求。",
    )?;
    Ok(value)
}

impl IconCache {
    pub(super) fn for_dpi(&mut self, dpi: u32, path: &Path) -> Result<[usize; 2]> {
        Ok([
            self.load(path, unsafe { GetSystemMetricsForDpi(SM_CXSMICON, dpi) })?,
            self.load(path, unsafe { GetSystemMetricsForDpi(SM_CXICON, dpi) })?,
        ])
    }

    pub(super) fn apply_owned(&mut self, hwnd: Handle, path: &Path, new_group: bool) -> Result<()> {
        use windows_sys::Win32::UI::WindowsAndMessaging::SendNotifyMessageW;
        // A newly created Electron window may not pump messages until after ShowWindow.
        // Queue both handles without waiting so we can publish its taskbar group now.
        // The helper keeps the HICONs alive and rechecks them on show and refresh.
        let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
        for (slot, icon) in self.for_dpi(dpi, path)?.into_iter().enumerate() {
            if new_group {
                require(
                    unsafe { SendNotifyMessageW(hwnd, WM_SETICON, slot, icon as isize) } != 0,
                    "无法设置实例窗口图标。",
                )?;
            } else if icon_message(hwnd, WM_GETICON, slot, 0)? != icon {
                icon_message(hwnd, WM_SETICON, slot, icon)?;
            }
        }
        Ok(())
    }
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
struct IconWindow {
    owner: (u32, u64),
    // Original and supplied handles; originals remain owned by the app.
    icons: [Option<(usize, usize)>; 2],
    command: ChangedProperty,
    resource: ChangedProperty,
    name: ChangedProperty,
    app_id: ChangedProperty,
    refresh: bool,
}

impl IconWindow {
    fn apply(
        &mut self,
        hwnd: Handle,
        path: &Path,
        icons: &mut IconCache,
        group: &WindowGroup,
    ) -> Result<()> {
        let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
        for (slot, icon) in icons.for_dpi(dpi, path)?.into_iter().enumerate() {
            let current = icon_message(hwnd, WM_GETICON, slot, 0)?;
            if current != icon {
                let original = self.icons[slot]
                    .filter(|(_, supplied)| *supplied == current)
                    .map_or(current, |(original, _)| original);
                // A window might process WM_SETICON before its handler times out.
                self.icons[slot] = Some((original, icon));
                icon_message(hwnd, WM_SETICON, slot, icon)?;
                self.refresh = true;
            }
        }
        let store = unsafe { property_store(hwnd)? };
        self.refresh |= self.command.set(&store, 2, &group.launch, false)?;
        self.refresh |= self.resource.set(
            &store,
            3,
            &super::super::icon::shell_resource(path, &group.id),
            false,
        )?;
        self.refresh |= self.name.set(&store, 4, &group.name, true)?;
        // SetValue notifies the taskbar after the icon and relaunch fields are set.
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
pub(crate) struct WindowIcons {
    icons: IconCache,
    windows: HashMap<usize, IconWindow>,
    groups: HashMap<(u32, u64), WindowGroup>,
}

impl WindowIcons {
    /// Externally started independent profiles get only their taskbar identity and icon.
    /// Relaunching their button must reopen the same registered profile.
    pub(crate) fn use_profile_group(
        &mut self,
        pid: u32,
        created: u64,
        profile: &Profile,
        manager: &Path,
    ) {
        let group = WindowGroup {
            id: crate::identity::taskbar_id(profile),
            launch: format!(r#""{}" --profile {}"#, manager.display(), profile.id),
            name: profile.name.clone(),
        };
        self.groups.insert((pid, created), group);
    }

    /// Synchronize the icons of verified independent processes (PID, creation ticks, ICO).
    /// An empty target list releases the windows previously managed by this monitor.
    pub(crate) fn reconcile(&mut self, targets: &[(u32, u64, PathBuf)]) -> Result<()> {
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
            let Some(group) = self.groups.get(&owner) else {
                continue;
            };
            let Some(_process) = verified_process(*pid, *ticks) else {
                continue;
            };
            for (window, _, _) in enumerate(WindowScope::VisibleApp(*pid)) {
                if !owns_window(*pid, window as Handle) {
                    continue;
                }
                visible.insert(window);
                let state = self.windows.entry(window).or_default();
                if state.owner != owner {
                    *state = IconWindow {
                        owner,
                        ..Default::default()
                    };
                }
                if let Err(e) = state.apply(window as Handle, path, &mut self.icons, group) {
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

impl Drop for WindowIcons {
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
fn fixture_profile() -> Profile {
    serde_json::from_value(serde_json::json!({
        "id": "e9ac3ff7-e351-473b-aa56-11ffd220228a", "createdAt": "",
        "name": "Work", "note": "", "app": "chatgpt", "source": "imported",
        "color": "#bc2940", "root": "C:/Profiles/Work", "proxy": {"mode":"system","url":""}
    }))
    .unwrap()
}

#[cfg(test)]
pub(super) fn test_early_appearance(
    events: &AppearanceEvents,
    hwnd: Handle,
    tool: Handle,
) -> Appearance {
    use windows_sys::Win32::UI::WindowsAndMessaging::WM_SETTEXT;
    let deadline = Instant::now() + Duration::from_secs(2);
    assert!(events.wait_until(deadline));
    assert!(Instant::now() < deadline, "missed window creation event");
    let _com = Apartment::new().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let profile = fixture_profile();
    let path = crate::platform::windows::icon::ensure(temp.path(), &profile).unwrap();
    let mut appearance = Appearance::default();
    let manager = Path::new(r"C:\MultiAWE\multi-awe.exe");
    appearance
        .apply(std::process::id(), &profile, &path, manager)
        .unwrap();
    unsafe {
        let store = property_store(hwnd).unwrap();
        assert_eq!(
            get(&store, 5).unwrap(),
            crate::identity::taskbar_id(&profile)
        );
        assert_eq!(get(&store, 3).unwrap(), format!("{},0", path.display()));
        assert_eq!(get(&property_store(tool).unwrap(), 5).unwrap(), "");
        let dpi = GetDpiForWindow(hwnd).max(96);
        for (slot, expected) in appearance
            .icons
            .for_dpi(dpi, &path)
            .unwrap()
            .into_iter()
            .enumerate()
        {
            assert_eq!(icon_message(hwnd, WM_GETICON, slot, 0).unwrap(), expected);
            assert_eq!(icon_message(tool, WM_GETICON, slot, 0).unwrap(), 0);
        }
        let mut text = [0; 32];
        assert_eq!(GetWindowTextW(hwnd, text.as_mut_ptr(), 32), 0);
        let title = wide("Focus fixture");
        let mut result = 0;
        assert_ne!(
            SendMessageTimeoutW(
                hwnd,
                WM_SETTEXT,
                0,
                title.as_ptr() as isize,
                2,
                500,
                &mut result
            ),
            0
        );
    }
    appearance
}

#[cfg(test)]
pub(super) fn test_independent_window(hwnd: Handle, tool: Handle) {
    let _com = Apartment::new().unwrap();
    let pid = std::process::id();
    let process = OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
    let created = unsafe { process::ticks(process.0) }.unwrap().0;
    let old = [0, 1].map(|slot| icon_message(hwnd, WM_GETICON, slot, 0).unwrap());
    let temp = tempfile::tempdir().unwrap();
    let mut profile = fixture_profile();
    let manager = Path::new(r"C:\MultiAWE\multi-awe.exe");
    let mut state = WindowIcons::default();

    unsafe {
        let store = property_store(hwnd).unwrap();
        set_app_id(&store, 2, "native.exe --official").unwrap();
        set_app_id(&store, 3, "native.exe,0").unwrap();
        set_app_id(&store, 4, "Native display name").unwrap();
        set_app_id(&store, 5, "Native.App").unwrap();

        let path = crate::platform::windows::icon::ensure(temp.path(), &profile).unwrap();
        state.use_profile_group(pid, created + 1, &profile, manager);
        state.reconcile(&[(pid, created + 1, path)]).unwrap();
        assert_eq!(get(&store, 3).unwrap(), "native.exe,0");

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
        assert_eq!(title(pid).unwrap(), "Focus fixture");
        assert_eq!(get(&property_store(tool).unwrap(), 3).unwrap(), "");
        for (slot, original) in old.iter().enumerate() {
            assert_ne!(icon_message(hwnd, WM_GETICON, slot, 0).unwrap(), *original);
        }

        // Preserve an application's update while releasing our window changes.
        set_app_id(&store, 3, "native-update.ico,0").unwrap();
        state.reconcile(&[]).unwrap();
        assert_eq!(get(&store, 2).unwrap(), "native.exe --official");
        assert_eq!(get(&store, 3).unwrap(), "native-update.ico,0");
        assert_eq!(get(&store, 4).unwrap(), "Native display name");
        assert_eq!(get(&store, 5).unwrap(), "Native.App");
        for (slot, original) in old.iter().enumerate() {
            assert_eq!(icon_message(hwnd, WM_GETICON, slot, 0).unwrap(), *original);
        }
    }
}
