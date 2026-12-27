//! The window has no Windows title bar (tauri.conf.json): the page draws its buttons. What Windows still does for them is
//! its snap menu over the maximize button.
//!
//! Windows 11 opens the snap menu (halves, thirds, quarters) when the pointer rests on a maximize button, and it knows
//! that button by one answer: HTMAXBUTTON. The page can't give it, because WebView2's own window answers "page" for
//! every point. So a small window that draws nothing lies exactly over the button the page draws, and gives the answer.
//! The mouse then never reaches the page there: this window tells the page how its button should look, and does the
//! click itself.
//!
//! All of it runs on the window's own thread: commands that aren't `async`, window events and window messages do.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

/// Where the page draws the maximize button, in real pixels.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Place {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
}

/// How the page should draw the button: the pointer over it, and pressed.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
struct Look {
    over: bool,
    pressed: bool,
}

/// The page says where it draws the maximize button. None: it doesn't, so nothing may lie over the page there.
#[tauri::command]
pub fn maximize_button(window: WebviewWindow, place: Option<Place>) {
    #[cfg(windows)]
    button::put(&window, place);
    #[cfg(not(windows))]
    let _ = (window, place);
}

/// The window has a new size: the snap menu's window goes with the button.
pub fn resized(window: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(parent) = window.hwnd() {
        button::follow(parent);
    }
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
mod button {
    use super::{Look, Place};
    use std::cell::Cell;
    use tauri::{Emitter, WebviewWindow};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, FindWindowExW, GWLP_USERDATA, GetClientRect, GetParent,
        GetWindowLongPtrW, HTMAXBUTTON, HWND_TOP, IsZoomed, PostMessageW, RegisterClassExW,
        SC_MAXIMIZE, SC_RESTORE, SW_HIDE, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, WM_NCDESTROY, WM_NCHITTEST,
        WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE,
        WM_SYSCOMMAND, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS, WS_EX_NOPARENTNOTIFY,
    };
    use windows::core::{PCWSTR, w};

    const CLASS: PCWSTR = w!("ZOOCHATTR_MAXIMIZE_BUTTON");

    /// Belongs to the small window: made with it, dropped with it.
    struct Button {
        page: WebviewWindow,
        place: Cell<Option<Place>>,
        /// From the button's left edge to the window's right edge: that stays while the window changes its size. Not
        /// taken from the page, which can be a pixel or two wider than the window.
        right: Cell<i32>,
        look: Cell<Look>,
    }

    impl Button {
        fn show(&self, look: Look) {
            if self.look.replace(look) != look {
                let _ = self.page.emit("maximize-button", look);
            }
        }
    }

    pub fn put(window: &WebviewWindow, place: Option<Place>) {
        let Ok(parent) = window.hwnd() else {
            return;
        };
        let child = find(parent).or_else(|| place.and_then(|_| create(window, parent)));
        if let Some(button) = child.and_then(data) {
            button.place.set(place);
            if let Some(place) = place {
                button.right.set(width(parent) - place.left);
            }
            follow(parent);
        }
    }

    pub fn follow(parent: HWND) {
        let Some(child) = find(parent) else {
            return;
        };
        let Some(button) = data(child) else {
            return;
        };
        if let Some(place) = button.place.get() {
            let left = width(parent) - button.right.get();
            let how = SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW;
            // On top of the page's own window.
            let _ = unsafe {
                SetWindowPos(
                    child,
                    Some(HWND_TOP),
                    left,
                    place.top,
                    place.width,
                    place.height,
                    how,
                )
            };
        } else {
            let _ = unsafe { ShowWindow(child, SW_HIDE) };
            button.show(Look::default());
        }
    }

    fn width(parent: HWND) -> i32 {
        let mut area = RECT::default();
        let _ = unsafe { GetClientRect(parent, &mut area) };
        area.right
    }

    fn find(parent: HWND) -> Option<HWND> {
        unsafe { FindWindowExW(Some(parent), None, CLASS, PCWSTR::null()) }.ok()
    }

    /// Only for windows of `CLASS`, on their own thread. None while the window is being made or taken apart.
    fn data<'a>(child: HWND) -> Option<&'a Button> {
        unsafe { (GetWindowLongPtrW(child, GWLP_USERDATA) as *const Button).as_ref() }
    }

    fn create(window: &WebviewWindow, parent: HWND) -> Option<HWND> {
        let button = Button {
            page: window.clone(),
            place: Cell::new(None),
            right: Cell::new(0),
            look: Cell::new(Look::default()),
        };
        unsafe {
            let instance = GetModuleHandleW(PCWSTR::null()).ok()?;
            // No background and nothing painted: what the page draws under it stays visible.
            let class = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(answer),
                hInstance: instance.into(),
                lpszClassName: CLASS,
                ..Default::default()
            };
            // The second time it only says that it knows the class.
            RegisterClassExW(&class);
            let style = WS_CHILD | WS_CLIPSIBLINGS;
            let child = CreateWindowExW(
                WS_EX_NOPARENTNOTIFY,
                CLASS,
                PCWSTR::null(),
                style,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(instance.into()),
                None,
            )
            .ok()?;
            SetWindowLongPtrW(
                child,
                GWLP_USERDATA,
                Box::into_raw(Box::new(button)) as isize,
            );
            Some(child)
        }
    }

    unsafe extern "system" fn answer(
        child: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if let Some(button) = data(child) {
            match message {
                WM_NCHITTEST => return LRESULT(HTMAXBUTTON as isize),
                WM_NCMOUSEMOVE => {
                    if !button.look.get().over {
                        // Windows says when the pointer has left, but only once and only if asked.
                        let mut ask = TRACKMOUSEEVENT {
                            cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: TME_LEAVE | TME_NONCLIENT,
                            hwndTrack: child,
                            dwHoverTime: 0,
                        };
                        let _ = unsafe { TrackMouseEvent(&mut ask) };
                        button.show(Look {
                            over: true,
                            pressed: false,
                        });
                    }
                }
                WM_NCMOUSELEAVE => button.show(Look::default()),
                // Passed on, a press would draw Windows' old grey button here and hold the mouse until it's released.
                WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                    button.show(Look {
                        over: true,
                        pressed: true,
                    });
                    return LRESULT(0);
                }
                WM_NCLBUTTONUP => {
                    // Pressed somewhere else and only released here: not a click.
                    if button.look.get().pressed {
                        button.show(Look {
                            over: true,
                            pressed: false,
                        });
                        toggle(child);
                    }
                    return LRESULT(0);
                }
                WM_NCDESTROY => drop(unsafe {
                    Box::from_raw(SetWindowLongPtrW(child, GWLP_USERDATA, 0) as *mut Button)
                }),
                _ => {}
            }
        }
        unsafe { DefWindowProcW(child, message, wparam, lparam) }
    }

    /// What Windows does for a click on its own maximize button.
    fn toggle(child: HWND) {
        unsafe {
            let Ok(parent) = GetParent(child) else {
                return;
            };
            let command = if IsZoomed(parent).as_bool() {
                SC_RESTORE
            } else {
                SC_MAXIMIZE
            };
            let _ = PostMessageW(
                Some(parent),
                WM_SYSCOMMAND,
                WPARAM(command as usize),
                LPARAM(0),
            );
        }
    }
}
