//! Selected text and text insertion on X11.
//!
//! "Selected text" is the PRIMARY selection, which X11 programs fill whenever the user highlights something, so reading it needs no keystroke and works without taking focus. It holds the most recent highlight, which may be from a window the user has since left.
//!
//! Insertion types the text through the XTEST extension, like a very fast typist, so it never touches the clipboard. A character that no key on the current layout produces is put on a spare keycode for the moment it is typed. The clipboard-only mode instead makes Basil the owner of the CLIPBOARD selection for as long as nothing else claims it.

use super::keys::SELF_TYPING;
use super::X11;
use crate::keysyms::keysym_for_char;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ConnectionExt, CreateWindowAux, EventMask, PropMode, SelectionNotifyEvent, WindowClass, KEY_PRESS_EVENT, KEY_RELEASE_EVENT, SELECTION_NOTIFY_EVENT,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::protocol::Event;
use x11rb::wrapper::ConnectionExt as _;
use x11rb::{COPY_DEPTH_FROM_PARENT, CURRENT_TIME, NONE};

const SELECTION_WAIT: Duration = Duration::from_millis(700);
const MODIFIER_WAIT: Duration = Duration::from_millis(1500);
/// The largest text offered on the clipboard; bigger text would need the incremental transfer protocol.
const MAX_CLIPBOARD_BYTES: usize = 200_000;
/// Longest selection read, in 32-bit units of the property.
const MAX_SELECTION_UNITS: u32 = 262_144;
const KEYSYM_SHIFT_L: u32 = 0xffe1;
/// Evdev codes of every modifier key, to see whether the user is still holding one.
const MODIFIER_EVDEV: [u32; 8] = [29, 97, 42, 54, 56, 100, 125, 126];

fn input_only_window(x: &X11) -> Result<u32, String> {
    let window = x.conn.generate_id().map_err(|e| e.to_string())?;
    let attributes = CreateWindowAux::new().event_mask(EventMask::PROPERTY_CHANGE);
    x.conn.create_window(COPY_DEPTH_FROM_PARENT, window, x.root, 0, 0, 1, 1, 0, WindowClass::INPUT_ONLY, 0, &attributes).map_err(|e| e.to_string())?.check().map_err(|e| format!("a helper window could not be made: {e}"))?;
    Ok(window)
}

fn convert_and_read(x: &X11, window: u32, selection: Atom, target: Atom) -> Result<Option<Vec<u8>>, String> {
    x.conn.delete_property(window, x.atoms.BASIL_SELECTION).map_err(|e| e.to_string())?;
    x.conn.convert_selection(window, selection, target, x.atoms.BASIL_SELECTION, CURRENT_TIME).map_err(|e| e.to_string())?;
    x.conn.flush().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + SELECTION_WAIT;
    let property = loop {
        match x.conn.poll_for_event().map_err(|e| e.to_string())? {
            Some(Event::SelectionNotify(notify)) if notify.requestor == window => break notify.property,
            Some(_) => {}
            None if Instant::now() >= deadline => return Err("the program holding the selection did not answer in time".to_string()),
            None => std::thread::sleep(Duration::from_millis(5)),
        }
    };
    if property == NONE {
        return Ok(None);
    }
    let reply = x.conn.get_property(true, window, property, AtomEnum::ANY, 0, MAX_SELECTION_UNITS).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
    if reply.type_ == x.atoms.INCR {
        return Err("the selection is too large to read in one piece".to_string());
    }
    Ok(Some(reply.value))
}

/// The text of a selection (PRIMARY or CLIPBOARD), or `None` when nothing owns it or the owner offers no text.
pub fn read_selection(selection: Atom) -> Result<Option<String>, String> {
    let x = X11::connect()?;
    let window = input_only_window(&x)?;
    let result = (|| {
        for target in [x.atoms.UTF8_STRING, AtomEnum::STRING.into()] {
            if let Some(bytes) = convert_and_read(&x, window, selection, target)? {
                let text = String::from_utf8_lossy(&bytes).to_string();
                return Ok(if text.is_empty() { None } else { Some(text) });
            }
        }
        Ok(None)
    })();
    let _ = x.conn.destroy_window(window);
    let _ = x.conn.flush();
    result
}

pub fn primary_selection() -> Result<Option<String>, String> {
    read_selection(AtomEnum::PRIMARY.into())
}

