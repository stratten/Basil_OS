//! The JSON-RPC router: parses one request line, calls the platform, and builds the response in the shapes the host (and the macOS helper) already use.

use crate::audio_processes::groups_json;
use crate::audio_stream::StreamManager;
use crate::events::EventSink;
use crate::hotkey_engine::HotkeyEngine;
use crate::imaging::{base64_encode, dhash_hex, encode_png};
use crate::platform::{AppEntry, CaptureFailure, LoginKeychainRead, Platform, SystemAudioTarget};
use serde_json::{json, Map, Value};
use std::sync::Arc;

pub const PROTOCOL_VERSION: &str = "basil-native-helper/v1";

const PARSE_ERROR: i64 = -32700;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const FAILED: i64 = -32000;

struct RpcError {
    code: i64,
    message: String,
}

impl RpcError {
    fn invalid(message: &str) -> Self {
        Self { code: INVALID_PARAMS, message: message.to_string() }
    }
    fn failed(message: impl Into<String>) -> Self {
        Self { code: FAILED, message: message.into() }
    }
}

type RpcResult = Result<Value, RpcError>;

pub struct Router {
    platform: Box<dyn Platform>,
    engine: Arc<HotkeyEngine>,
    streams: StreamManager,
    events: EventSink,
}

fn string_param<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get(key).and_then(Value::as_str)
}

fn stream_id_param(params: &Value) -> Option<u32> {
    params.get("streamId").and_then(Value::as_u64).and_then(|id| u32::try_from(id).ok())
}

fn app_entry_json(app: &AppEntry) -> Value {
    json!({ "bundleId": app.id, "name": app.name, "iconDataUrl": app.icon_data_url })
}

