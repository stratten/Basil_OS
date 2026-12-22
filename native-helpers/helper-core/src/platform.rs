//! The interface a platform helper implements. Everything the host can ask for goes through `Platform`; the router in `rpc.rs` turns it into JSON-RPC.
//!
//! Every method has a default that reports the capability as unsupported, so a platform implements only what its operating system can actually do and says so honestly in `hello`.

use crate::hotkey_engine::HotkeyEngine;
use crate::imaging::RgbaImage;
use std::collections::BTreeMap;
use std::io::Write;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

pub struct HelloInfo {
    pub platform: &'static str,
    pub display_server: String,
    /// Capability name to "supported" or "unsupported" (or "partial").
    pub capabilities: BTreeMap<&'static str, &'static str>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FrontmostApp {
    pub app_id: String,
    pub app_name: String,
    pub pid: u32,
    pub window_title: String,
}

/// One installed application, in the shape the Excluded Apps pickers read (`bundleId`, `name`, `iconDataUrl`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppEntry {
    pub id: String,
    pub name: String,
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
}

/// A block of captured audio, interleaved, at the device's own channel count and rate.
pub struct PcmChunk {
    pub samples: Vec<f32>,
    pub channels: u16,
    pub sample_rate_hz: u32,
    pub timestamp_us: u64,
}

pub type PcmSink = Box<dyn FnMut(PcmChunk) + Send>;

/// A running capture; dropping it stops capture and releases the device.
pub trait AudioInput: Send {}

/// What a system-audio capture listens to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SystemAudioTarget {
    /// Everything the computer plays through its default output.
    GlobalOutput,
    /// One program's audio. `name` is what the host listed, used when the program's streams cannot be matched by process id (a sandboxed app reports an id from inside its sandbox).
    Process { pid: u32, name: String },
}

/// One program in the list the Notetaker offers for system-audio capture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioProcess {
    pub pid: u32,
    pub name: String,
    /// A desktop application, as opposed to a background process.
    pub is_app: bool,
    /// Producing sound right now.
    pub audio_active: bool,
    pub app_id: Option<String>,
    pub icon_data_url: Option<String>,
}

/// Called with a human-readable reason when a running system-audio capture stops on its own.
pub type FailureSink = Box<dyn Fn(String) + Send + Sync>;

/// The local endpoint (a Named Pipe or a Unix socket) the host connects to for one stream's frames.
pub trait StreamEndpoint: Send {
    /// What the host passes to `net.createConnection`.
    fn address(&self) -> String;
    /// Waits for the host to connect, then returns the writable side. Called once, on its own thread.
    fn accept(self: Box<Self>) -> std::io::Result<Box<dyn Write + Send>>;
    /// Returns something that makes a pending `accept` return, so a stream stopped before the host connected does not leave a thread behind.
    fn canceller(&self) -> Box<dyn Fn() + Send + Sync>;
}

pub struct WindowCapture {
    pub app_name: String,
    pub app_id: Option<String>,
    pub window_title: String,
    pub pid: u32,
    pub window_id: i64,
    pub image: RgbaImage,
}

