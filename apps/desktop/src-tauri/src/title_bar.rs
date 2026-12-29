use serde::Serialize;
use std::{
    cell::{Cell, RefCell},
    io,
    mem::size_of,
    ptr::{null, null_mut},
    rc::Rc,
};
use tauri::{Emitter, WebviewWindow};
use windows_sys::{
    Win32::{
        Foundation::{ERROR_CLASS_ALREADY_EXISTS, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{
            ClientToScreen, CombineRgn, CreateRectRgn, DeleteObject, HRGN, RGN_DIFF,
            ScreenToClient, SetWindowRgn,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
            Input::KeyboardAndMouse::{
                GetCapture, ReleaseCapture, SetCapture, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT,
                TrackMouseEvent,
            },
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
    core::w,
};

const WINDOW_CLASS: *const u16 = w!("MultiAweTitleBar");
const INTERACTION_EVENT: &str = "titlebar-interaction";
const DEFAULT_HEIGHT: i32 = 32;

thread_local! {
    // The main window, its title bar child, and both callbacks live on the UI thread.
    static TITLE_BAR: RefCell<Option<Rc<TitleBar>>> = const { RefCell::new(None) };
}

#[derive(Clone, Copy, Default)]
struct Size {
    height: i32,
    menu: i32,
    sidebar: [i32; 2],
    minimize: i32,
    maximize: i32,
    close: i32,
}

impl Size {
    fn scaled(self, dpi: u32, base_dpi: u32) -> Self {
        let scale = |value: i32| {
            (i64::from(value) * i64::from(dpi) + i64::from(base_dpi / 2)) / i64::from(base_dpi)
        };
        Self {
            height: scale(self.height) as i32,
            menu: scale(self.menu) as i32,
            sidebar: self.sidebar.map(|x| scale(x) as i32),
            minimize: scale(self.minimize) as i32,
            maximize: scale(self.maximize) as i32,
            close: scale(self.close) as i32,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Button {
    Menu,
    Minimize,
    Maximize,
    Close,
}

impl Button {
    fn hit_code(self) -> u32 {
        match self {
            Self::Menu => HTSYSMENU,
            Self::Minimize => HTMINBUTTON,
            Self::Maximize => HTMAXBUTTON,
            Self::Close => HTCLOSE,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Hovered,
    Pressed,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
struct Interaction {
    button: Button,
    state: State,
}

#[derive(Clone, Copy, Default)]
struct Layout {
    size: Size,
    width: i32,
    top: i32,
}

impl Layout {
    fn includes(self, point: POINT) -> bool {
        let [left, right] = self.size.sidebar;
        (0..self.width).contains(&point.x)
            && (self.top..self.size.height).contains(&point.y)
            && !(left..right).contains(&point.x)
    }

    // Let WebView2 handle the sidebar toggle directly, including focus and tooltips.
    fn native_region(self) -> HRGN {
        let [left, right] = self.size.sidebar;
        let height = (self.size.height - self.top).max(0);
        unsafe {
            let region = CreateRectRgn(0, 0, self.width, height);
            let toggle = CreateRectRgn(left, 0, right, height);
            CombineRgn(region, region, toggle, RGN_DIFF);
            DeleteObject(toggle);
            region
        }
    }

    fn button_at(self, x: i32) -> Option<Button> {
        let close_start = self.width - self.size.close;
        let maximize_start = close_start - self.size.maximize;
        let minimize_start = maximize_start - self.size.minimize;
        if x >= close_start {
            Some(Button::Close)
        } else if x >= maximize_start {
            Some(Button::Maximize)
        } else if x >= minimize_start {
            Some(Button::Minimize)
        } else if x < self.size.menu {
            Some(Button::Menu)
        } else {
            None
        }
    }
}

struct TitleBar {
    window: WebviewWindow,
    parent: HWND,
    hwnd: HWND,
    measured_size: Cell<(Size, u32)>,
    layout: Cell<Layout>,
    pressed: Cell<Option<Button>>,
    interaction: Cell<Option<Interaction>>,
}

impl TitleBar {
    fn set_interaction(&self, button: Option<Button>, state: State) {
        let interaction = button.map(|button| Interaction { button, state });
        if self.interaction.replace(interaction) != interaction {
            let _ = self
                .window
                .emit_to(self.window.label(), INTERACTION_EVENT, interaction);
        }
    }

    fn reposition(&self) {
        let mut client = RECT::default();
        unsafe {
            let (size, base_dpi) = self.measured_size.get();
            if size.height == 0 || IsIconic(self.parent) != 0 {
                self.layout.set(Layout::default());
                ShowWindow(self.hwnd, SW_HIDE);
                self.set_interaction(None, State::Hovered);
                return;
            }
            if GetClientRect(self.parent, &mut client) == 0 {
                return;
            }

            let dpi = GetDpiForWindow(self.parent).max(1);
            let size = size.scaled(dpi, base_dpi);
            // Leave Tauri's top resize target exposed in the restored window.
            let top = if IsZoomed(self.parent) == 0 {
                GetSystemMetricsForDpi(SM_CYFRAME, dpi)
            } else {
                0
            };
            let layout = Layout {
                size,
                width: client.right,
                top,
            };
            self.layout.set(layout);
            let region = layout.native_region();
            // Windows takes ownership of the region only on success.
            if SetWindowRgn(self.hwnd, region, 0) == 0 {
                DeleteObject(region);
            }
            SetWindowPos(
                self.hwnd,
                HWND_TOP,
                0,
                top,
                client.right,
                (size.height - top).max(0),
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    fn at(&self, mut point: POINT) -> Option<Option<Button>> {
        let layout = self.layout.get();
        (unsafe { ScreenToClient(self.parent, &mut point) } != 0 && layout.includes(point))
            .then(|| layout.button_at(point.x))
    }

    fn hit_code(&self, lparam: LPARAM) -> Option<LRESULT> {
        self.at(screen_point(lparam))
            .map(|button| button.map_or(HTCAPTION, Button::hit_code) as LRESULT)
    }

    fn current_button(&self) -> Option<Button> {
        let mut point = POINT::default();
        if unsafe { GetCursorPos(&mut point) } == 0 {
            return None;
        }
        self.at(point).flatten()
    }

    fn track_mouse_leave(&self) {
        let mut track = TRACKMOUSEEVENT {
            cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
            dwFlags: TME_LEAVE | TME_NONCLIENT,
            hwndTrack: self.hwnd,
            dwHoverTime: 0,
        };
        unsafe { TrackMouseEvent(&mut track) };
    }

    fn activate_button(&self, button: Button) {
        unsafe {
            let command = match button {
                Button::Menu => {
                    show_system_menu(self.parent, None);
                    return;
                }
                Button::Minimize => SC_MINIMIZE,
                Button::Maximize if IsZoomed(self.parent) != 0 => SC_RESTORE,
                Button::Maximize => SC_MAXIMIZE,
                Button::Close => SC_CLOSE,
            };
            PostMessageW(self.parent, WM_SYSCOMMAND, command as WPARAM, 0);
        }
    }
}

#[tauri::command]
pub(crate) fn set_titlebar_bounds(
    window: WebviewWindow,
    height: u32,
    menu_width: u32,
    sidebar: [u32; 2],
    minimize_width: u32,
    maximize_width: u32,
    close_width: u32,
) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }

    let dimension = |value: u32| value.min(u32::from(u16::MAX)) as i32;
    let size = Size {
        height: dimension(height),
        menu: dimension(menu_width),
        sidebar: sidebar.map(dimension),
        minimize: dimension(minimize_width),
        maximize: dimension(maximize_width),
        close: dimension(close_width),
    };
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            if let Err(error) = update_title_bar(owner, size) {
                log::warn!("Could not position the native title bar: {error}");
            }
        })
        .map_err(|error| error.to_string())
}

fn update_title_bar(window: WebviewWindow, size: Size) -> io::Result<()> {
    let parent = window.hwnd().map_err(io::Error::other)?.0;
    unsafe {
        let measured_size = (size, GetDpiForWindow(parent).max(1));
        if let Some(title_bar) = title_bar() {
            title_bar.measured_size.set(measured_size);
            title_bar.reposition();
            return Ok(());
        }
        if size.height == 0 {
            return Ok(());
        }

        // WebView2 owns mouse hit-testing inside its client area. This sibling captures
        // only title bar input and has no background brush, so the React UI shows through.
        let instance = GetModuleHandleW(null());
        let class = WNDCLASSW {
            style: CS_DBLCLKS,
            lpfnWndProc: Some(title_bar_proc),
            hInstance: instance,
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            lpszClassName: WINDOW_CLASS,
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_CLASS_ALREADY_EXISTS as i32) {
                return Err(error);
            }
        }
        let hwnd = CreateWindowExW(
            0,
            WINDOW_CLASS,
            null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            0,
            0,
            parent,
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return Err(io::Error::last_os_error());
        }
        if SetWindowSubclass(parent, Some(parent_proc), 0, 0) == 0 {
            let error = io::Error::last_os_error();
            DestroyWindow(hwnd);
            return Err(error);
        }

        let title_bar = Rc::new(TitleBar {
            window,
            parent,
            hwnd,
            measured_size: Cell::new(measured_size),
            layout: Cell::new(Layout::default()),
            pressed: Cell::new(None),
            interaction: Cell::new(None),
        });
        TITLE_BAR.with_borrow_mut(|stored| *stored = Some(title_bar.clone()));
        title_bar.reposition();
    }
    Ok(())
}

fn title_bar() -> Option<Rc<TitleBar>> {
    TITLE_BAR.with_borrow(Clone::clone)
}

fn screen_point(lparam: LPARAM) -> POINT {
    // Win32 packs signed screen coordinates into the two words of LPARAM.
    POINT {
        x: i32::from(lparam as i16),
        y: i32::from((lparam >> 16) as i16),
    }
}

unsafe extern "system" fn parent_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    subclass_id: usize,
    _: usize,
) -> LRESULT {
    unsafe {
        if msg == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, Some(parent_proc), subclass_id);
        }
        let result = DefSubclassProc(hwnd, msg, wparam, lparam);
        if let Some(title_bar) = title_bar().filter(|title_bar| title_bar.parent == hwnd) {
            match msg {
                WM_SIZE | WM_DPICHANGED => title_bar.reposition(),
                // A native move loop can hit-test its top-level window directly.
                WM_NCHITTEST if result == HTCLIENT as LRESULT => {
                    return title_bar.hit_code(lparam).unwrap_or(result);
                }
                _ => {}
            }
        }
        result
    }
}

unsafe extern "system" fn title_bar_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        if let Some(title_bar) = title_bar().filter(|title_bar| title_bar.hwnd == hwnd) {
            match msg {
                WM_NCHITTEST => return title_bar.hit_code(lparam).unwrap_or(HTNOWHERE as LRESULT),
                WM_NCMOUSEMOVE => {
                    title_bar.track_mouse_leave();
                    title_bar.set_interaction(
                        title_bar.at(screen_point(lparam)).flatten(),
                        State::Hovered,
                    );
                }
                WM_NCMOUSELEAVE => title_bar.set_interaction(None, State::Hovered),
                WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                    let hit = title_bar.at(screen_point(lparam));
                    match hit {
                        Some(None) => {
                            // Let the OS own move, drag-to-restore, and double-click handling.
                            SendMessageW(title_bar.parent, msg, HTCAPTION as WPARAM, lparam);
                        }
                        Some(Some(Button::Menu)) if msg == WM_NCLBUTTONDBLCLK => {
                            title_bar.activate_button(Button::Close);
                        }
                        Some(Some(button)) => {
                            SetCapture(hwnd);
                            if GetCapture() == hwnd {
                                title_bar.pressed.set(Some(button));
                                title_bar.set_interaction(Some(button), State::Pressed);
                            }
                        }
                        None => {}
                    }
                    return 0;
                }
                WM_MOUSEMOVE => {
                    if let Some(button) = title_bar.pressed.get() {
                        title_bar.set_interaction(
                            title_bar.current_button().filter(|over| *over == button),
                            State::Pressed,
                        );
                    }
                }
                WM_LBUTTONUP | WM_NCLBUTTONUP => {
                    if let Some(pressed) = title_bar.pressed.take() {
                        let hovered = title_bar.current_button();
                        ReleaseCapture();
                        title_bar.set_interaction(hovered, State::Hovered);
                        title_bar.track_mouse_leave();
                        if hovered == Some(pressed) {
                            title_bar.activate_button(pressed);
                        }
                        return 0;
                    }
                }
                WM_NCRBUTTONDOWN | WM_NCRBUTTONDBLCLK
                    if matches!(wparam as u32, HTCAPTION | HTSYSMENU) =>
                {
                    // Handle the release here rather than starting the child's default menu loop.
                    return 0;
                }
                WM_NCRBUTTONUP if matches!(wparam as u32, HTCAPTION | HTSYSMENU) => {
                    show_system_menu_at(title_bar.parent, screen_point(lparam));
                    return 0;
                }
                WM_CAPTURECHANGED | WM_CANCELMODE if title_bar.pressed.take().is_some() => {
                    if GetCapture() == hwnd {
                        ReleaseCapture();
                    }
                    title_bar.set_interaction(None, State::Hovered);
                }
                WM_NCDESTROY => TITLE_BAR.with_borrow_mut(|stored| _ = stored.take()),
                _ => {}
            }
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

#[tauri::command]
pub(crate) fn show_window_system_menu(
    window: WebviewWindow,
    x: Option<i32>,
    y: Option<i32>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }

    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            if let Ok(handle) = owner.hwnd() {
                show_system_menu(handle.0, x.zip(y));
            }
        })
        .map_err(|error| error.to_string())
}

fn show_system_menu(hwnd: HWND, position: Option<(i32, i32)>) {
    let (x, y) = position.unwrap_or_else(|| {
        let height = title_bar()
            .map(|title_bar| title_bar.layout.get().size.height)
            .unwrap_or_else(|| DEFAULT_HEIGHT * unsafe { GetDpiForWindow(hwnd) } as i32 / 96);
        (0, height)
    });
    let mut point = POINT { x, y };
    if unsafe { ClientToScreen(hwnd, &mut point) } != 0 {
        show_system_menu_at(hwnd, point);
    }
}

fn show_system_menu_at(hwnd: HWND, point: POINT) {
    unsafe {
        let menu = GetSystemMenu(hwnd, 0);
        if menu.is_null() {
            return;
        }

        let maximized = IsZoomed(hwnd) != 0;
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        for (action, enabled) in [
            (SC_RESTORE, maximized),
            (SC_MOVE, !maximized),
            (SC_SIZE, !maximized && style & WS_THICKFRAME != 0),
            (SC_MINIMIZE, style & WS_MINIMIZEBOX != 0),
            (SC_MAXIMIZE, !maximized && style & WS_MAXIMIZEBOX != 0),
        ] {
            let availability = if enabled { MF_ENABLED } else { MF_GRAYED };
            EnableMenuItem(menu, action, MF_BYCOMMAND | availability);
        }

        let action = TrackPopupMenuEx(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            hwnd,
            null(),
        );
        if action != 0 {
            PostMessageW(hwnd, WM_SYSCOMMAND, action as WPARAM, 0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Graphics::Gdi::PtInRegion;

    #[test]
    fn sidebar_clicks_reach_webview_after_dpi_change() {
        let size = Size {
            height: DEFAULT_HEIGHT,
            sidebar: [96, 128],
            ..Size::default()
        }
        .scaled(144, 96);
        for top in [0, 6] {
            let layout = Layout {
                size,
                width: 1080,
                top,
            };
            let region = layout.native_region();
            for (x, native) in [(143, true), (144, false), (191, false), (192, true)] {
                for y in [top, size.height - 1] {
                    assert_eq!(layout.includes(POINT { x, y }), native);
                    assert_eq!(unsafe { PtInRegion(region, x, y - top) } != 0, native);
                }
            }
            unsafe { DeleteObject(region) };
        }
    }
}
