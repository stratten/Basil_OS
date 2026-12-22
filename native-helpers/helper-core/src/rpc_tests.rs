use crate::events::{null_sink, EventSink};
use crate::imaging::RgbaImage;
use crate::platform::*;
use crate::rpc::Router;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct FakePlatform {
    vault: Arc<Mutex<HashMap<(String, String), String>>>,
    capture: Option<fn() -> Result<WindowCapture, CaptureFailure>>,
    listener_started: Arc<Mutex<u32>>,
    audio_programs: Option<Vec<AudioProcess>>,
}

impl Platform for FakePlatform {
    fn hello(&self) -> HelloInfo {
        let mut capabilities = BTreeMap::new();
        capabilities.insert("hotkeys", "supported");
        HelloInfo { platform: "test", display_server: "fake".to_string(), capabilities }
    }
    fn request_permission(&self, permission: &str, changed: &dyn Fn()) -> bool {
        if permission == "microphone" {
            changed();
            true
        } else {
            false
        }
    }
    fn installed_apps(&self) -> Vec<AppEntry> {
        vec![
            AppEntry { id: "C:\\Apps\\Zoom.exe".to_string(), name: "Zoom".to_string(), icon_data_url: None },
            AppEntry { id: "C:\\Apps\\Slack.exe".to_string(), name: "Slack".to_string(), icon_data_url: None },
        ]
    }
    fn ensure_hotkey_listener(&mut self, _engine: Arc<crate::hotkey_engine::HotkeyEngine>) -> bool {
        *self.listener_started.lock().unwrap() += 1;
        true
    }
    fn audio_processes(&self) -> Result<Vec<AudioProcess>, String> {
        self.audio_programs.clone().ok_or_else(|| "system audio capture is not supported on this platform".to_string())
    }
    fn capture_frontmost_window(&self) -> Result<WindowCapture, CaptureFailure> {
        match self.capture {
            Some(capture) => capture(),
            None => Err(CaptureFailure::NoFrontmostApplication),
        }
    }
    fn vault_get(&self, namespace: &str, key: &str) -> Result<Option<String>, String> {
        Ok(self.vault.lock().unwrap().get(&(namespace.to_string(), key.to_string())).cloned())
    }
    fn vault_set(&self, namespace: &str, key: &str, value: &str) -> Result<(), String> {
        self.vault.lock().unwrap().insert((namespace.to_string(), key.to_string()), value.to_string());
        Ok(())
    }
    fn vault_delete(&self, namespace: &str, key: &str) -> Result<(), String> {
        self.vault.lock().unwrap().remove(&(namespace.to_string(), key.to_string()));
        Ok(())
    }
    fn vault_list(&self, namespace: &str) -> Result<Vec<String>, String> {
        let mut keys: Vec<String> = self.vault.lock().unwrap().keys().filter(|(ns, _)| ns == namespace).map(|(_, key)| key.clone()).collect();
        keys.sort();
        Ok(keys)
    }
}

fn router_with(platform: FakePlatform, sink: EventSink) -> Router {
    Router::new(Box::new(platform), sink)
}

fn call(router: &mut Router, method: &str, params: Value) -> Value {
    let line = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params }).to_string();
    serde_json::from_str(&router.handle_line(&line).unwrap()).unwrap()
}

#[test]
fn hello_reports_the_protocol_the_platform_and_its_capabilities() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    let response = call(&mut router, "system.hello", json!({}));
    assert_eq!(response["id"], 7);
    assert_eq!(response["result"]["protocolVersion"], "basil-native-helper/v1");
    assert_eq!(response["result"]["platform"], "test");
    assert_eq!(response["result"]["capabilities"]["hotkeys"], "supported");
    assert!(["arm64", "x64"].contains(&response["result"]["arch"].as_str().unwrap()));
}

