//! Platform-neutral hotkey matching: a port of the macOS helper's `MacHotkeyMonitor` logic.
//!
//! A platform's keyboard hook feeds this engine key-down, key-up, and modifier-change events, already translated to macOS virtual key codes and the four modifier names. The engine decides which saved bindings fired and emits `event.hotkeys.triggered` and `event.hotkeys.captured` notifications through the sink.

use crate::events::EventSink;
use basil_hotkey_fsm::{DoublePressEvent, DoublePressFsm, ModifierKey};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

const DEFAULT_THRESHOLD_MS: i64 = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BindingSpec {
    pub id: String,
    pub key_code: Option<i32>,
    pub modifiers: BTreeSet<ModifierKey>,
    pub double_press_modifier: Option<ModifierKey>,
    pub threshold_ms: i64,
}

impl BindingSpec {
    /// Parses one entry of `hotkeys.configure`'s `bindings`; an entry without an id is dropped.
    pub fn parse(raw: &Value) -> Option<Self> {
        let id = raw.get("id")?.as_str().filter(|id| !id.is_empty())?.to_string();
        let key_code = raw.get("keyCode").and_then(Value::as_i64).map(|code| code as i32);
        let modifiers = raw
            .get("modifiers")
            .and_then(Value::as_array)
            .map(|names| names.iter().filter_map(|name| name.as_str().and_then(ModifierKey::from_str)).collect())
            .unwrap_or_default();
        let double_press_modifier = raw.get("doublePressModifier").and_then(Value::as_str).and_then(ModifierKey::from_str);
        let threshold_ms = raw
            .get("thresholdMs")
            .and_then(Value::as_i64)
            .or_else(|| raw.get("doublePressWindowMs").and_then(Value::as_i64))
            .unwrap_or(DEFAULT_THRESHOLD_MS);
        Some(Self { id, key_code, modifiers, double_press_modifier, threshold_ms })
    }

    fn signature(&self) -> String {
        if let Some(modifier) = self.double_press_modifier {
            return format!("dp:{}", modifier.as_str());
        }
        let modifiers: Vec<&str> = self.modifiers.iter().map(|m| m.as_str()).collect::<BTreeSet<_>>().into_iter().collect();
        format!("key:{}:{}", self.key_code.unwrap_or(-1), modifiers.join("+"))
    }
}

/// What `hotkeys.configure` reports back.
#[derive(Debug, Clone, PartialEq)]
pub struct ConfigureOutcome {
    pub registered: Vec<String>,
    pub conflicts: Vec<(String, String)>,
}

struct Inner {
    bindings: Vec<BindingSpec>,
    double_press: DoublePressFsm,
    previous_modifiers: BTreeSet<ModifierKey>,
    capturing: Option<String>,
    /// Key-combination bindings whose key is down, by key code, so the key-up reports a release and hold time.
    held: HashMap<i32, (Vec<String>, i64)>,
    /// Bindings a compositor reported active by id (the Wayland shortcuts portal does not report keys), with when they went down.
    activated: HashMap<String, i64>,
}

pub struct HotkeyEngine {
    inner: Mutex<Inner>,
    sink: EventSink,
}

fn names(modifiers: &BTreeSet<ModifierKey>) -> Vec<&'static str> {
    let mut names: Vec<&'static str> = modifiers.iter().map(|m| m.as_str()).collect();
    names.sort_unstable();
    names
}

impl HotkeyEngine {
    pub fn new(sink: EventSink) -> Self {
        Self {
            inner: Mutex::new(Inner {
                bindings: Vec::new(),
                double_press: DoublePressFsm::new(DEFAULT_THRESHOLD_MS),
                previous_modifiers: BTreeSet::new(),
                capturing: None,
                held: HashMap::new(),
                activated: HashMap::new(),
            }),
            sink,
        }
    }

