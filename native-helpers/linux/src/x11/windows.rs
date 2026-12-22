//! The foreground window, the window list, and window pixels on X11, read through the EWMH properties a window manager publishes on the root window.

use super::X11;
use basil_helper_core::imaging::RgbaImage;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt, ImageFormat, Window};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WindowInfo {
    pub id: Window,
    pub title: String,
    pub pid: u32,
    /// `WM_CLASS` instance name, then class name.
    pub instance: String,
    pub class: String,
}

fn property_u32s(x: &X11, window: Window, property: Atom, kind: impl Into<Atom>, max_items: u32) -> Vec<u32> {
    x.conn.get_property(false, window, property, kind, 0, max_items).ok().and_then(|c| c.reply().ok()).and_then(|r| r.value32().map(|v| v.collect())).unwrap_or_default()
}

fn property_bytes(x: &X11, window: Window, property: Atom, kind: impl Into<Atom>) -> Vec<u8> {
    x.conn.get_property(false, window, property, kind, 0, 4096).ok().and_then(|c| c.reply().ok()).map(|r| r.value).unwrap_or_default()
}

/// The window the window manager says has focus, or `None` when nothing does (an empty desktop) or no EWMH window manager runs.
pub fn active_window(x: &X11) -> Option<Window> {
    property_u32s(x, x.root, x.atoms._NET_ACTIVE_WINDOW, AtomEnum::WINDOW, 1).first().copied().filter(|w| *w != 0)
}

pub fn info(x: &X11, window: Window) -> WindowInfo {
    let mut title = String::from_utf8_lossy(&property_bytes(x, window, x.atoms._NET_WM_NAME, x.atoms.UTF8_STRING)).to_string();
    if title.is_empty() {
        title = String::from_utf8_lossy(&property_bytes(x, window, AtomEnum::WM_NAME.into(), AtomEnum::STRING)).to_string();
    }
    let pid = property_u32s(x, window, x.atoms._NET_WM_PID, AtomEnum::CARDINAL, 1).first().copied().unwrap_or(0);
    let class_bytes = property_bytes(x, window, AtomEnum::WM_CLASS.into(), AtomEnum::STRING);
    let mut parts = class_bytes.split(|b| *b == 0).map(|p| String::from_utf8_lossy(p).to_string());
    let instance = parts.next().unwrap_or_default();
    let class = parts.next().unwrap_or_default();
    WindowInfo { id: window, title, pid, instance, class }
}

/// Every managed top-level window, bottom of the stack first.
pub fn client_windows(x: &X11) -> Vec<Window> {
    property_u32s(x, x.root, x.atoms._NET_CLIENT_LIST_STACKING, AtomEnum::WINDOW, 4096)
}

pub fn is_hidden(x: &X11, window: Window) -> bool {
    property_u32s(x, window, x.atoms._NET_WM_STATE, AtomEnum::ATOM, 64).contains(&x.atoms._NET_WM_STATE_HIDDEN)
}

/// Whether the window is an ordinary window, as opposed to a dock, tooltip, menu or desktop. A window that declares no type counts as ordinary, as the specification says.
pub fn is_ordinary(x: &X11, window: Window) -> bool {
    let types = property_u32s(x, window, x.atoms._NET_WM_WINDOW_TYPE, AtomEnum::ATOM, 16);
    types.is_empty() || types.contains(&x.atoms._NET_WM_WINDOW_TYPE_NORMAL) || types.contains(&x.atoms._NET_WM_WINDOW_TYPE_DIALOG)
}

/// Position on the screen and size of the window's drawable area.
pub fn geometry(x: &X11, window: Window) -> Option<(i32, i32, u32, u32)> {
    let size = x.conn.get_geometry(window).ok()?.reply().ok()?;
    let origin = x.conn.translate_coordinates(window, x.root, 0, 0).ok()?.reply().ok()?;
    Some((i32::from(origin.dst_x), i32::from(origin.dst_y), u32::from(size.width), u32::from(size.height)))
}

/// The window's pixels. Fails with a reason when the window is not on screen or the server uses a pixel format this does not read.
pub fn capture(x: &X11, window: Window) -> Result<RgbaImage, String> {
    let size = x.conn.get_geometry(window).map_err(|e| e.to_string())?.reply().map_err(|e| format!("the window has no geometry: {e}"))?;
    if size.width == 0 || size.height == 0 {
        return Err("the window is empty".to_string());
    }
    let setup = x.conn.setup();
    let bits_per_pixel = setup.pixmap_formats.iter().find(|f| f.depth == size.depth).map(|f| f.bits_per_pixel).unwrap_or(0);
    if bits_per_pixel != 32 || setup.image_byte_order != x11rb::protocol::xproto::ImageOrder::LSB_FIRST {
        return Err(format!("the X server uses a pixel format Basil does not read ({bits_per_pixel} bits per pixel at depth {})", size.depth));
    }
    let image = x.conn.get_image(ImageFormat::Z_PIXMAP, window, 0, 0, size.width, size.height, u32::MAX).map_err(|e| e.to_string())?.reply().map_err(|e| format!("the window could not be read (is it minimized or off screen?): {e}"))?;
    RgbaImage::from_bgra_opaque(u32::from(size.width), u32::from(size.height), &image.data)
}