#[test]
fn malformed_input_and_unknown_methods_get_json_rpc_errors() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    assert!(router.handle_line("   ").is_none());
    let parse: Value = serde_json::from_str(&router.handle_line("{not json").unwrap()).unwrap();
    assert_eq!(parse["error"]["code"], -32700);
    assert_eq!(parse["id"], Value::Null);
    let no_method: Value = serde_json::from_str(&router.handle_line(r#"{"jsonrpc":"2.0","id":3}"#).unwrap()).unwrap();
    assert_eq!((no_method["error"]["code"].as_i64(), no_method["id"].as_i64()), (Some(-32700), Some(3)));
    let unknown = call(&mut router, "nothing.here", json!({}));
    assert_eq!(unknown["error"]["code"], -32601);
    assert!(unknown["error"]["message"].as_str().unwrap().contains("nothing.here"));
}

#[test]
fn strings_with_quotes_backslashes_and_unicode_survive_a_vault_round_trip() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    let value = "tok\"en\\with\nnewline and \u{1F33F} é";
    assert_eq!(call(&mut router, "vault.setItem", json!({ "namespace": "ns", "key": "k", "value": value }))["result"]["ok"], true);
    assert_eq!(call(&mut router, "vault.getItem", json!({ "namespace": "ns", "key": "k" }))["result"]["value"], value);
    assert_eq!(call(&mut router, "vault.listKeys", json!({ "namespace": "ns" }))["result"]["keys"], json!(["k"]));
    call(&mut router, "vault.deleteItem", json!({ "namespace": "ns", "key": "k" }));
    assert_eq!(call(&mut router, "vault.getItem", json!({ "namespace": "ns", "key": "k" }))["result"]["value"], Value::Null);
    assert_eq!(call(&mut router, "vault.getItem", json!({ "namespace": "ns" }))["error"]["code"], -32602);
    assert_eq!(call(&mut router, "vault.setItem", json!({ "namespace": "ns", "key": "k" }))["error"]["code"], -32602);
}

#[test]
fn login_keychain_reports_found_missing_and_validates_the_key() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    assert_eq!(call(&mut router, "loginKeychain.read", json!({ "key": "trial" }))["result"]["status"], "missing");
    call(&mut router, "loginKeychain.write", json!({ "key": "trial", "value": "abc" }));
    let found = call(&mut router, "loginKeychain.read", json!({ "key": "trial" }));
    assert_eq!((found["result"]["status"].as_str(), found["result"]["value"].as_str()), (Some("found"), Some("abc")));
    call(&mut router, "loginKeychain.delete", json!({ "key": "trial" }));
    assert_eq!(call(&mut router, "loginKeychain.read", json!({ "key": "trial" }))["result"]["status"], "missing");
    assert_eq!(call(&mut router, "loginKeychain.read", json!({ "key": "" }))["error"]["code"], -32602);
}

#[test]
fn shortcut_preferences_default_to_ordinary_function_keys_and_no_desktop_list() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    let response = call(&mut router, "system.shortcutPreferences", json!({}));
    assert_eq!(response["result"], json!({ "functionKeysAreStandard": true }));
    assert!(response["result"].get("desktopShortcuts").is_none());
}

#[test]
fn hotkeys_configure_reports_registered_conflicts_and_starts_the_listener_only_when_there_is_something_to_hear() {
    let platform = FakePlatform::default();
    let started = platform.listener_started.clone();
    let mut router = router_with(platform, null_sink());
    let none = call(&mut router, "hotkeys.configure", json!({ "bindings": [] }));
    assert_eq!(none["result"]["tapActive"], false);
    assert_eq!(*started.lock().unwrap(), 0);
    let response = call(
        &mut router,
        "hotkeys.configure",
        json!({ "bindings": [
            { "id": "a", "keyCode": 49, "modifiers": ["command"] },
            { "id": "b", "keyCode": 49, "modifiers": ["command"] },
        ] }),
    );
    assert_eq!(response["result"]["registered"], json!(["a"]));
    assert_eq!(response["result"]["conflicts"], json!([{ "bindingId": "b", "conflictsWith": "a" }]));
    assert_eq!(response["result"]["tapActive"], true);
    let capture = call(&mut router, "hotkeys.startCapture", json!({ "bindingId": "transcribe_audio" }));
    assert_eq!(capture["result"]["bindingId"], "transcribe_audio");
    assert_eq!(call(&mut router, "hotkeys.cancelCapture", json!({}))["result"]["ok"], true);
}