    /// Replaces the bindings. Double-press state is kept across reconfiguration: the host re-registers bindings when a recording starts (to add Escape), and resetting here would drop the hold that push-to-talk needs to see released.
    pub fn configure(&self, raw_bindings: &[Value]) -> ConfigureOutcome {
        let parsed: Vec<BindingSpec> = raw_bindings.iter().filter_map(BindingSpec::parse).collect();
        let mut seen: HashMap<String, String> = HashMap::new();
        let mut registered = Vec::new();
        let mut conflicts = Vec::new();
        let mut inner = self.inner.lock().unwrap();
        for spec in &parsed {
            if let Some(modifier) = spec.double_press_modifier {
                inner.double_press.set_threshold(modifier, spec.threshold_ms);
            }
            let signature = spec.signature();
            match seen.get(&signature) {
                Some(existing) => conflicts.push((spec.id.clone(), existing.clone())),
                None => {
                    seen.insert(signature, spec.id.clone());
                    registered.push(spec.id.clone());
                }
            }
        }
        inner.bindings = parsed;
        // A binding that was held down but is no longer registered must not report a release later.
        let keep: Vec<String> = inner.bindings.iter().map(|b| b.id.clone()).collect();
        inner.held.retain(|_, (ids, _)| {
            ids.retain(|id| keep.contains(id));
            !ids.is_empty()
        });
        inner.activated.retain(|id, _| keep.contains(id));
        ConfigureOutcome { registered, conflicts }
    }

    /// A snapshot of the saved bindings, for platforms that register them with the system instead of watching every key.
    pub fn bindings(&self) -> Vec<BindingSpec> {
        self.inner.lock().unwrap().bindings.clone()
    }

    /// The system reports that the key-combination binding `binding_id` went down.
    pub fn activate_binding(&self, binding_id: &str, timestamp_ms: i64) {
        let event = {
            let mut inner = self.inner.lock().unwrap();
            let Some(spec) = inner.bindings.iter().find(|spec| spec.id == binding_id && spec.double_press_modifier.is_none()).cloned() else { return };
            if inner.activated.contains_key(binding_id) {
                return;
            }
            inner.activated.insert(binding_id.to_string(), timestamp_ms);
            json!({ "bindingId": spec.id, "phase": "press", "keyCode": spec.key_code, "modifiers": names(&spec.modifiers), "timestampMs": timestamp_ms })
        };
        (self.sink)("event.hotkeys.triggered", event);
    }

    /// The system reports that `binding_id` was released.
    pub fn deactivate_binding(&self, binding_id: &str, timestamp_ms: i64) {
        let event = {
            let mut inner = self.inner.lock().unwrap();
            let Some(down_at) = inner.activated.remove(binding_id) else { return };
            let key_code = inner.bindings.iter().find(|spec| spec.id == binding_id).and_then(|spec| spec.key_code);
            json!({ "bindingId": binding_id, "phase": "release", "keyCode": key_code, "holdDurationMs": (timestamp_ms - down_at).max(0), "timestampMs": timestamp_ms })
        };
        (self.sink)("event.hotkeys.triggered", event);
    }

    /// Reports that the system is asking the person to approve the shortcuts in `binding_ids`, which a platform whose registration shows a dialog (the Wayland shortcuts portal) learns before the answer arrives. The host can then point the person at a prompt that may be hidden behind its own windows.
    pub fn report_consent_pending(&self, binding_ids: &[String]) {
        (self.sink)("event.hotkeys.consentPending", json!({ "bindingIds": binding_ids }));
    }

    /// Reports that the approval `report_consent_pending` announced has been answered, whether or not it was granted.
    pub fn report_consent_resolved(&self, granted: bool) {
        (self.sink)("event.hotkeys.consentResolved", json!({ "granted": granted }));
    }

    pub fn has_bindings(&self) -> bool {
        !self.inner.lock().unwrap().bindings.is_empty()
    }

    pub fn start_capture(&self, binding_id: &str) {
        self.inner.lock().unwrap().capturing = Some(binding_id.to_string());
    }

    pub fn cancel_capture(&self) {
        self.inner.lock().unwrap().capturing = None;
    }

    pub fn is_capturing(&self) -> bool {
        self.inner.lock().unwrap().capturing.is_some()
    }

