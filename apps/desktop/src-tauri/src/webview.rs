use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Settings3, ICoreWebView2Settings4,
};
use windows_core::Interface;

pub(crate) fn configure(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        if let Err(error) = unsafe {
            (|| -> windows_core::Result<()> {
                let settings = webview.controller().CoreWebView2()?.Settings()?;
                settings.SetAreDefaultContextMenusEnabled(false)?;
                if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
                    settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
                }
                let autofill = settings.cast::<ICoreWebView2Settings4>()?;
                autofill.SetIsGeneralAutofillEnabled(false)?;
                autofill.SetIsPasswordAutosaveEnabled(false)
            })()
        } {
            log::warn!("Could not configure the desktop WebView: {error}");
        }
    })
}
