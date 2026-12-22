//! Turns a platform's raw key events into the calls the hotkey engine wants.
//!
//! A keyboard hook reports each physical key separately, with auto-repeat as extra key-downs and left and right modifiers as different keys. The engine wants the set of modifier names held, and key-downs without repeats. `KeyFeed` keeps that state, including dropping a modifier whose key-up was never seen (a locked screen swallows them).

use crate::hotkey_engine::HotkeyEngine;
use basil_hotkey_fsm::ModifierKey;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

pub struct KeyFeed {
    engine: Arc<HotkeyEngine>,
    /// Physical modifier keys held, by the platform's own id, and the modifier each stands for.
    held_modifier_keys: BTreeMap<u32, ModifierKey>,
    down_keys: HashSet<i32>,
}

impl KeyFeed {
    pub fn new(engine: Arc<HotkeyEngine>) -> Self {
        Self { engine, held_modifier_keys: BTreeMap::new(), down_keys: HashSet::new() }
    }

    fn modifiers(&self) -> BTreeSet<ModifierKey> {
        self.held_modifier_keys.values().copied().collect()
    }

    /// A modifier key went down or up. `native_id` tells left and right apart, so releasing one Shift while holding the other keeps Shift held.
    pub fn modifier_event(&mut self, native_id: u32, modifier: ModifierKey, down: bool, timestamp_ms: i64) {
        let before = self.modifiers();
        if down {
            self.held_modifier_keys.insert(native_id, modifier);
        } else {
            self.held_modifier_keys.remove(&native_id);
        }
        let after = self.modifiers();
        if after != before {
            self.engine.handle_modifiers_changed(&after, timestamp_ms);
        }
    }

    /// A non-modifier key, as its macOS virtual key code, went down or up.
    pub fn key_event(&mut self, mac_key_code: i32, down: bool, timestamp_ms: i64) {
        if down {
            let is_repeat = !self.down_keys.insert(mac_key_code);
            let modifiers = self.modifiers();
            self.engine.handle_key_down(mac_key_code, &modifiers, timestamp_ms, is_repeat);
        } else {
            self.down_keys.remove(&mac_key_code);
            self.engine.handle_key_up(mac_key_code, timestamp_ms);
        }
    }

    /// Forgets modifier keys the system no longer reports as pressed. Call it with the platform's live key-state query before acting on a key-down.
    pub fn drop_released_modifiers(&mut self, is_still_down: impl Fn(u32) -> bool, timestamp_ms: i64) {
        let stale: Vec<u32> = self.held_modifier_keys.keys().copied().filter(|id| !is_still_down(*id)).collect();
        for id in stale {
            if let Some(modifier) = self.held_modifier_keys.get(&id).copied() {
                self.modifier_event(id, modifier, false, timestamp_ms);
            }
        }
    }

    pub fn held_modifier_count(&self) -> usize {
        self.held_modifier_keys.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EventSink;
    use serde_json::{json, Value};
    use std::sync::Mutex;

    const LEFT_SHIFT: u32 = 1;
    const RIGHT_SHIFT: u32 = 2;
    const LEFT_CONTROL: u32 = 3;

    fn feed() -> (KeyFeed, Arc<Mutex<Vec<Value>>>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink_log = log.clone();
        let sink: EventSink = Arc::new(move |_, params| sink_log.lock().unwrap().push(params));
        let engine = Arc::new(HotkeyEngine::new(sink));
        engine.configure(&[
            json!({ "id": "chord", "keyCode": 49, "modifiers": ["command", "shift"] }),
            json!({ "id": "tap", "keyCode": -1, "modifiers": [], "doublePressModifier": "command" }),
        ]);
        (KeyFeed::new(engine), log)
    }

    #[test]
    fn a_chord_fires_once_despite_auto_repeat_and_reports_its_release() {
        let (mut feed, log) = feed();
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, true, 0);
        feed.modifier_event(LEFT_SHIFT, ModifierKey::Shift, true, 5);
        feed.key_event(49, true, 10);
        feed.key_event(49, true, 40);
        feed.key_event(49, true, 70);
        feed.key_event(49, false, 310);
        let log = log.lock().unwrap();
        let phases: Vec<&str> = log.iter().filter(|p| p["bindingId"] == "chord").map(|p| p["phase"].as_str().unwrap()).collect();
        assert_eq!(phases, vec!["press", "release"]);
    }

    #[test]
    fn releasing_one_shift_while_holding_the_other_keeps_shift_held() {
        let (mut feed, log) = feed();
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, true, 0);
        feed.modifier_event(LEFT_SHIFT, ModifierKey::Shift, true, 1);
        feed.modifier_event(RIGHT_SHIFT, ModifierKey::Shift, true, 2);
        feed.modifier_event(LEFT_SHIFT, ModifierKey::Shift, false, 3);
        feed.key_event(49, true, 4);
        assert!(log.lock().unwrap().iter().any(|p| p["bindingId"] == "chord" && p["phase"] == "press"));
    }

    #[test]
    fn a_modifier_whose_release_was_never_seen_is_dropped_when_the_system_says_it_is_up() {
        let (mut feed, log) = feed();
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, true, 0);
        feed.modifier_event(LEFT_SHIFT, ModifierKey::Shift, true, 1);
        assert_eq!(feed.held_modifier_count(), 2);
        feed.drop_released_modifiers(|id| id == LEFT_CONTROL, 2);
        assert_eq!(feed.held_modifier_count(), 1);
        feed.key_event(49, true, 3);
        assert!(log.lock().unwrap().iter().all(|p| p["bindingId"] != "chord"), "shift was dropped, so the chord must not match");
    }

    #[test]
    fn a_double_tap_of_a_modifier_reaches_its_binding() {
        let (mut feed, log) = feed();
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, true, 1_000);
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, false, 1_050);
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, true, 1_200);
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, true, 1_230);
        feed.modifier_event(LEFT_CONTROL, ModifierKey::Command, false, 1_900);
        let log = log.lock().unwrap();
        let taps: Vec<(&str, i64)> = log.iter().filter(|p| p["bindingId"] == "tap").map(|p| (p["phase"].as_str().unwrap(), p.get("holdDurationMs").and_then(Value::as_i64).unwrap_or(-1))).collect();
        assert_eq!(taps, vec![("press", -1), ("release", 700)]);
    }
}
