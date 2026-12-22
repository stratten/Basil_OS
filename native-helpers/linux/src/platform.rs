//! `LinuxPlatform`: the Linux implementation of the helper's `Platform` interface.
//!
//! A Linux desktop is one of two very different things. On X11 any program may read the keyboard, the windows and the screen, and the helper does. On Wayland (the default on GNOME) the desktop deliberately gives no program the foreground window, other windows' pixels, the keyboard, or the selection, so the helper uses what the desktop does provide: the accessibility bus, the Screenshot, RemoteDesktop and GlobalShortcuts portals, PipeWire, and the Secret Service. Whatever is narrower than on macOS or Windows is reported as "partial" or "unsupported" in `system.hello`, never faked.

use crate::session::{detect, DisplayKind};
use crate::sleep::SleepInhibitors;
use crate::vault::SecretServiceVault;
use crate::x11::{keys as x11_keys, ops as x11_ops};
use crate::{apps, audio, audio_programs, hotkeys, socket, system_audio, wayland};
use basil_helper_core::hotkey_engine::HotkeyEngine;
use basil_helper_core::platform::{
    AppEntry, AudioDevice, AudioInput, AudioProcess, CaptureFailure, FailureSink, FrontmostApp, HelloInfo, InsertResult, OnScreenWindow, PcmSink, Platform, SelectedText, StreamEndpoint, SystemAudioTarget,
    WindowCapture,
};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

pub struct LinuxPlatform {
    vault: SecretServiceVault,
    sleep: SleepInhibitors,
    hotkeys: Option<hotkeys::PortalHotkeys>,
    x11_keys_running: bool,
    display: DisplayKind,
}

impl LinuxPlatform {
    pub fn new() -> Self {
        Self { vault: SecretServiceVault::new(), sleep: SleepInhibitors::new(), hotkeys: None, x11_keys_running: false, display: detect() }
    }
}

impl LinuxPlatform {
    /// Starts the XInput2 listener the first time, and reports whether it is running. The engine already holds the bindings, so later calls have nothing to push.
    fn ensure_x11_keys(&mut self, engine: Arc<HotkeyEngine>) -> bool {
        if !self.x11_keys_running {
            match x11_keys::start(engine) {
                Ok(()) => self.x11_keys_running = true,
                Err(reason) => {
                    eprintln!("[basil-linux-helper] hotkeys are unavailable: {reason}");
                    return false;
                }
            }
        }
        true
    }
}

/// What the helper can do on each kind of session, by capability name.
pub fn capabilities_for(display: DisplayKind) -> BTreeMap<&'static str, &'static str> {
    let (graphical, input) = match display {
        DisplayKind::X11 => ("supported", "supported"),
        DisplayKind::Wayland => ("partial", "partial"),
        DisplayKind::None => ("unsupported", "unsupported"),
    };
    let modifier_only = if display == DisplayKind::X11 { "supported" } else { "unsupported" };
    let mut capabilities = BTreeMap::new();
    for (name, state) in [
        ("hotkeys", input),
        ("modifierOnlyHotkeys", modifier_only),
        ("frontmostApp", graphical),
        ("selectedText", graphical),
        ("textInsertion", graphical),
        ("windowCapture", graphical),
        ("onScreenWindows", graphical),
        ("microphone", "supported"),
        ("audioStreaming", "supported"),
        ("audioLoopback", "supported"),
        ("installedApps", "supported"),
        ("vault", "supported"),
        ("preventSleep", "supported"),
        ("calendar", "unsupported"),
        ("contacts", "unsupported"),
    ] {
        capabilities.insert(name, state);
    }
    capabilities
}