#[test]
fn a_hotkey_press_from_the_engine_reaches_the_host_as_a_notification() {
    let log: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_log = log.clone();
    let sink: EventSink = Arc::new(move |method, params| sink_log.lock().unwrap().push((method.to_string(), params)));
    let mut router = router_with(FakePlatform::default(), sink);
    call(&mut router, "hotkeys.configure", json!({ "bindings": [{ "id": "assistant_session", "keyCode": 2, "modifiers": [] }] }));
    router.hotkey_engine().handle_key_down(2, &Default::default(), 5, false);
    let log = log.lock().unwrap();
    assert_eq!(log[0].0, "event.hotkeys.triggered");
    assert_eq!(log[0].1["bindingId"], "assistant_session");
}

#[test]
fn permission_requests_notify_the_host_when_the_answer_changes_and_unknown_kinds_are_rejected() {
    let log: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_log = log.clone();
    let sink: EventSink = Arc::new(move |method, params| sink_log.lock().unwrap().push((method.to_string(), params)));
    let mut router = router_with(FakePlatform::default(), sink);
    assert_eq!(call(&mut router, "system.requestPermission", json!({ "permission": "microphone" }))["result"]["ok"], true);
    assert_eq!(log.lock().unwrap()[0], ("permissions.changed".to_string(), json!({ "permission": "microphone" })));
    assert_eq!(call(&mut router, "system.requestPermission", json!({ "permission": "teleport" }))["error"]["code"], -32602);
    assert_eq!(call(&mut router, "system.requestPermission", json!({}))["error"]["code"], -32602);
}

#[test]
fn app_catalog_search_and_resolve_match_the_picker_shapes() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    let available = call(&mut router, "apps.available", json!({}));
    assert_eq!(available["result"]["apps"][0], json!({ "bundleId": "C:\\Apps\\Zoom.exe", "name": "Zoom", "iconDataUrl": Value::Null }));
    assert_eq!(call(&mut router, "apps.search", json!({ "query": "sLa" }))["result"]["apps"][0]["name"], "Slack");
    assert_eq!(call(&mut router, "apps.search", json!({ "query": "" }))["result"]["apps"], json!([]));
    let resolved = call(&mut router, "apps.resolve", json!({ "bundleIds": ["c:\\apps\\zoom.exe", "D:\\Tools\\obscure.exe"] }));
    assert_eq!(resolved["result"]["apps"][0]["name"], "Zoom");
    assert_eq!(resolved["result"]["apps"][1]["name"], "Obscure");
}

fn good_capture() -> Result<WindowCapture, CaptureFailure> {
    Ok(WindowCapture {
        app_name: "Notepad".to_string(),
        app_id: Some("notepad.exe".to_string()),
        window_title: "Untitled \"1\"".to_string(),
        pid: 12,
        window_id: 99,
        image: RgbaImage::new(2, 2, vec![255; 16]).unwrap(),
    })
}

#[test]
fn a_capture_returns_a_decodable_png_a_hash_and_the_window_identity() {
    let mut router = router_with(FakePlatform { capture: Some(good_capture), ..Default::default() }, null_sink());
    let result = call(&mut router, "capture.captureFrontmostWindow", json!({ "includeMetadata": true }))["result"].clone();
    assert_eq!((result["supported"].clone(), result["authorized"].clone()), (json!(true), json!(true)));
    assert_eq!(result["appName"], "Notepad");
    assert_eq!(result["windowTitle"], "Untitled \"1\"");
    assert_eq!((result["width"].as_u64(), result["height"].as_u64()), (Some(2), Some(2)));
    assert_eq!(result["dhash"].as_str().unwrap().len(), 16);
    use base64::Engine as _;
    let png = base64::engine::general_purpose::STANDARD.decode(result["imageBase64"].as_str().unwrap()).unwrap();
    assert_eq!(&png[1..4], b"PNG");
}

