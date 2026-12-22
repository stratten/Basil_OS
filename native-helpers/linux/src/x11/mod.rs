//! Everything the helper can do on an X11 session, which is more than on Wayland because X11 lets any program read the keyboard, the windows and the screen.
//!
//! `windows` reads the foreground window and the window list from the window manager (the EWMH properties) and grabs window pixels, `keys` listens to every key through XInput2 raw events, and `text` reads the selection and types or sets text.
//!
//! Each operation opens its own short-lived connection, except the key listener and the clipboard owner, which keep theirs for as long as they run. That keeps their event queues from mixing.

pub mod keys;
pub mod ops;
pub mod text;
pub mod windows;

use x11rb::connection::Connection;
use x11rb::protocol::xproto::Window;
use x11rb::rust_connection::RustConnection;

x11rb::atom_manager! {
    pub Atoms: AtomsCookie {
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST_STACKING,
        _NET_WM_PID,
        _NET_WM_NAME,
        _NET_WM_STATE,
        _NET_WM_STATE_HIDDEN,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_NORMAL,
        _NET_WM_WINDOW_TYPE_DIALOG,
        UTF8_STRING,
        CLIPBOARD,
        TARGETS,
        INCR,
        BASIL_SELECTION,
    }
}

pub struct X11 {
    pub conn: RustConnection,
    pub root: Window,
    pub atoms: Atoms,
}

impl X11 {
    /// Connects to the display named by `$DISPLAY`.
    pub fn connect() -> Result<Self, String> {
        let (conn, screen_num) = x11rb::connect(None).map_err(|e| format!("the X server could not be reached (is DISPLAY set?): {e}"))?;
        let root = conn.setup().roots.get(screen_num).ok_or("the X server reported no screen")?.root;
        let atoms = Atoms::new(&conn).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        Ok(Self { conn, root, atoms })
    }
}
