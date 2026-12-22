//! The global keyboard listener: a low-level keyboard hook that only listens.
//!
//! The hook callback must return within a few hundred milliseconds or Windows silently removes the hook, so it does nothing but queue the raw event. A worker thread does the matching and writes the notifications.
//!
//! A process cannot see keys typed into a window of a higher integrity level (an elevated command prompt, for example); Windows blocks that on purpose, and hotkeys do not fire while such a window is focused.

use crate::util::unix_ms;
use basil_helper_core::hotkey_engine::HotkeyEngine;
use basil_helper_core::key_feed::KeyFeed;
use basil_helper_core::keymap::{modifier_for_windows_virtual_key, windows_scancode_to_mac_keycode};
use std::sync::mpsc::{channel, sync_channel, Sender};
use std::sync::{Arc, OnceLock};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, SetWindowsHookExW, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, LLKHF_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

struct RawKey {
    virtual_key: u32,
    scan_code: u32,
    extended: bool,
    down: bool,
    timestamp_ms: i64,
}

static QUEUE: OnceLock<Sender<RawKey>> = OnceLock::new();

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        // Keys Basil sends itself (the paste it performs) are not the user's.
        if info.flags.0 & LLKHF_INJECTED.0 == 0 {
            let message = wparam.0 as u32;
            let down = message == WM_KEYDOWN || message == WM_SYSKEYDOWN;
            let up = message == WM_KEYUP || message == WM_SYSKEYUP;
            if down || up {
                if let Some(queue) = QUEUE.get() {
                    let _ = queue.send(RawKey {
                        virtual_key: info.vkCode,
                        scan_code: info.scanCode,
                        extended: info.flags.0 & LLKHF_EXTENDED.0 != 0,
                        down,
                        timestamp_ms: unix_ms(),
                    });
                }
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

fn is_physically_down(virtual_key: u32) -> bool {
    (unsafe { GetAsyncKeyState(virtual_key as i32) } as u16) & 0x8000 != 0
}

fn process(feed: &mut KeyFeed, key: &RawKey) {
    if let Some(modifier) = modifier_for_windows_virtual_key(key.virtual_key) {
        feed.modifier_event(key.virtual_key, modifier, key.down, key.timestamp_ms);
        return;
    }
    if key.down {
        // A locked screen or a switch of desktop swallows key-ups; trust the live key state over our own bookkeeping.
        feed.drop_released_modifiers(is_physically_down, key.timestamp_ms);
    }
    if let Some(code) = windows_scancode_to_mac_keycode(key.scan_code, key.extended) {
        feed.key_event(code, key.down, key.timestamp_ms);
    }
}

/// Installs the hook and starts the worker, once. Returns whether the hook is in place.
pub fn start(engine: Arc<HotkeyEngine>) -> Result<(), String> {
    let (tx, rx) = channel::<RawKey>();
    QUEUE.set(tx).map_err(|_| "the keyboard listener is already running".to_string())?;
    std::thread::Builder::new()
        .name("basil-hotkey-worker".to_string())
        .spawn(move || {
            let mut feed = KeyFeed::new(engine);
            while let Ok(key) = rx.recv() {
                process(&mut feed, &key);
            }
        })
        .map_err(|e| format!("could not start the hotkey worker: {e}"))?;

    let (ready_tx, ready_rx) = sync_channel::<Result<(), String>>(1);
    std::thread::Builder::new()
        .name("basil-keyboard-hook".to_string())
        .spawn(move || unsafe {
            match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), None, 0) {
                Ok(_hook) => {
                    let _ = ready_tx.send(Ok(()));
                    let mut message = MSG::default();
                    while GetMessageW(&mut message, None, 0, 0).0 > 0 {}
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("could not install the keyboard hook: {e}")));
                }
            }
        })
        .map_err(|e| format!("could not start the keyboard hook thread: {e}"))?;
    ready_rx.recv().map_err(|_| "the keyboard hook thread ended unexpectedly".to_string())?
}
