//! Capturing the screen on Wayland, through the Screenshot portal.
//!
//! A Wayland program cannot read pixels that are not its own, and no program may ask for "the window in front". The Screenshot portal is the sanctioned route: the desktop shows a consent dialog the first time, remembers the answer for this application id, and from then on hands back a full-screen image without a prompt.
//!
//! That is a different promise from the macOS and Windows helpers, which return one window: this returns the whole screen as the user sees it. The foreground application's name and title come from the accessibility bus and label the image, and the helper says so in `system.hello` ("partial").

use crate::runtime::{block_on, register_with_portal};
use ashpd::desktop::screenshot::Screenshot;
use basil_helper_core::imaging::{decode_png, RgbaImage};
use std::path::PathBuf;
use std::time::Duration;
use tokio::time::timeout;

const CONSENT_WAIT: Duration = Duration::from_secs(90);

pub enum ScreenFailure {
    /// The user, or the desktop's stored answer, said no.
    Denied,
    Failed(String),
}

async fn take() -> Result<RgbaImage, ScreenFailure> {
    register_with_portal().await;
    let request = Screenshot::request().interactive(false).send().await.map_err(|e| classify(&e))?;
    let screenshot = request.response().map_err(|e| classify(&e))?;
    let path = file_uri_to_path(screenshot.uri().as_str()).ok_or_else(|| ScreenFailure::Failed(format!("the desktop returned a screenshot at an address that is not a local file: {}", screenshot.uri().as_str())))?;
    let bytes = std::fs::read(&path).map_err(|e| ScreenFailure::Failed(format!("the screenshot file could not be read: {e}")));
    // The portal writes the image where the user's screenshots go; a capture taken every few minutes must not pile up there.
    let _ = std::fs::remove_file(&path);
    decode_png(&bytes?).map_err(ScreenFailure::Failed)
}

/// The local path a `file://` address names, with percent-escapes decoded. `None` for any other kind of address.
pub fn file_uri_to_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    if !rest.starts_with('/') {
        return None;
    }
    let bytes = rest.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            decoded.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    Some(PathBuf::from(String::from_utf8(decoded).ok()?))
}

fn classify(error: &ashpd::Error) -> ScreenFailure {
    eprintln!("[basil-linux-helper] the Screenshot portal answered: {error:?}");
    match error {
        ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled) => ScreenFailure::Denied,
        ashpd::Error::Response(ashpd::desktop::ResponseError::Other) => ScreenFailure::Failed("the desktop ended the screenshot request without a decision; GNOME only asks for the one-time consent while a Basil window has keyboard focus".to_string()),
        other => ScreenFailure::Failed(format!("the Screenshot portal failed: {other}")),
    }
}

pub fn capture_screen() -> Result<RgbaImage, ScreenFailure> {
    block_on(async { timeout(CONSENT_WAIT, take()).await.unwrap_or_else(|_| Err(ScreenFailure::Failed("timed out waiting for the screenshot consent dialog".to_string()))) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_address_becomes_a_path_with_escapes_decoded() {
        assert_eq!(file_uri_to_path("file:///tmp/Screenshot%20from%202026.png"), Some(PathBuf::from("/tmp/Screenshot from 2026.png")));
        assert_eq!(file_uri_to_path("file://localhost/run/user/1000/a.png"), Some(PathBuf::from("/run/user/1000/a.png")));
        assert_eq!(file_uri_to_path("file:///caf%C3%A9.png"), Some(PathBuf::from("/café.png")));
    }

    #[test]
    fn anything_that_is_not_a_local_file_address_is_refused() {
        assert_eq!(file_uri_to_path("https://example.com/a.png"), None);
        assert_eq!(file_uri_to_path("file://remote-host/a.png"), None);
        assert_eq!(file_uri_to_path("file:///bad%2"), None);
        assert_eq!(file_uri_to_path("file:///bad%zz"), None);
        assert_eq!(file_uri_to_path(""), None);
    }
}
