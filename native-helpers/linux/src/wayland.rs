//! The `Platform` operations for a Wayland session, assembled from the accessibility bus (what is open, what is selected), the Screenshot portal (pixels) and the RemoteDesktop portal (typing).
//!
//! Each of these is narrower than its macOS or Windows counterpart, and the results say so: the capture is the whole screen labeled with the foreground application, window positions are not known, and typing needs a one-time consent.

use crate::apps::identify;
use crate::atspi_tree::{self, Selection};
use crate::keysyms::first_character_beyond_ascii;
use crate::process::process_names;
use crate::vault::SecretServiceVault;
use crate::wayland_input;
use crate::wayland_screen::{capture_screen, ScreenFailure};
use basil_helper_core::platform::{CaptureFailure, FrontmostApp, InsertResult, OnScreenWindow, SelectedText, WindowCapture};

/// GNOME Shell publishes its own "Main stage" and overview as accessible windows; they are the desktop, not something the user is working in.
const COMPOSITOR_NAME: &str = "gnome-shell";

fn candidate_names(app_name: &str, pid: u32) -> Vec<String> {
    let mut names = vec![app_name.to_string()];
    names.extend(process_names(pid));
    names
}

pub fn frontmost_app() -> FrontmostApp {
    let Some(foreground) = atspi_tree::foreground() else { return FrontmostApp::default() };
    let (app_id, app_name) = identify(&candidate_names(&foreground.app_name, foreground.pid));
    FrontmostApp { app_id, app_name: if app_name.is_empty() { foreground.app_name } else { app_name }, pid: foreground.pid, window_title: foreground.window_title }
}

/// The whole screen, labeled with the foreground application. Wayland gives no way to ask for one window's pixels.
pub fn capture_frontmost_window() -> Result<WindowCapture, CaptureFailure> {
    let foreground = atspi_tree::foreground().ok_or(CaptureFailure::NoFrontmostApplication)?;
    let (app_id, app_name) = identify(&candidate_names(&foreground.app_name, foreground.pid));
    let image = capture_screen().map_err(|failure| match failure {
        ScreenFailure::Denied => CaptureFailure::PermissionDenied,
        ScreenFailure::Failed(detail) => CaptureFailure::Failed(detail),
    })?;
    Ok(WindowCapture { app_name, app_id: Some(app_id), window_title: foreground.window_title, pid: foreground.pid, window_id: 0, image })
}

/// Windows the toolkits have published, with sizes but without positions (Wayland does not tell programs where windows are).
pub fn list_on_screen_windows() -> Vec<OnScreenWindow> {
    atspi_tree::list_windows()
        .into_iter()
        .filter(|w| w.showing && w.app_name != COMPOSITOR_NAME)
        .enumerate()
        .map(|(index, w)| {
            let (app_id, owner_name) = identify(&candidate_names(&w.app_name, w.pid));
            OnScreenWindow { window_id: index as i64 + 1, owner_name, owner_pid: w.pid, app_id: Some(app_id), title: w.title, x: 0.0, y: 0.0, width: f64::from(w.width), height: f64::from(w.height), layer: 0 }
        })
        .collect()
}

pub fn selected_text() -> SelectedText {
    match atspi_tree::selected_text() {
        Selection::Text { text, app_name, pid } => {
            let (app_id, _) = identify(&candidate_names(&app_name, pid));
            SelectedText { text: Some(text), source_app_id: Some(app_id).filter(|id| !id.is_empty()), method: "atspi_text_selection".to_string() }
        }
        Selection::Refused => SelectedText { text: None, source_app_id: None, method: "password_field_refused".to_string() },
        Selection::None => SelectedText { text: None, source_app_id: None, method: "atspi_no_selection".to_string() },
    }
}

/// Types the text, if every character in it can be relied on to arrive. The clipboard-only mode is not offered on Wayland: a program that is not focused cannot own the selection. Characters beyond ASCII are refused rather than typed, because the compositor drops any that the keyboard layout lacks and reports no error; the portal's clipboard could carry them but would overwrite the user's clipboard with no way to put it back.
pub fn insert_text(vault: &SecretServiceVault, text: &str, mode: &str) -> InsertResult {
    if mode == "clipboard_only" {
        return InsertResult { inserted: false, method: "clipboard_only_unsupported_on_wayland".to_string() };
    }
    if let Some(character) = first_character_beyond_ascii(text) {
        eprintln!("[basil-linux-helper] not typing: {character:?} may not be on the active keyboard layout, and the desktop would drop it without saying so");
        return InsertResult { inserted: false, method: "non_ascii_unsupported_on_wayland".to_string() };
    }
    match wayland_input::insert_text(vault, text) {
        Ok(method) => InsertResult { inserted: true, method: method.to_string() },
        Err(message) => {
            eprintln!("[basil-linux-helper] could not insert text: {message}");
            InsertResult { inserted: false, method: "failed".to_string() }
        }
    }
}
