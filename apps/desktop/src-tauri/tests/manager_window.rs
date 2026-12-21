#![cfg(windows)]

#[path = "../src/lifecycle/window.rs"]
mod window;

use tauri::{
    LogicalSize, WebviewUrl, WebviewWindowBuilder,
    test::{mock_context, noop_assets},
};
use windows_sys::Win32::{
    Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromWindow},
    UI::WindowsAndMessaging::{
        GWL_STYLE, GetWindowLongW, SW_MINIMIZE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        SetWindowLongW, SetWindowPos, ShowWindow, WS_MINIMIZE,
    },
};

#[test]
#[ignore = "opens a native Windows window and requires WebView2"]
fn manager_restores_after_windows_minimizes_it() -> Result<(), Box<dyn std::error::Error>> {
    let mut context = mock_context(noop_assets());
    let config: tauri::Config = serde_json::from_str(include_str!("../tauri.conf.json"))?;
    context.config_mut().app.windows = config.app.windows;
    let app = tauri::Builder::default().any_thread().build(context)?;
    let mut main = app.config().app.windows[0].clone();
    main.url = WebviewUrl::External("about:blank".parse()?);
    let webview = WebviewWindowBuilder::from_config(&app, &main)?
        .data_directory(std::env::current_exe()?.with_extension("WebView2"))
        .build()?;
    let window = webview.as_ref().window();
    let hwnd = window.hwnd()?.0;
    let default_size = window.outer_size()?;
    window.set_size(LogicalSize::new(860., 600.))?;
    let position = window.outer_position()?;
    let size = window.outer_size()?;

    for maximized in [false, true] {
        if maximized {
            window.maximize()?;
        }
        // Bypass Tao's WM_SYSCOMMAND handler as an external minimize can do.
        unsafe { ShowWindow(hwnd, SW_MINIMIZE) };
        assert!(window.is_minimized()?);
        window::hide_to_tray(&window)?;
        assert!(!window.is_visible()?);
        assert!(window.is_minimized()?);
        window::restore(&window)?;
        assert!(window.is_visible()?);
        assert!(!window.is_minimized()?);
        assert_eq!(window.is_maximized()?, maximized);
        if maximized {
            window.unmaximize()?;
        }
        assert_eq!(window.outer_position()?, position);
        assert_eq!(window.outer_size()?, size);
    }

    // Simulate a lost WS_MINIMIZE bit with the icon still parked off screen.
    unsafe {
        ShowWindow(hwnd, SW_MINIMIZE);
        let style = GetWindowLongW(hwnd, GWL_STYLE);
        SetWindowLongW(hwnd, GWL_STYLE, style & !(WS_MINIMIZE as i32));
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            -32000,
            -32000,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
        );
    }
    assert!(!window.is_minimized()?);
    assert!(window.outer_size()?.height < size.height);
    assert!(unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL) }.is_null());
    window::recover_collapsed(&window)?;
    assert_eq!(window.outer_size()?, default_size);
    assert!(!unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL) }.is_null());
    window.destroy()?;
    Ok(())
}