pub enum CaptureFailure {
    PermissionDenied,
    NoFrontmostApplication,
    NoVisibleWindow { app_name: String, app_id: Option<String> },
    Failed(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct OnScreenWindow {
    pub window_id: i64,
    pub owner_name: String,
    pub owner_pid: u32,
    pub app_id: Option<String>,
    pub title: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub layer: i32,
}

pub struct SelectedText {
    pub text: Option<String>,
    pub source_app_id: Option<String>,
    pub method: String,
}

pub struct InsertResult {
    pub inserted: bool,
    pub method: String,
}

/// The namespace the login-keychain RPCs use inside the credential vault.
pub const LOGIN_KEYCHAIN_NAMESPACE: &str = "com.basil.loginKeychain";

pub enum LoginKeychainRead {
    Found(String),
    Missing,
    Unreadable,
}

pub trait Platform: Send {
    fn hello(&self) -> HelloInfo;

    fn check_permissions(&self) -> BTreeMap<String, String> {
        BTreeMap::new()
    }

    /// Asks the system for a permission, calling `changed` if the answer may have changed. Returns false for a permission name this platform does not know.
    fn request_permission(&self, _permission: &str, _changed: &dyn Fn()) -> bool {
        false
    }

    fn open_permission_settings(&self, _permission: &str) {}

    /// Starts holding the system awake and returns an assertion id.
    fn prevent_sleep(&mut self, _reason: &str) -> String {
        String::new()
    }

    /// Releases one assertion, or all of them when `assertion_id` is `None`.
    fn allow_sleep(&mut self, _assertion_id: Option<&str>) {}

    fn frontmost_app(&self) -> FrontmostApp {
        FrontmostApp::default()
    }

    fn installed_apps(&self) -> Vec<AppEntry> {
        Vec::new()
    }

    /// What the desktop itself has bound, so the host can warn when a Basil shortcut would lose to it. `functionKeysAreStandard` says F1 to F12 arrive as ordinary keys; `desktopShortcuts` lists `{ "source", "accelerator" }` entries in GTK accelerator form, for example `<Alt>space`. A platform that cannot read its desktop's shortcuts reports no list at all rather than an empty one.
    fn shortcut_preferences(&self) -> serde_json::Value {
        serde_json::json!({ "functionKeysAreStandard": true })
    }

    /// Makes sure the keyboard listener is feeding `engine`, starting it the first time. Returns whether a listener is active; false means hotkeys cannot fire, and the platform has said why on stderr.
    fn ensure_hotkey_listener(&mut self, _engine: Arc<HotkeyEngine>) -> bool {
        false
    }

    fn selected_text(&self) -> SelectedText {
        SelectedText { text: None, source_app_id: None, method: "unsupported".to_string() }
    }

    fn insert_text(&self, _text: &str, _mode: &str) -> InsertResult {
        InsertResult { inserted: false, method: "unsupported".to_string() }
    }

    fn audio_devices(&self) -> (Vec<AudioDevice>, Vec<AudioDevice>) {
        (Vec::new(), Vec::new())
    }

    fn bind_audio_endpoint(&self, _stream_id: u32) -> Result<Box<dyn StreamEndpoint>, String> {
        Err("audio streaming is not supported on this platform".to_string())
    }

    /// Starts capturing the default microphone into `sink`. If capture later dies on its own (the device was unplugged, say), the platform sets `ended`, and the stream closes so the host sees the interruption.
    fn open_microphone(&self, _sink: PcmSink, _ended: Arc<AtomicBool>) -> Result<Box<dyn AudioInput>, String> {
        Err("microphone capture is not supported on this platform".to_string())
    }

    /// The programs that are playing audio or could, for the Notetaker's "capture one app" choice. `Err` carries a message when the platform cannot list them.
    fn audio_processes(&self) -> Result<Vec<AudioProcess>, String> {
        Err("system audio capture is not supported on this platform".to_string())
    }

    /// Starts capturing what the computer is playing (all of it, or one program's) into `sink`. A capture that dies later on its own reports why through `on_failure`; the stream stays open so the host decides what to do.
    fn open_system_audio(&self, _target: &SystemAudioTarget, _sink: PcmSink, _on_failure: FailureSink) -> Result<Box<dyn AudioInput>, String> {
        Err("system audio capture is not supported on this platform".to_string())
    }

    fn capture_frontmost_window(&self) -> Result<WindowCapture, CaptureFailure> {
        Err(CaptureFailure::Failed("window capture is not supported on this platform".to_string()))
    }

    fn list_on_screen_windows(&self) -> Vec<OnScreenWindow> {
        Vec::new()
    }

    fn vault_get(&self, _namespace: &str, _key: &str) -> Result<Option<String>, String> {
        Err("the credential vault is not available on this platform".to_string())
    }

    fn vault_set(&self, _namespace: &str, _key: &str, _value: &str) -> Result<(), String> {
        Err("the credential vault is not available on this platform".to_string())
    }

    fn vault_delete(&self, _namespace: &str, _key: &str) -> Result<(), String> {
        Err("the credential vault is not available on this platform".to_string())
    }

    fn vault_list(&self, _namespace: &str) -> Result<Vec<String>, String> {
        Err("the credential vault is not available on this platform".to_string())
    }

    fn login_keychain_read(&self, key: &str) -> LoginKeychainRead {
        match self.vault_get(LOGIN_KEYCHAIN_NAMESPACE, key) {
            Ok(Some(value)) => LoginKeychainRead::Found(value),
            Ok(None) => LoginKeychainRead::Missing,
            Err(_) => LoginKeychainRead::Unreadable,
        }
    }

    fn login_keychain_write(&self, key: &str, value: &str) -> Result<(), String> {
        self.vault_set(LOGIN_KEYCHAIN_NAMESPACE, key, value)
    }

    fn login_keychain_delete(&self, key: &str) {
        let _ = self.vault_delete(LOGIN_KEYCHAIN_NAMESPACE, key);
    }
}