/// A name for an app that is no longer installed: the file name without its extension for a path, or the last component of a reverse-DNS id, with a capital first letter.
fn fallback_app_name(id: &str) -> String {
    let last = if id.contains('/') || id.contains('\\') {
        let file = id.rsplit(['/', '\\']).next().unwrap_or(id);
        file.rsplit_once('.').map(|(stem, _)| stem).filter(|stem| !stem.is_empty()).unwrap_or(file)
    } else {
        id.rsplit('.').next().unwrap_or(id)
    };
    let mut chars = last.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn architecture() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

impl Router {
    pub fn new(platform: Box<dyn Platform>, events: EventSink) -> Self {
        let engine = Arc::new(HotkeyEngine::new(events.clone()));
        Self { platform, engine, streams: StreamManager::new(), events, }
    }

    pub fn hotkey_engine(&self) -> Arc<HotkeyEngine> {
        self.engine.clone()
    }

    pub fn shutdown(&mut self) {
        self.streams.stop_all();
    }

    /// Handles one line from the host. Returns the response line, or `None` for a blank line.
    pub fn handle_line(&mut self, raw_line: &str) -> Option<String> {
        let line = raw_line.trim();
        if line.is_empty() {
            return None;
        }
        let request: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(_) => return Some(Self::error_response(&Value::Null, PARSE_ERROR, "Parse error")),
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let Some(method) = request.get("method").and_then(Value::as_str) else {
            return Some(Self::error_response(&id, PARSE_ERROR, "Parse error"));
        };
        let params = request.get("params").cloned().unwrap_or_else(|| Value::Object(Map::new()));
        Some(match self.dispatch(method, &params) {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string(),
            Err(error) => Self::error_response(&id, error.code, &error.message),
        })
    }

    fn error_response(id: &Value, code: i64, message: &str) -> String {
        json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }).to_string()
    }

    fn dispatch(&mut self, method: &str, params: &Value) -> RpcResult {
        match method {
            "system.hello" => Ok(self.hello()),
            "system.preventSleep" => {
                let reason = string_param(params, "reason").unwrap_or("Basil activity");
                Ok(json!({ "assertionId": self.platform.prevent_sleep(reason) }))
            }
            "system.allowSleep" => {
                self.platform.allow_sleep(string_param(params, "assertionId"));
                Ok(json!({ "ok": true }))
            }
            "system.checkPermissions" => Ok(json!({ "permissions": self.platform.check_permissions() })),
            "system.requestPermission" => {
                let permission = string_param(params, "permission").ok_or_else(|| RpcError::invalid("Missing permission"))?;
                let events = self.events.clone();
                let name = permission.to_string();
                let accepted = self.platform.request_permission(permission, &move || events("permissions.changed", json!({ "permission": name })));
                if accepted {
                    Ok(json!({ "ok": true }))
                } else {
                    Err(RpcError::invalid("Unrecognized permission kind"))
                }
            }
            "system.openPermissionSettings" | "system.openSystemSettings" => {
                if let Some(permission) = string_param(params, "permission").or_else(|| string_param(params, "section")) {
                    self.platform.open_permission_settings(permission);
                }
                Ok(json!({ "ok": true }))
            }
            "system.observeSessionState" => Ok(json!({ "ok": true })),
            "system.shortcutPreferences" => Ok(self.platform.shortcut_preferences()),
            "system.getFrontmostApp" => {
                let app = self.platform.frontmost_app();
                Ok(json!({ "appId": app.app_id, "appName": app.app_name, "pid": app.pid, "windowTitle": app.window_title }))
            }
            "system.listInstalledApps" => {
                let apps: Vec<Value> = self.platform.installed_apps().iter().map(|a| json!({ "id": a.id, "name": a.name, "path": a.id })).collect();
                Ok(json!({ "apps": apps }))
            }
            "apps.available" => Ok(json!({ "apps": self.platform.installed_apps().iter().map(app_entry_json).collect::<Vec<_>>() })),
            "apps.search" => {
                let query = string_param(params, "query").unwrap_or("").trim().to_lowercase();
                let found: Vec<Value> = self
                    .platform
                    .installed_apps()
                    .iter()
                    .filter(|app| !query.is_empty() && (app.name.to_lowercase().contains(&query) || app.id.to_lowercase().contains(&query)))
                    .map(app_entry_json)
                    .collect();
                Ok(json!({ "apps": found }))
            }
            "apps.resolve" => Ok(json!({ "apps": self.resolve_apps(params) })),
            "hotkeys.configure" => {
                let bindings = params.get("bindings").and_then(Value::as_array).cloned().unwrap_or_default();
                let outcome = self.engine.configure(&bindings);
                let tap_active = if bindings.is_empty() { false } else { self.platform.ensure_hotkey_listener(self.engine.clone()) };
                let conflicts: Vec<Value> = outcome.conflicts.iter().map(|(id, with)| json!({ "bindingId": id, "conflictsWith": with })).collect();
                Ok(json!({ "registered": outcome.registered, "conflicts": conflicts, "tapActive": tap_active }))
            }
            "hotkeys.startCapture" => {
                let binding_id = string_param(params, "bindingId").unwrap_or("capture");
                self.engine.start_capture(binding_id);
                let active = self.platform.ensure_hotkey_listener(self.engine.clone());
                Ok(json!({ "ok": true, "bindingId": binding_id, "tapActive": active }))
            }
            "hotkeys.cancelCapture" => {
                self.engine.cancel_capture();
                Ok(json!({ "ok": true }))
            }
            "text.getSelectedText" => {
                let selected = self.platform.selected_text();
                Ok(json!({ "text": selected.text, "sourceAppId": selected.source_app_id, "method": selected.method }))
            }
            "text.insertText" => {
                let text = string_param(params, "text").unwrap_or("");
                let mode = string_param(params, "mode").unwrap_or("paste_and_restore_clipboard");
                let result = self.platform.insert_text(text, mode);
                Ok(json!({ "inserted": result.inserted, "method": result.method }))
            }
            "audio.listDevices" => {
                let (inputs, outputs) = self.platform.audio_devices();
                let list = |devices: Vec<crate::platform::AudioDevice>| devices.into_iter().map(|d| json!({ "id": d.id, "name": d.name })).collect::<Vec<_>>();
                Ok(json!({ "inputs": list(inputs), "outputs": list(outputs), "runningAudioApps": [] }))
            }
            "audio.startStream" => {
                let rate = params.get("sampleRateHz").and_then(Value::as_u64).and_then(|r| u32::try_from(r).ok()).filter(|r| *r > 0).unwrap_or(16_000);
                let capture_microphone = params.get("captureMicrophone").and_then(Value::as_bool).unwrap_or(true);
                let started = self.streams.start_with(self.platform.as_ref(), rate, capture_microphone).map_err(RpcError::failed)?;
                Ok(json!({ "streamId": started.stream_id, "socketPath": started.address, "microphoneActive": started.microphone_active }))
            }
            "audio.listProcesses" => {
                let processes = self.platform.audio_processes().map_err(RpcError::failed)?;
                Ok(json!({ "groups": groups_json(&processes) }))
            }
            "audio.startSystemAudio" => {
                let stream_id = stream_id_param(params);
                let mode = string_param(params, "mode");
                let directory = string_param(params, "backupDirectory").filter(|d| !d.is_empty());
                let (Some(stream_id), Some(mode), Some(directory)) = (stream_id, mode.filter(|m| *m == "globalOutput" || *m == "selectedProcess"), directory) else {
                    return Err(RpcError::invalid("streamId, mode, and backupDirectory required"));
                };
                let target = if mode == "globalOutput" {
                    SystemAudioTarget::GlobalOutput
                } else {
                    let pid = params.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()).filter(|p| *p > 0).ok_or_else(|| RpcError::failed("A program must be chosen to capture its audio."))?;
                    SystemAudioTarget::Process { pid, name: string_param(params, "processName").unwrap_or("").to_string() }
                };
                let started = self.streams.start_system_audio(self.platform.as_ref(), stream_id, &target, std::path::Path::new(directory), self.events.clone()).map_err(RpcError::failed)?;
                Ok(json!({ "sourceName": started.source_name, "backupFile": started.backup_file }))
            }
            "audio.stopSystemAudio" => Ok(json!({ "ok": stream_id_param(params).map(|id| self.streams.stop_system_audio(id)).unwrap_or(false) })),
            "audio.pauseStream" => Ok(json!({ "ok": stream_id_param(params).map(|id| self.streams.pause(id)).unwrap_or(false) })),
            "audio.resumeStream" => Ok(json!({ "ok": stream_id_param(params).map(|id| self.streams.resume(id)).unwrap_or(false) })),
            "audio.stopStream" => Ok(json!({ "ok": stream_id_param(params).map(|id| self.streams.stop(id)).unwrap_or(false) })),
            "capture.captureFrontmostWindow" => Ok(self.capture_frontmost_window()),
            "capture.listOnScreenWindows" => {
                let windows: Vec<Value> = self
                    .platform
                    .list_on_screen_windows()
                    .into_iter()
                    .map(|w| {
                        json!({
                            "windowId": w.window_id, "ownerName": w.owner_name, "ownerPid": w.owner_pid, "bundleId": w.app_id, "title": w.title,
                            "bounds": { "x": w.x, "y": w.y, "width": w.width, "height": w.height }, "layer": w.layer,
                        })
                    })
                    .collect();
                Ok(json!({ "windows": windows }))
            }
            "vault.getItem" => {
                let (namespace, key) = self.vault_address(params)?;
                match self.platform.vault_get(&namespace, &key).map_err(RpcError::failed)? {
                    Some(value) => Ok(json!({ "value": value })),
                    None => Ok(json!({ "value": Value::Null })),
                }
            }
            "vault.setItem" => {
                let (namespace, key) = self.vault_address(params)?;
                let value = string_param(params, "value").ok_or_else(|| RpcError::invalid("namespace, key, and value required"))?;
                self.platform.vault_set(&namespace, &key, value).map_err(RpcError::failed)?;
                Ok(json!({ "ok": true }))
            }
            "vault.deleteItem" => {
                let (namespace, key) = self.vault_address(params)?;
                self.platform.vault_delete(&namespace, &key).map_err(RpcError::failed)?;
                Ok(json!({ "ok": true }))
            }
            "vault.listKeys" => {
                let namespace = string_param(params, "namespace").ok_or_else(|| RpcError::invalid("namespace required"))?;
                Ok(json!({ "keys": self.platform.vault_list(namespace).map_err(RpcError::failed)? }))
            }
            "loginKeychain.read" => {
                let key = Self::keychain_key(params)?;
                Ok(match self.platform.login_keychain_read(key) {
                    LoginKeychainRead::Found(value) => json!({ "status": "found", "value": value }),
                    LoginKeychainRead::Missing => json!({ "status": "missing" }),
                    LoginKeychainRead::Unreadable => json!({ "status": "unreadable" }),
                })
            }
            "loginKeychain.write" => {
                let key = Self::keychain_key(params)?;
                let value = string_param(params, "value").ok_or_else(|| RpcError::invalid("key and value required"))?;
                self.platform.login_keychain_write(key, value).map_err(RpcError::failed)?;
                Ok(json!({ "ok": true }))
            }
            "loginKeychain.delete" => {
                self.platform.login_keychain_delete(Self::keychain_key(params)?);
                Ok(json!({ "ok": true }))
            }
            "calendar.probeActiveMeetings" => Ok(json!({ "supported": false, "events": [] })),
            "contacts.lookupByEmail" => Ok(json!({ "supported": false, "contacts": [] })),
            other => Err(RpcError { code: METHOD_NOT_FOUND, message: format!("Method not found: {other}") }),
        }
    }

    fn hello(&self) -> Value {
        let info = self.platform.hello();
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "platform": info.platform,
            "arch": architecture(),
            "displayServer": info.display_server,
            "capabilities": info.capabilities,
        })
    }

    fn vault_address(&self, params: &Value) -> Result<(String, String), RpcError> {
        match (string_param(params, "namespace"), string_param(params, "key")) {
            (Some(namespace), Some(key)) => Ok((namespace.to_string(), key.to_string())),
            _ => Err(RpcError::invalid("namespace and key required")),
        }
    }

    fn keychain_key(params: &Value) -> Result<&str, RpcError> {
        string_param(params, "key").filter(|key| !key.is_empty()).ok_or_else(|| RpcError::invalid("key required"))
    }

    fn resolve_apps(&self, params: &Value) -> Vec<Value> {
        let installed = self.platform.installed_apps();
        params
            .get("bundleIds")
            .and_then(Value::as_array)
            .map(|ids| {
                ids.iter()
                    .filter_map(Value::as_str)
                    .map(|id| match installed.iter().find(|app| app.id.eq_ignore_ascii_case(id)) {
                        Some(app) => app_entry_json(app),
                        None => {
                            let name = fallback_app_name(id);
                            json!({ "bundleId": id, "name": if name.is_empty() { "Unknown App".to_string() } else { name }, "iconDataUrl": Value::Null })
                        }
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn capture_frontmost_window(&self) -> Value {
        match self.platform.capture_frontmost_window() {
            Ok(capture) => {
                let hash = dhash_hex(&capture.image);
                match encode_png(&capture.image) {
                    Ok(png) => json!({
                        "supported": true, "authorized": true, "appName": capture.app_name, "bundleId": capture.app_id,
                        "windowTitle": capture.window_title, "pid": capture.pid, "windowId": capture.window_id,
                        "width": capture.image.width, "height": capture.image.height, "dhash": hash, "imageBase64": base64_encode(&png),
                    }),
                    Err(detail) => json!({ "supported": true, "authorized": true, "error": "capture_failed", "detail": detail }),
                }
            }
            Err(CaptureFailure::PermissionDenied) => json!({ "supported": true, "authorized": false, "error": "screen_recording_permission_denied" }),
            Err(CaptureFailure::NoFrontmostApplication) => json!({ "supported": true, "authorized": true, "error": "no_frontmost_application" }),
            Err(CaptureFailure::NoVisibleWindow { app_name, app_id }) => {
                json!({ "supported": true, "authorized": true, "appName": app_name, "bundleId": app_id, "error": "no_visible_window" })
            }
            Err(CaptureFailure::Failed(detail)) => json!({ "supported": true, "authorized": true, "error": "capture_failed", "detail": detail }),
        }
    }
}