/// For each keysym, the keycode that produces it and whether Shift must be held, from the server's keyboard mapping. The first keycode that produces a keysym wins.
pub fn keysym_lookup(min_keycode: u8, keysyms_per_keycode: usize, keysyms: &[u32]) -> HashMap<u32, (u8, bool)> {
    let mut lookup = HashMap::new();
    if keysyms_per_keycode == 0 {
        return lookup;
    }
    for (row, symbols) in keysyms.chunks(keysyms_per_keycode).enumerate() {
        let keycode = min_keycode.saturating_add(row as u8);
        for (column, shifted) in [(0usize, false), (1usize, true)] {
            if let Some(symbol) = symbols.get(column).copied().filter(|s| *s != 0) {
                lookup.entry(symbol).or_insert((keycode, shifted));
            }
        }
    }
    lookup
}

/// The highest keycode whose every column is empty, usable for a character no key produces.
pub fn spare_keycode(min_keycode: u8, keysyms_per_keycode: usize, keysyms: &[u32]) -> Option<u8> {
    if keysyms_per_keycode == 0 {
        return None;
    }
    keysyms.chunks(keysyms_per_keycode).enumerate().rev().find(|(_, symbols)| symbols.iter().all(|s| *s == 0)).map(|(row, _)| min_keycode.saturating_add(row as u8))
}

struct TypingGuard;

impl TypingGuard {
    fn begin() -> Self {
        SELF_TYPING.store(true, Ordering::SeqCst);
        TypingGuard
    }
}

impl Drop for TypingGuard {
    fn drop(&mut self) {
        // The listener must not see the tail of our own keys as the user's.
        std::thread::sleep(Duration::from_millis(30));
        SELF_TYPING.store(false, Ordering::SeqCst);
    }
}

