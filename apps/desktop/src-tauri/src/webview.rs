use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Settings3, ICoreWebView2Settings4,
};
#[cfg(dev)]
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        ICoreWebView2AcceleratorKeyPressedEventArgs2, ICoreWebView2Controller,
    },
};
use windows_core::Interface;

pub(crate) fn configure(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        if let Err(error) = unsafe {
            (|| -> windows_core::Result<()> {
                let controller = webview.controller();
                let settings = controller.CoreWebView2()?.Settings()?;
                settings.SetAreDefaultContextMenusEnabled(false)?;
                if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
                    settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
                }
                let autofill = settings.cast::<ICoreWebView2Settings4>()?;
                autofill.SetIsGeneralAutofillEnabled(false)?;
                autofill.SetIsPasswordAutosaveEnabled(false)?;
                #[cfg(dev)]
                enable_f12(&controller)?;
                Ok(())
            })()
        } {
            log::warn!("Could not configure the desktop WebView: {error}");
        }
    })
}

#[cfg(dev)]
fn enable_f12(controller: &ICoreWebView2Controller) -> windows_core::Result<()> {
    const VK_F12: u32 = 0x7B;
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(|_, args| {
        let Some(args) = args else {
            return Ok(());
        };
        unsafe {
            let mut key = 0;
            args.VirtualKey(&mut key)?;
            if key != VK_F12 {
                return Ok(());
            }
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            args.KeyEventKind(&mut kind)?;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                && let Ok(args) = args.cast::<ICoreWebView2AcceleratorKeyPressedEventArgs2>()
            {
                args.SetIsBrowserAcceleratorKeyEnabled(true)?;
            }
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) }
}