impl Platform for LinuxPlatform {
    fn hello(&self) -> HelloInfo {
        let capabilities = capabilities_for(self.display);
        let display_server = std::env::var("XDG_SESSION_TYPE").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "unknown".to_string());
        HelloInfo { platform: "linux", display_server, capabilities }
    }

    /// Linux has no per-app permission gates for a desktop program, so each reads as granted. The portals prompt for the things that need consent, at the moment they are used.
    fn check_permissions(&self) -> BTreeMap<String, String> {
        ["microphone", "accessibility", "input_monitoring", "screen_recording", "apple_events"].iter().map(|kind| (kind.to_string(), "granted".to_string())).collect()
    }

    fn request_permission(&self, permission: &str, changed: &dyn Fn()) -> bool {
        let known = matches!(permission, "microphone" | "accessibility" | "input_monitoring" | "screen_recording" | "apple_events");
        if known {
            changed();
        }
        known
    }

    fn prevent_sleep(&mut self, reason: &str) -> String {
        self.sleep.acquire(reason)
    }

    fn allow_sleep(&mut self, assertion_id: Option<&str>) {
        self.sleep.release(assertion_id);
    }

    fn installed_apps(&self) -> Vec<AppEntry> {
        apps::installed_apps()
    }

    fn shortcut_preferences(&self) -> serde_json::Value {
        crate::shortcut_prefs::read()
    }

    fn frontmost_app(&self) -> FrontmostApp {
        match self.display {
            DisplayKind::X11 => x11_ops::frontmost_app(),
            DisplayKind::Wayland => wayland::frontmost_app(),
            DisplayKind::None => FrontmostApp::default(),
        }
    }

    fn selected_text(&self) -> SelectedText {
        match self.display {
            DisplayKind::X11 => x11_ops::selected_text(),
            DisplayKind::Wayland => wayland::selected_text(),
            DisplayKind::None => SelectedText { text: None, source_app_id: None, method: "unsupported".to_string() },
        }
    }

    fn insert_text(&self, text: &str, mode: &str) -> InsertResult {
        match self.display {
            DisplayKind::X11 => x11_ops::insert_text(text, mode),
            DisplayKind::Wayland => wayland::insert_text(&self.vault, text, mode),
            DisplayKind::None => InsertResult { inserted: false, method: "unsupported".to_string() },
        }
    }

    fn capture_frontmost_window(&self) -> Result<WindowCapture, CaptureFailure> {
        match self.display {
            DisplayKind::X11 => x11_ops::capture_frontmost_window(),
            DisplayKind::Wayland => wayland::capture_frontmost_window(),
            DisplayKind::None => Err(CaptureFailure::Failed("there is no graphical session to capture".to_string())),
        }
    }

    fn list_on_screen_windows(&self) -> Vec<OnScreenWindow> {
        match self.display {
            DisplayKind::X11 => x11_ops::list_on_screen_windows(),
            DisplayKind::Wayland => wayland::list_on_screen_windows(),
            DisplayKind::None => Vec::new(),
        }
    }

    fn ensure_hotkey_listener(&mut self, engine: Arc<HotkeyEngine>) -> bool {
        match self.display {
            DisplayKind::X11 => return self.ensure_x11_keys(engine),
            DisplayKind::None => return false,
            DisplayKind::Wayland => {}
        }
        if self.hotkeys.is_none() {
            match hotkeys::PortalHotkeys::start(engine.clone()) {
                Ok(portal) => self.hotkeys = Some(portal),
                Err(reason) => {
                    eprintln!("[basil-linux-helper] hotkeys are unavailable: {reason}");
                    return false;
                }
            }
        }
        if let Some(portal) = self.hotkeys.as_mut() {
            portal.update(engine.bindings());
        }
        true
    }

    fn audio_devices(&self) -> (Vec<AudioDevice>, Vec<AudioDevice>) {
        audio::list_devices()
    }

    fn bind_audio_endpoint(&self, stream_id: u32) -> Result<Box<dyn StreamEndpoint>, String> {
        Ok(Box::new(socket::SocketEndpoint::create(stream_id)?))
    }

    fn open_microphone(&self, sink: PcmSink, ended: Arc<AtomicBool>) -> Result<Box<dyn AudioInput>, String> {
        audio::open_default_microphone(sink, ended)
    }

    fn audio_processes(&self) -> Result<Vec<AudioProcess>, String> {
        audio_programs::list_programs()
    }

    fn open_system_audio(&self, target: &SystemAudioTarget, sink: PcmSink, on_failure: FailureSink) -> Result<Box<dyn AudioInput>, String> {
        system_audio::open(target, sink, on_failure)
    }

    fn vault_get(&self, namespace: &str, key: &str) -> Result<Option<String>, String> {
        self.vault.get(namespace, key)
    }

    fn vault_set(&self, namespace: &str, key: &str, value: &str) -> Result<(), String> {
        self.vault.set(namespace, key, value)
    }

    fn vault_delete(&self, namespace: &str, key: &str) -> Result<(), String> {
        self.vault.delete(namespace, key)
    }

    fn vault_list(&self, namespace: &str) -> Result<Vec<String>, String> {
        self.vault.list(namespace)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn x11_supports_everything_the_desktop_can_do_and_wayland_reports_the_narrower_paths_as_partial() {
        let x11 = capabilities_for(DisplayKind::X11);
        for name in ["hotkeys", "modifierOnlyHotkeys", "frontmostApp", "selectedText", "textInsertion", "windowCapture", "onScreenWindows"] {
            assert_eq!(x11[name], "supported", "{name} on X11");
        }
        let wayland = capabilities_for(DisplayKind::Wayland);
        for name in ["hotkeys", "frontmostApp", "selectedText", "textInsertion", "windowCapture", "onScreenWindows"] {
            assert_eq!(wayland[name], "partial", "{name} on Wayland");
        }
        assert_eq!(wayland["modifierOnlyHotkeys"], "unsupported");
    }

    #[test]
    fn with_no_graphical_session_only_the_non_graphical_features_remain() {
        let none = capabilities_for(DisplayKind::None);
        for name in ["hotkeys", "frontmostApp", "selectedText", "textInsertion", "windowCapture", "onScreenWindows"] {
            assert_eq!(none[name], "unsupported", "{name} with no session");
        }
        for name in ["microphone", "audioStreaming", "installedApps", "vault", "preventSleep"] {
            assert_eq!(none[name], "supported", "{name} with no session");
        }
    }
}
