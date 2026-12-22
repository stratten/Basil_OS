//! Reading the user's selected text and inserting text where they are typing.

use crate::clipboard;
use crate::system::{process_image_path, window_pid};
use basil_helper_core::platform::{InsertResult, SelectedText};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationTextPattern, UIA_TextPatternId};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow};
use windows::core::Interface;

/// The longest selection read, in characters.
const MAX_SELECTION_CHARS: i32 = 200_000;
/// Window classes of consoles, where Control+C interrupts the running program instead of copying.
const CONSOLE_CLASSES: [&str; 2] = ["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS"];
const COPY_WAIT: Duration = Duration::from_millis(400);
const RESTORE_DELAY: Duration = Duration::from_millis(500);

/// Clipboard restores still waiting for their delay, so the helper does not exit and leave the pasted text on the clipboard.
static PENDING_RESTORES: AtomicUsize = AtomicUsize::new(0);

/// Waits (briefly) for any scheduled clipboard restore to finish. Called as the helper shuts down.
pub fn finish_pending_restores() {
    let started = Instant::now();
    while PENDING_RESTORES.load(Ordering::SeqCst) > 0 && started.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn foreground_class() -> String {
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut buffer = [0u16; 256];
        let length = GetClassNameW(hwnd, &mut buffer).max(0) as usize;
        String::from_utf16_lossy(&buffer[..length])
    }
}

fn foreground_app_id() -> Option<String> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return None;
    }
    process_image_path(window_pid(hwnd))
}

fn is_down(key: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY) -> bool {
    (unsafe { GetAsyncKeyState(i32::from(key.0)) } as u16) & 0x8000 != 0
}

/// The selection as UI Automation reports it, or `None` when the focused control does not expose text. A password field is never read.
fn selection_from_ui_automation() -> Option<String> {
    unsafe {
        let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let focused = automation.GetFocusedElement().ok()?;
        if focused.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) {
            return None;
        }
        let pattern = focused.GetCurrentPattern(UIA_TextPatternId).ok()?;
        let text_pattern: IUIAutomationTextPattern = pattern.cast().ok()?;
        let ranges = text_pattern.GetSelection().ok()?;
        let mut text = String::new();
        for index in 0..ranges.Length().ok()? {
            let range = ranges.GetElement(index).ok()?;
            text.push_str(&range.GetText(MAX_SELECTION_CHARS).ok()?.to_string());
        }
        Some(text)
    }
}

/// Copies the selection with Control+C and puts the clipboard back. Only attempted when it cannot do harm: not in a console, with no modifier but Control held, and with a clipboard whose contents text alone can restore.
fn selection_by_copy() -> Option<String> {
    if CONSOLE_CLASSES.contains(&foreground_class().as_str()) {
        return None;
    }
    if is_down(VK_MENU) || is_down(VK_SHIFT) || is_down(VK_LWIN) || is_down(VK_RWIN) {
        return None;
    }
    if !clipboard::holds_only_text() {
        return None;
    }
    let original = clipboard::read_text();
    let before = clipboard::sequence_number();
    if !clipboard::send_copy() {
        return None;
    }
    let started = Instant::now();
    while clipboard::sequence_number() == before {
        if started.elapsed() > COPY_WAIT {
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let copied = clipboard::read_text();
    match original {
        Some(text) => {
            clipboard::write_text(&text);
        }
        None => clipboard::clear(),
    }
    copied
}

pub fn selected_text() -> SelectedText {
    let source_app_id = foreground_app_id();
    if let Some(text) = selection_from_ui_automation() {
        if !text.is_empty() {
            return SelectedText { text: Some(text), source_app_id, method: "ui_automation".to_string() };
        }
        return SelectedText { text: None, source_app_id, method: "ui_automation".to_string() };
    }
    match selection_by_copy() {
        Some(text) if !text.is_empty() => SelectedText { text: Some(text), source_app_id, method: "copy".to_string() },
        _ => SelectedText { text: None, source_app_id, method: "none".to_string() },
    }
}

pub fn insert_text(text: &str, mode: &str) -> InsertResult {
    let restorable = clipboard::holds_only_text();
    let original = if mode == "paste_and_restore_clipboard" && restorable { clipboard::read_text() } else { None };
    let was_empty = original.is_none() && restorable;
    if !clipboard::write_text(text) {
        return InsertResult { inserted: false, method: "clipboard_unavailable".to_string() };
    }
    if mode == "clipboard_only" {
        return InsertResult { inserted: true, method: "clipboard_only".to_string() };
    }
    let ours = clipboard::sequence_number();
    if !clipboard::send_paste() {
        return InsertResult { inserted: false, method: "blocked_by_elevated_window".to_string() };
    }
    if mode == "paste_and_restore_clipboard" && restorable {
        PENDING_RESTORES.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || {
            std::thread::sleep(RESTORE_DELAY);
            // Only restore if nothing else has taken the clipboard since the paste.
            if clipboard::sequence_number() == ours {
                match original {
                    Some(previous) => {
                        clipboard::write_text(&previous);
                    }
                    None if was_empty => clipboard::clear(),
                    None => {}
                }
            }
            PENDING_RESTORES.fetch_sub(1, Ordering::SeqCst);
        });
        return InsertResult { inserted: true, method: "paste_and_restore_clipboard".to_string() };
    }
    InsertResult { inserted: true, method: "paste".to_string() }
}
