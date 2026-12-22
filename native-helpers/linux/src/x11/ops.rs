//! The `Platform` operations for an X11 session, assembled from the window, text and key modules.

use super::windows::{active_window, capture, client_windows, geometry, info, is_hidden, is_ordinary, WindowInfo};
use super::{text, X11};
use crate::apps::identify;
use crate::process::process_names;
use basil_helper_core::platform::{CaptureFailure, FrontmostApp, InsertResult, OnScreenWindow, SelectedText, WindowCapture};

/// The names a window's program goes by, most specific first, for matching it to an installed application.
fn candidate_names(window: &WindowInfo) -> Vec<String> {
    let mut names = vec![window.class.clone(), window.instance.clone()];
    names.extend(process_names(window.pid));
    names
}

pub fn frontmost_app() -> FrontmostApp {
    let Ok(x) = X11::connect() else { return FrontmostApp::default() };
    let Some(window) = active_window(&x) else { return FrontmostApp::default() };
    let details = info(&x, window);
    let (app_id, app_name) = identify(&candidate_names(&details));
    FrontmostApp { app_id, app_name, pid: details.pid, window_title: details.title }
}

pub fn capture_frontmost_window() -> Result<WindowCapture, CaptureFailure> {
    let x = X11::connect().map_err(CaptureFailure::Failed)?;
    let window = active_window(&x).ok_or(CaptureFailure::NoFrontmostApplication)?;
    let details = info(&x, window);
    let (app_id, app_name) = identify(&candidate_names(&details));
    if is_hidden(&x, window) {
        return Err(CaptureFailure::NoVisibleWindow { app_name, app_id: Some(app_id) });
    }
    let image = capture(&x, window).map_err(CaptureFailure::Failed)?;
    Ok(WindowCapture { app_name, app_id: Some(app_id), window_title: details.title, pid: details.pid, window_id: i64::from(window), image })
}

/// Ordinary, visible windows, front to back.
pub fn list_on_screen_windows() -> Vec<OnScreenWindow> {
    let Ok(x) = X11::connect() else { return Vec::new() };
    let mut windows = Vec::new();
    for window in client_windows(&x).into_iter().rev() {
        if is_hidden(&x, window) || !is_ordinary(&x, window) {
            continue;
        }
        let Some((left, top, width, height)) = geometry(&x, window) else { continue };
        let details = info(&x, window);
        let (app_id, owner_name) = identify(&candidate_names(&details));
        windows.push(OnScreenWindow {
            window_id: i64::from(window),
            owner_name,
            owner_pid: details.pid,
            app_id: Some(app_id),
            title: details.title,
            x: f64::from(left),
            y: f64::from(top),
            width: f64::from(width),
            height: f64::from(height),
            layer: 0,
        });
    }
    windows
}

pub fn selected_text() -> SelectedText {
    match text::primary_selection() {
        Ok(selected) => SelectedText { text: selected, source_app_id: Some(frontmost_app().app_id).filter(|id| !id.is_empty()), method: "x11_primary_selection".to_string() },
        Err(message) => {
            eprintln!("[basil-linux-helper] could not read the selection: {message}");
            SelectedText { text: None, source_app_id: None, method: "unavailable".to_string() }
        }
    }
}

pub fn insert_text(content: &str, mode: &str) -> InsertResult {
    let (outcome, method) = if mode == "clipboard_only" { (text::set_clipboard(content), "x11_clipboard") } else { (text::type_text(content), "x11_xtest_typing") };
    match outcome {
        Ok(()) => InsertResult { inserted: true, method: method.to_string() },
        Err(message) => {
            eprintln!("[basil-linux-helper] could not insert text: {message}");
            InsertResult { inserted: false, method: "failed".to_string() }
        }
    }
}