#[test]
fn capture_failures_use_the_error_codes_the_host_already_understands() {
    let denied: fn() -> Result<WindowCapture, CaptureFailure> = || Err(CaptureFailure::PermissionDenied);
    let hidden: fn() -> Result<WindowCapture, CaptureFailure> = || Err(CaptureFailure::NoVisibleWindow { app_name: "Calc".to_string(), app_id: None });
    let broke: fn() -> Result<WindowCapture, CaptureFailure> = || Err(CaptureFailure::Failed("GDI said no".to_string()));
    let ask = |capture| {
        let mut router = router_with(FakePlatform { capture: Some(capture), ..Default::default() }, null_sink());
        call(&mut router, "capture.captureFrontmostWindow", json!({}))["result"].clone()
    };
    assert_eq!((ask(denied)["error"].clone(), ask(denied)["authorized"].clone()), (json!("screen_recording_permission_denied"), json!(false)));
    assert_eq!(ask(hidden)["error"], "no_visible_window");
    assert_eq!(ask(hidden)["appName"], "Calc");
    assert_eq!((ask(broke)["error"].clone(), ask(broke)["detail"].clone()), (json!("capture_failed"), json!("GDI said no")));
}

#[test]
fn streaming_without_a_microphone_is_a_failure_response_not_a_crash() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    let start = call(&mut router, "audio.startStream", json!({ "sampleRateHz": 16000 }));
    assert_eq!(start["error"]["code"], -32000);
    assert_eq!(call(&mut router, "audio.stopStream", json!({ "streamId": 5 }))["result"]["ok"], false);
    assert_eq!(call(&mut router, "audio.pauseStream", json!({}))["result"]["ok"], false);
}

#[test]
fn the_program_list_is_grouped_and_a_platform_without_it_says_so() {
    let programs = vec![
        AudioProcess { pid: 10, name: "Firefox".to_string(), is_app: true, audio_active: true, app_id: Some("firefox.desktop".to_string()), icon_data_url: None },
        AudioProcess { pid: 11, name: "mpv".to_string(), is_app: false, audio_active: false, app_id: None, icon_data_url: None },
    ];
    let mut router = router_with(FakePlatform { audio_programs: Some(programs), ..Default::default() }, null_sink());
    let groups = call(&mut router, "audio.listProcesses", json!({}))["result"]["groups"].clone();
    assert_eq!(groups[0]["id"], "active-audio");
    assert_eq!((groups[0]["processes"][0]["id"].clone(), groups[0]["processes"][0]["bundleId"].clone()), (json!(10), json!("firefox.desktop")));
    assert_eq!(groups[1]["id"], "process");

    let mut unsupported = router_with(FakePlatform::default(), null_sink());
    let response = call(&mut unsupported, "audio.listProcesses", json!({}));
    assert_eq!(response["error"]["code"], -32000);
    assert!(response["error"]["message"].as_str().unwrap().contains("not supported"));
}

#[test]
fn starting_system_audio_checks_its_parameters_before_touching_the_platform() {
    let mut router = router_with(FakePlatform::default(), null_sink());
    for params in [json!({}), json!({ "streamId": 1, "mode": "everything", "backupDirectory": "/tmp/x" }), json!({ "streamId": 1, "mode": "globalOutput", "backupDirectory": "" }), json!({ "mode": "globalOutput", "backupDirectory": "/tmp/x" })] {
        let response = call(&mut router, "audio.startSystemAudio", params);
        assert_eq!(response["error"]["code"], -32602, "{response}");
    }
    let no_program = call(&mut router, "audio.startSystemAudio", json!({ "streamId": 1, "mode": "selectedProcess", "backupDirectory": "/tmp/x" }));
    assert_eq!(no_program["error"]["code"], -32000);
    assert_eq!(no_program["error"]["message"], "A program must be chosen to capture its audio.");
    let no_stream = call(&mut router, "audio.startSystemAudio", json!({ "streamId": 9, "mode": "globalOutput", "backupDirectory": "/tmp/x" }));
    assert_eq!(no_stream["error"]["message"], "The audio stream is not running.");
    assert_eq!(call(&mut router, "audio.stopSystemAudio", json!({ "streamId": 9 }))["result"]["ok"], false);
}