fn wait_until_modifiers_are_released(x: &X11) -> Result<(), String> {
    let deadline = Instant::now() + MODIFIER_WAIT;
    loop {
        let keys = x.conn.query_keymap().map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?.keys;
        let held = MODIFIER_EVDEV.iter().any(|evdev| {
            let keycode = (*evdev + 8) as usize;
            keys.get(keycode / 8).map(|byte| byte & (1 << (keycode % 8)) != 0).unwrap_or(false)
        });
        if !held {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("a modifier key is still held down, so typing would trigger shortcuts instead of inserting text".to_string());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn tap(x: &X11, keycode: u8) -> Result<(), String> {
    x.conn.xtest_fake_input(KEY_PRESS_EVENT, keycode, 0, NONE, 0, 0, 0).map_err(|e| e.to_string())?;
    x.conn.xtest_fake_input(KEY_RELEASE_EVENT, keycode, 0, NONE, 0, 0, 0).map_err(|e| e.to_string())?;
    Ok(())
}

/// Types `text` into the window that has the keyboard focus.
pub fn type_text(text: &str) -> Result<(), String> {
    let x = X11::connect()?;
    wait_until_modifiers_are_released(&x)?;
    let setup = x.conn.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let mapping = x.conn.get_keyboard_mapping(min, max - min + 1).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
    let per = usize::from(mapping.keysyms_per_keycode);
    let lookup = keysym_lookup(min, per, &mapping.keysyms);
    let spare = spare_keycode(min, per, &mapping.keysyms);
    let shift_key = lookup.get(&KEYSYM_SHIFT_L).map(|(keycode, _)| *keycode);
    let _guard = TypingGuard::begin();
    let mut used_spare = false;
    let mut result = Ok(());
    for c in text.chars() {
        let Some(keysym) = keysym_for_char(c).map(|k| k as u32) else { continue };
        let step = (|| -> Result<(), String> {
            if let Some((keycode, shifted)) = lookup.get(&keysym).copied() {
                let shift = if shifted { shift_key } else { None };
                if let Some(shift) = shift {
                    x.conn.xtest_fake_input(KEY_PRESS_EVENT, shift, 0, NONE, 0, 0, 0).map_err(|e| e.to_string())?;
                }
                tap(&x, keycode)?;
                if let Some(shift) = shift {
                    x.conn.xtest_fake_input(KEY_RELEASE_EVENT, shift, 0, NONE, 0, 0, 0).map_err(|e| e.to_string())?;
                }
                x.conn.flush().map_err(|e| e.to_string())
            } else {
                let spare = spare.ok_or("no free key is available to type a character this layout lacks")?;
                used_spare = true;
                x.conn.change_keyboard_mapping(1, spare, mapping.keysyms_per_keycode, &vec![keysym; per]).map_err(|e| e.to_string())?;
                x.conn.get_input_focus().map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
                std::thread::sleep(Duration::from_millis(10));
                tap(&x, spare)?;
                x.conn.flush().map_err(|e| e.to_string())?;
                std::thread::sleep(Duration::from_millis(10));
                Ok(())
            }
        })();
        if step.is_err() {
            result = step;
            break;
        }
    }
    if used_spare {
        if let Some(spare) = spare {
            let _ = x.conn.change_keyboard_mapping(1, spare, mapping.keysyms_per_keycode, &vec![0u32; per]);
        }
    }
    let _ = x.conn.get_input_focus().map(|c| c.reply());
    result
}

fn answer_request(x: &X11, request: &x11rb::protocol::xproto::SelectionRequestEvent, text: &[u8]) {
    let property = if request.property == NONE { request.target } else { request.property };
    let mut answered = property;
    if request.target == x.atoms.TARGETS {
        let offered = [x.atoms.TARGETS, x.atoms.UTF8_STRING, AtomEnum::STRING.into()];
        let _ = x.conn.change_property32(PropMode::REPLACE, request.requestor, property, AtomEnum::ATOM, &offered);
    } else if request.target == x.atoms.UTF8_STRING || request.target == Atom::from(AtomEnum::STRING) {
        let _ = x.conn.change_property8(PropMode::REPLACE, request.requestor, property, request.target, text);
    } else {
        answered = NONE;
    }
    let notify = SelectionNotifyEvent { response_type: SELECTION_NOTIFY_EVENT, sequence: 0, time: request.time, requestor: request.requestor, selection: request.selection, target: request.target, property: answered };
    let _ = x.conn.send_event(false, request.requestor, EventMask::NO_EVENT, notify);
    let _ = x.conn.flush();
}

/// Makes Basil the owner of the CLIPBOARD selection with `text`, served from a thread that ends when another program takes the clipboard over.
pub fn set_clipboard(text: &str) -> Result<(), String> {
    if text.len() > MAX_CLIPBOARD_BYTES {
        return Err("the text is too large to place on the clipboard".to_string());
    }
    let x = X11::connect()?;
    let window = input_only_window(&x)?;
    x.conn.set_selection_owner(window, x.atoms.CLIPBOARD, CURRENT_TIME).map_err(|e| e.to_string())?;
    x.conn.flush().map_err(|e| e.to_string())?;
    let owner = x.conn.get_selection_owner(x.atoms.CLIPBOARD).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?.owner;
    if owner != window {
        return Err("another program kept the clipboard".to_string());
    }
    let bytes = text.as_bytes().to_vec();
    std::thread::Builder::new()
        .name("basil-x11-clipboard".to_string())
        .spawn(move || {
            while let Ok(event) = x.conn.wait_for_event() {
                match event {
                    Event::SelectionRequest(request) => answer_request(&x, &request, &bytes),
                    Event::SelectionClear(_) => return,
                    _ => {}
                }
            }
        })
        .map_err(|e| format!("could not start the clipboard server: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_keysym_is_found_at_the_first_key_that_makes_it_and_shifted_symbols_say_so() {
        // Two keycodes, three columns each: keycode 10 makes a/A, keycode 11 makes b/B.
        let keysyms = [0x61, 0x41, 0, 0x62, 0x42, 0];
        let lookup = keysym_lookup(10, 3, &keysyms);
        assert_eq!(lookup.get(&0x61), Some(&(10, false)));
        assert_eq!(lookup.get(&0x41), Some(&(10, true)));
        assert_eq!(lookup.get(&0x62), Some(&(11, false)));
        assert_eq!(lookup.get(&0x63), None);
    }

    #[test]
    fn the_first_key_wins_when_two_keys_make_the_same_symbol() {
        let keysyms = [0x61, 0, 0x61, 0];
        assert_eq!(keysym_lookup(8, 2, &keysyms).get(&0x61), Some(&(8, false)));
        assert!(keysym_lookup(8, 0, &keysyms).is_empty());
    }

    #[test]
    fn the_spare_keycode_is_the_highest_key_with_no_symbols_and_none_when_all_are_used() {
        let keysyms = [0x61, 0x41, 0, 0, 0x62, 0x42, 0, 0];
        assert_eq!(spare_keycode(10, 2, &keysyms), Some(13));
        assert_eq!(spare_keycode(10, 2, &[0x61, 0x41, 0x62, 0x42]), None);
        assert_eq!(spare_keycode(10, 0, &keysyms), None);
    }
}
