//! The global keyboard listener on X11: XInput2 raw key events, which report every key press and release on the display without grabbing any of them.
//!
//! This is what makes chords, double-presses of a lone modifier, and the "record a shortcut" flow possible here and not on Wayland. Like the Windows low-level hook, it only listens: the keys still reach the focused application.

use super::X11;
use crate::process::unix_ms;
use basil_helper_core::hotkey_engine::HotkeyEngine;
use basil_helper_core::key_feed::KeyFeed;
use basil_helper_core::keymap::{evdev_to_mac_keycode, modifier_for_evdev};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use x11rb::connection::Connection;
use x11rb::protocol::xinput::{ConnectionExt as _, EventMask, XIEventMask};
use x11rb::protocol::xproto::ConnectionExt as _;
use x11rb::protocol::Event;

/// Set while Basil itself is typing, so the keys it injects are not mistaken for the user's.
pub static SELF_TYPING: AtomicBool = AtomicBool::new(false);

/// XInput2's id meaning "every master device".
const ALL_MASTER_DEVICES: u16 = 1;
/// The X keycode of an evdev code is eight higher.
const KEYCODE_OFFSET: u32 = 8;

/// Feeds one raw key event to `feed`. `is_still_down` answers whether the system still reports an evdev key as held, so a modifier whose release was missed (a locked screen swallows them) is forgotten.
pub fn process(feed: &mut KeyFeed, evdev: u32, down: bool, timestamp_ms: i64, is_still_down: impl Fn(u32) -> bool) {
    if let Some(modifier) = modifier_for_evdev(evdev) {
        feed.modifier_event(evdev, modifier, down, timestamp_ms);
        return;
    }
    if down {
        feed.drop_released_modifiers(is_still_down, timestamp_ms);
    }
    if let Some(code) = evdev_to_mac_keycode(evdev) {
        feed.key_event(code, down, timestamp_ms);
    }
}

fn key_is_down(keymap: &[u8], evdev: u32) -> bool {
    let keycode = (evdev + KEYCODE_OFFSET) as usize;
    keymap.get(keycode / 8).map(|byte| byte & (1 << (keycode % 8)) != 0).unwrap_or(false)
}

/// Starts the listener thread. Returns an error naming the reason when XInput2 is missing or the display cannot be reached.
pub fn start(engine: Arc<HotkeyEngine>) -> Result<(), String> {
    let x = X11::connect()?;
    let version = x.conn.xinput_xi_query_version(2, 0).map_err(|e| e.to_string())?.reply().map_err(|e| format!("the X server has no XInput2, so keys cannot be watched: {e}"))?;
    if version.major_version < 2 {
        return Err("the X server's input extension is older than XInput2".to_string());
    }
    let mask = EventMask { deviceid: ALL_MASTER_DEVICES, mask: vec![XIEventMask::RAW_KEY_PRESS | XIEventMask::RAW_KEY_RELEASE] };
    x.conn.xinput_xi_select_events(x.root, &[mask]).map_err(|e| e.to_string())?.check().map_err(|e| format!("the X server refused to report keys: {e}"))?;
    x.conn.flush().map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .name("basil-x11-keys".to_string())
        .spawn(move || {
            let mut feed = KeyFeed::new(engine);
            loop {
                let event = match x.conn.wait_for_event() {
                    Ok(event) => event,
                    Err(e) => {
                        eprintln!("[basil-linux-helper] the X connection closed, so hotkeys stopped: {e}");
                        return;
                    }
                };
                let (down, detail) = match event {
                    Event::XinputRawKeyPress(e) => (true, e.detail),
                    Event::XinputRawKeyRelease(e) => (false, e.detail),
                    _ => continue,
                };
                if SELF_TYPING.load(Ordering::SeqCst) {
                    continue;
                }
                let keymap = x.conn.query_keymap().ok().and_then(|c| c.reply().ok()).map(|r| r.keys).unwrap_or_default();
                process(&mut feed, detail.saturating_sub(KEYCODE_OFFSET), down, unix_ms(), |evdev| key_is_down(&keymap, evdev));
            }
        })
        .map_err(|e| format!("could not start the key listener: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use basil_helper_core::events::EventSink;
    use serde_json::{json, Value};
    use std::sync::Mutex;

    const L_CTRL: u32 = 29;
    const L_SHIFT: u32 = 42;
    const L_ALT: u32 = 56;
    const KEY_A: u32 = 30;

    fn feed() -> (KeyFeed, Arc<Mutex<Vec<Value>>>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink_log = log.clone();
        let sink: EventSink = Arc::new(move |_, params| sink_log.lock().unwrap().push(params));
        let engine = Arc::new(HotkeyEngine::new(sink));
        engine.configure(&[json!({ "id": "chord", "keyCode": 0, "modifiers": ["command", "shift"] }), json!({ "id": "alt", "keyCode": -1, "modifiers": [], "doublePressModifier": "option" })]);
        (KeyFeed::new(engine), log)
    }

    #[test]
    fn ctrl_shift_a_fires_the_chord_once_and_reports_its_release() {
        let (mut feed, log) = feed();
        let all_down = |_| true;
        process(&mut feed, L_CTRL, true, 0, all_down);
        process(&mut feed, L_SHIFT, true, 5, all_down);
        process(&mut feed, KEY_A, true, 10, all_down);
        process(&mut feed, KEY_A, true, 40, all_down);
        process(&mut feed, KEY_A, false, 300, all_down);
        let phases: Vec<String> = log.lock().unwrap().iter().filter(|p| p["bindingId"] == "chord").map(|p| p["phase"].as_str().unwrap().to_string()).collect();
        assert_eq!(phases, vec!["press", "release"]);
    }

    #[test]
    fn a_lone_alt_double_press_fires_here_because_x11_shows_modifier_keys() {
        let (mut feed, log) = feed();
        let all_down = |_| true;
        process(&mut feed, L_ALT, true, 1_000, all_down);
        process(&mut feed, L_ALT, false, 1_050, all_down);
        process(&mut feed, L_ALT, true, 1_200, all_down);
        process(&mut feed, L_ALT, false, 1_900, all_down);
        let phases: Vec<String> = log.lock().unwrap().iter().filter(|p| p["bindingId"] == "alt").map(|p| p["phase"].as_str().unwrap().to_string()).collect();
        assert_eq!(phases, vec!["press", "release"]);
    }

    #[test]
    fn a_shift_the_server_says_is_up_is_forgotten_before_the_next_key() {
        let (mut feed, log) = feed();
        process(&mut feed, L_CTRL, true, 0, |_| true);
        process(&mut feed, L_SHIFT, true, 1, |_| true);
        process(&mut feed, KEY_A, true, 2, |evdev| evdev == L_CTRL);
        assert!(log.lock().unwrap().iter().all(|p| p["bindingId"] != "chord"));
    }

    #[test]
    fn the_keymap_bitmap_is_read_at_the_x_keycode_that_is_eight_above_evdev() {
        let mut keymap = vec![0u8; 32];
        let keycode = (KEY_A + KEYCODE_OFFSET) as usize;
        keymap[keycode / 8] |= 1 << (keycode % 8);
        assert!(key_is_down(&keymap, KEY_A));
        assert!(!key_is_down(&keymap, KEY_A + 1));
        assert!(!key_is_down(&[], KEY_A));
    }
}