    pub fn handle_key_down(&self, key_code: i32, modifiers: &BTreeSet<ModifierKey>, timestamp_ms: i64, is_repeat: bool) {
        if is_repeat {
            return;
        }
        let mut emit: Vec<(&'static str, Value)> = Vec::new();
        {
            let mut inner = self.inner.lock().unwrap();
            if let Some(binding_id) = inner.capturing.take() {
                emit.push((
                    "event.hotkeys.captured",
                    json!({ "bindingId": binding_id, "keyCode": key_code, "modifiers": names(modifiers), "isDoublePress": false, "timestampMs": timestamp_ms }),
                ));
            } else {
                let matching: Vec<String> = inner
                    .bindings
                    .iter()
                    .filter(|spec| spec.double_press_modifier.is_none() && spec.key_code == Some(key_code) && &spec.modifiers == modifiers)
                    .map(|spec| spec.id.clone())
                    .collect();
                if matching.is_empty() {
                    inner.held.remove(&key_code);
                } else {
                    inner.held.insert(key_code, (matching.clone(), timestamp_ms));
                }
                for id in matching {
                    emit.push((
                        "event.hotkeys.triggered",
                        json!({ "bindingId": id, "phase": "press", "keyCode": key_code, "modifiers": names(modifiers), "timestampMs": timestamp_ms }),
                    ));
                }
            }
        }
        self.emit_all(emit);
    }

    /// A held key-combination binding reports its release with the hold time, which push-to-talk uses.
    pub fn handle_key_up(&self, key_code: i32, timestamp_ms: i64) {
        let held = self.inner.lock().unwrap().held.remove(&key_code);
        let Some((ids, down_at)) = held else { return };
        let emit = ids
            .into_iter()
            .map(|id| {
                (
                    "event.hotkeys.triggered",
                    json!({ "bindingId": id, "phase": "release", "keyCode": key_code, "holdDurationMs": (timestamp_ms - down_at).max(0), "timestampMs": timestamp_ms }),
                )
            })
            .collect();
        self.emit_all(emit);
    }

    /// The set of modifier keys held changed.
    pub fn handle_modifiers_changed(&self, current: &BTreeSet<ModifierKey>, timestamp_ms: i64) {
        let mut emit: Vec<(&'static str, Value)> = Vec::new();
        {
            let mut inner = self.inner.lock().unwrap();
            let added: Vec<ModifierKey> = current.difference(&inner.previous_modifiers).copied().collect();
            let removed: Vec<ModifierKey> = inner.previous_modifiers.difference(current).copied().collect();
            inner.previous_modifiers = current.clone();
            for modifier in added {
                if let Some(DoublePressEvent::DoublePress { modifier, timestamp_ms: at }) = inner.double_press.handle_key_down(modifier, timestamp_ms) {
                    if let Some(binding_id) = inner.capturing.take() {
                        emit.push((
                            "event.hotkeys.captured",
                            json!({ "bindingId": binding_id, "doublePressModifier": modifier.as_str(), "modifiers": [modifier.as_str()], "isDoublePress": true, "timestampMs": at }),
                        ));
                    } else {
                        for spec in inner.bindings.iter().filter(|spec| spec.double_press_modifier == Some(modifier)) {
                            emit.push((
                                "event.hotkeys.triggered",
                                json!({ "bindingId": spec.id, "phase": "press", "modifier": modifier.as_str(), "timestampMs": at }),
                            ));
                        }
                    }
                }
            }
            for modifier in removed {
                if let Some(DoublePressEvent::Release { modifier, hold_duration_ms }) = inner.double_press.handle_key_up(modifier, timestamp_ms) {
                    for spec in inner.bindings.iter().filter(|spec| spec.double_press_modifier == Some(modifier)) {
                        emit.push((
                            "event.hotkeys.triggered",
                            json!({ "bindingId": spec.id, "phase": "release", "modifier": modifier.as_str(), "holdDurationMs": hold_duration_ms, "timestampMs": timestamp_ms }),
                        ));
                    }
                }
            }
        }
        self.emit_all(emit);
    }

    fn emit_all(&self, events: Vec<(&'static str, Value)>) {
        for (method, params) in events {
            (self.sink)(method, params);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    type Log = Arc<Mutex<Vec<(String, Value)>>>;

    fn engine() -> (HotkeyEngine, Log) {
        let log: Log = Arc::new(Mutex::new(Vec::new()));
        let sink_log = log.clone();
        let sink: EventSink = Arc::new(move |method, params| sink_log.lock().unwrap().push((method.to_string(), params)));
        (HotkeyEngine::new(sink), log)
    }

    fn mods(list: &[ModifierKey]) -> BTreeSet<ModifierKey> {
        list.iter().copied().collect()
    }

    fn double_press(id: &str, modifier: &str) -> Value {
        json!({ "id": id, "keyCode": -1, "modifiers": [], "doublePressModifier": modifier, "doublePressWindowMs": 350 })
    }

    #[test]
    fn a_consent_prompt_is_announced_and_then_resolved() {
        let (engine, log) = engine();
        engine.report_consent_pending(&["agent_task".to_string(), "cancel_recording".to_string()]);
        engine.report_consent_resolved(false);
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].0, "event.hotkeys.consentPending");
        assert_eq!(log[0].1["bindingIds"], json!(["agent_task", "cancel_recording"]));
        assert_eq!(log[1].0, "event.hotkeys.consentResolved");
        assert_eq!(log[1].1["granted"], false);
    }

    #[test]
    fn a_key_chord_reports_press_then_release_with_the_hold_time() {
        let (engine, log) = engine();
        let outcome = engine.configure(&[json!({ "id": "home_board_toggle", "keyCode": 49, "modifiers": ["command", "shift"] })]);
        assert_eq!(outcome.registered, vec!["home_board_toggle"]);
        engine.handle_key_down(49, &mods(&[ModifierKey::Command, ModifierKey::Shift]), 1_000, false);
        engine.handle_key_down(49, &mods(&[ModifierKey::Command, ModifierKey::Shift]), 1_030, true);
        engine.handle_key_up(49, 1_400);
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 2, "auto-repeat must not repeat the press");
        assert_eq!(log[0].1["phase"], "press");
        assert_eq!(log[0].1["modifiers"], json!(["command", "shift"]));
        assert_eq!(log[1].1["phase"], "release");
        assert_eq!(log[1].1["holdDurationMs"], 400);
    }

    #[test]
    fn a_binding_reported_active_by_id_presses_and_releases_with_the_hold_time() {
        let (engine, log) = engine();
        engine.configure(&[json!({ "id": "ptt", "keyCode": 49, "modifiers": ["command", "shift"] }), double_press("dbl", "option")]);
        engine.activate_binding("ptt", 1_000);
        engine.activate_binding("ptt", 1_010);
        engine.activate_binding("dbl", 1_020);
        engine.activate_binding("unknown", 1_030);
        engine.deactivate_binding("ptt", 1_500);
        engine.deactivate_binding("ptt", 1_600);
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 2, "a repeated activation, a double-press id, an unknown id and a second release must all be ignored");
        assert_eq!(log[0].1["phase"], "press");
        assert_eq!(log[0].1["keyCode"], 49);
        assert_eq!(log[0].1["modifiers"], json!(["command", "shift"]));
        assert_eq!(log[1].1["phase"], "release");
        assert_eq!(log[1].1["holdDurationMs"], 500);
    }

    #[test]
    fn a_chord_with_extra_or_missing_modifiers_does_not_fire() {
        let (engine, log) = engine();
        engine.configure(&[json!({ "id": "a", "keyCode": 0, "modifiers": ["command"] })]);
        engine.handle_key_down(0, &mods(&[]), 1, false);
        engine.handle_key_down(0, &mods(&[ModifierKey::Command, ModifierKey::Shift]), 2, false);
        engine.handle_key_up(0, 3);
        assert!(log.lock().unwrap().is_empty());
    }

    #[test]
    fn a_double_press_fires_on_the_second_press_and_releases_with_the_hold_time() {
        let (engine, log) = engine();
        engine.configure(&[double_press("transcribe_audio", "command")]);
        let held = mods(&[ModifierKey::Command]);
        let none = mods(&[]);
        engine.handle_modifiers_changed(&held, 1_000);
        engine.handle_modifiers_changed(&none, 1_060);
        engine.handle_modifiers_changed(&held, 1_220);
        engine.handle_modifiers_changed(&none, 1_900);
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!((log[0].1["bindingId"].as_str(), log[0].1["phase"].as_str()), (Some("transcribe_audio"), Some("press")));
        assert_eq!(log[1].1["phase"], "release");
        assert_eq!(log[1].1["holdDurationMs"], 680);
    }

    #[test]
    fn a_slow_second_press_is_not_a_double_press() {
        let (engine, log) = engine();
        engine.configure(&[double_press("a", "option")]);
        let held = mods(&[ModifierKey::Option]);
        let none = mods(&[]);
        engine.handle_modifiers_changed(&held, 0);
        engine.handle_modifiers_changed(&none, 50);
        engine.handle_modifiers_changed(&held, 5_000);
        engine.handle_modifiers_changed(&none, 5_050);
        assert!(log.lock().unwrap().is_empty());
    }

    #[test]
    fn two_bindings_with_the_same_trigger_report_a_conflict() {
        let (engine, _) = engine();
        let outcome = engine.configure(&[
            json!({ "id": "one", "keyCode": 49, "modifiers": ["control"] }),
            json!({ "id": "two", "keyCode": 49, "modifiers": ["control"] }),
            double_press("three", "command"),
            double_press("four", "command"),
            json!({ "keyCode": 1 }),
        ]);
        assert_eq!(outcome.registered, vec!["one", "three"]);
        assert_eq!(outcome.conflicts, vec![("two".to_string(), "one".to_string()), ("four".to_string(), "three".to_string())]);
    }

    #[test]
    fn capture_reports_the_next_key_chord_once_and_the_next_double_press() {
        let (engine, log) = engine();
        engine.start_capture("agent_task");
        engine.handle_key_down(35, &mods(&[ModifierKey::Option]), 10, false);
        engine.handle_key_down(35, &mods(&[ModifierKey::Option]), 20, false);
        engine.start_capture("agent_task");
        let held = mods(&[ModifierKey::Shift]);
        let none = mods(&[]);
        engine.handle_modifiers_changed(&held, 100);
        engine.handle_modifiers_changed(&none, 150);
        engine.handle_modifiers_changed(&held, 250);
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].0, "event.hotkeys.captured");
        assert_eq!(log[0].1["keyCode"], 35);
        assert_eq!(log[0].1["isDoublePress"], false);
        assert_eq!(log[1].1["doublePressModifier"], "shift");
        assert_eq!(log[1].1["isDoublePress"], true);
        assert!(!engine.is_capturing());
    }

    #[test]
    fn reconfiguring_during_a_hold_keeps_the_release_and_dropping_the_binding_drops_it() {
        let (engine, log) = engine();
        engine.configure(&[double_press("a", "command")]);
        let held = mods(&[ModifierKey::Command]);
        let none = mods(&[]);
        engine.handle_modifiers_changed(&held, 0);
        engine.handle_modifiers_changed(&none, 40);
        engine.handle_modifiers_changed(&held, 120);
        engine.configure(&[double_press("a", "command"), json!({ "id": "cancel_recording", "keyCode": 53, "modifiers": [] })]);
        engine.handle_modifiers_changed(&none, 700);
        assert_eq!(log.lock().unwrap().last().unwrap().1["phase"], "release");

        engine.configure(&[json!({ "id": "x", "keyCode": 53, "modifiers": [] })]);
        engine.handle_key_down(53, &mods(&[]), 800, false);
        engine.configure(&[]);
        engine.handle_key_up(53, 900);
        let releases = log.lock().unwrap().iter().filter(|(_, params)| params["bindingId"] == "x" && params["phase"] == "release").count();
        assert_eq!(releases, 0);
    }
}
