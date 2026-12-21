use tauri::{Manager, Window};

pub(super) fn hide_to_tray(window: &Window) -> tauri::Result<()> {
    // Windows can minimize without sending Tao the exact SC_MINIMIZE it tracks.
    // Reapplying the current state syncs Tao with IsIconic before hide() rewrites
    // the window style, preserving WS_MINIMIZE and the original restore bounds.
    #[cfg(windows)]
    if window.is_minimized()? {
        window.minimize()?;
    }
    window.hide()
}

pub(super) fn restore(window: &Window) -> tauri::Result<()> {
    window.show()?;
    window.unminimize()?;
    #[cfg(windows)]
    recover_collapsed(window)?;
    window.set_focus()
}

#[cfg(windows)]
pub(super) fn recover_collapsed(window: &Window) -> tauri::Result<()> {
    use windows_sys::Win32::UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        WindowsAndMessaging::{SM_CXMINIMIZED, SM_CYMINIMIZED},
    };

    // A taskbar activation can focus a normal window stuck at the minimized
    // icon's size. Leave actual minimized windows and user-sized windows alone.
    let size = window.outer_size()?;
    let dpi = unsafe { GetDpiForWindow(window.hwnd()?.0) };
    let metric = |index| unsafe { GetSystemMetricsForDpi(index, dpi) as u32 };
    if size.width > metric(SM_CXMINIMIZED)
        || size.height > metric(SM_CYMINIMIZED)
        || !window.is_visible()?
        || window.is_minimized()?
        || window.is_maximized()?
    {
        return Ok(());
    }
    let windows = &window.config().app.windows;
    if let Some(config) = windows.iter().find(|c| c.label == window.label()) {
        window.set_size(tauri::LogicalSize::new(config.width, config.height))?;
        window.center()?;
    }
    Ok(())
}
