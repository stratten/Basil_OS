//! `WindowsPlatform`: the Windows implementation of the helper's `Platform` interface.

use crate::{apps, audio_capture, audio_sessions, capture, hotkeys, pipe, system, system_audio, text, vault};
use basil_helper_core::file_vault::FileVault;
use basil_helper_core::hotkey_engine::HotkeyEngine;
use basil_helper_core::platform::{
    AppEntry, AudioDevice, AudioInput, AudioProcess, CaptureFailure, FailureSink, FrontmostApp, HelloInfo, InsertResult, OnScreenWindow, PcmSink, Platform, SelectedText, StreamEndpoint,
    SystemAudioTarget, WindowCapture,
};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

pub struct WindowsPlatform {
    vault: FileVault,
    sleep_assertions: u32,
    next_assertion: u32,
    hotkeys_started: bool,
}

impl WindowsPlatform {
    pub fn new() -> Self {
        Self { vault: vault::open_vault(), sleep_assertions: 0, next_assertion: 1, hotkeys_started: false }
    }
}

impl Platform for WindowsPlatform {
    fn hello(&self) -> HelloInfo {
        let mut capabilities: BTreeMap<&'static str, &'static str> = BTreeMap::new();
        for (name, state) in [
            ("hotkeys", "supported"),
            ("modifierOnlyHotkeys", "supported"),
            ("microphone", "supported"),
            ("audioStreaming", "supported"),
            ("audioLoopback", "supported"),
            ("selectedText", "supported"),
            ("textInsertion", "supported"),
            ("windowCapture", "supported"),
            ("onScreenWindows", "supported"),
            ("installedApps", "supported"),
            ("vault", "supported"),
            ("preventSleep", "supported"),
            ("calendar", "unsupported"),
            ("contacts", "unsupported"),
        ] {
            capabilities.insert(name, state);
        }
        HelloInfo { platform: "windows", display_server: "windows".to_string(), capabilities }
    }

    /// Windows has no system gate for the keyboard hook, accessibility, screen capture or automation, so those read as granted. Only the microphone has a real switch (Settings, Privacy, Microphone), which is read from the system's consent store.
    fn check_permissions(&self) -> BTreeMap<String, String> {
        let mut permissions = BTreeMap::new();
        permissions.insert("microphone".to_string(), system::microphone_permission().to_string());
        for kind in ["accessibility", "input_monitoring", "screen_recording", "apple_events"] {
            permissions.insert(kind.to_string(), "granted".to_string());
        }
        permissions
    }

    /// Windows does not prompt a desktop app for the microphone; the answer is whatever the privacy switch says, so asking just re-reads it.
    fn request_permission(&self, permission: &str, changed: &dyn Fn()) -> bool {
        let known = matches!(permission, "microphone" | "accessibility" | "input_monitoring" | "screen_recording" | "apple_events");
        if known {
            changed();
        }
        known
    }

    fn open_permission_settings(&self, permission: &str) {
        system::open_settings(system::permission_settings_uri(permission).unwrap_or("ms-settings:privacy"));
    }

    fn prevent_sleep(&mut self, _reason: &str) -> String {
        self.sleep_assertions += 1;
        system::set_sleep_inhibited(true);
        let id = format!("win-sleep-{}", self.next_assertion);
        self.next_assertion += 1;
        id
    }

    fn allow_sleep(&mut self, assertion_id: Option<&str>) {
        self.sleep_assertions = match assertion_id {
            Some(_) => self.sleep_assertions.saturating_sub(1),
            None => 0,
        };
        if self.sleep_assertions == 0 {
            system::set_sleep_inhibited(false);
        }
    }

    fn frontmost_app(&self) -> FrontmostApp {
        system::frontmost_app()
    }

    fn installed_apps(&self) -> Vec<AppEntry> {
        apps::installed_apps()
    }

    fn ensure_hotkey_listener(&mut self, engine: Arc<HotkeyEngine>) -> bool {
        if self.hotkeys_started {
            return true;
        }
        match hotkeys::start(engine) {
            Ok(()) => {
                self.hotkeys_started = true;
                true
            }
            Err(reason) => {
                eprintln!("[basil-win-helper] the keyboard hook could not start: {reason}");
                false
            }
        }
    }

    fn selected_text(&self) -> SelectedText {
        text::selected_text()
    }

    fn insert_text(&self, value: &str, mode: &str) -> InsertResult {
        text::insert_text(value, mode)
    }

    fn audio_devices(&self) -> (Vec<AudioDevice>, Vec<AudioDevice>) {
        audio_capture::list_devices()
    }

    fn bind_audio_endpoint(&self, stream_id: u32) -> Result<Box<dyn StreamEndpoint>, String> {
        Ok(Box::new(pipe::PipeEndpoint::create(stream_id)?))
    }

    fn open_microphone(&self, sink: PcmSink, ended: Arc<AtomicBool>) -> Result<Box<dyn AudioInput>, String> {
        audio_capture::open_default_microphone(sink, ended)
    }

    fn audio_processes(&self) -> Result<Vec<AudioProcess>, String> {
        audio_sessions::list_programs()
    }

    fn open_system_audio(&self, target: &SystemAudioTarget, sink: PcmSink, on_failure: FailureSink) -> Result<Box<dyn AudioInput>, String> {
        system_audio::open_system_audio(target, sink, on_failure)
    }

    fn capture_frontmost_window(&self) -> Result<WindowCapture, CaptureFailure> {
        capture::capture_frontmost_window()
    }

    fn list_on_screen_windows(&self) -> Vec<OnScreenWindow> {
        capture::list_on_screen_windows()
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
