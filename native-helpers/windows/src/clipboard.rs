//! Text on the Windows clipboard, and the key presses that copy and paste it.

use std::time::Duration;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
use windows::Win32::System::DataExchange::{
    CloseClipboard, CountClipboardFormats, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardFormatNameW, GetClipboardSequenceNumber, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_C, VK_V,
};

/// Formats that only carry text, so replacing the clipboard with text and putting the text back loses nothing: plain text, OEM text, Unicode text, and locale.
const TEXT_FAMILY_FORMATS: [u32; 4] = [1, 7, 13, 16];

/// Registered formats that describe the clipboard or its OLE wrapper rather than carry content. Programs that use OLE (PowerShell, .NET, Office) add the first two beside their text, and privacy-aware programs add the rest.
const BOOKKEEPING_FORMAT_NAMES: [&str; 7] = [
    "DataObject",
    "Ole Private Data",
    "Preferred DropEffect",
    "ExcludeClipboardContentFromMonitorProcessing",
    "CanIncludeInClipboardHistory",
    "CanUploadToCloudClipboard",
    "Clipboard Viewer Ignore",
];

fn is_bookkeeping_format(format: u32) -> bool {
    // Registered formats start at 0xC000; anything below is a standard format with content.
    if format < 0xC000 {
        return false;
    }
    let mut name = [0u16; 128];
    let length = unsafe { GetClipboardFormatNameW(format, &mut name) }.max(0) as usize;
    let name = String::from_utf16_lossy(&name[..length]);
    BOOKKEEPING_FORMAT_NAMES.iter().any(|known| known.eq_ignore_ascii_case(&name))
}

/// The clipboard is shared with every program, and any of them may hold it for a moment.
struct ClipboardLock;

impl ClipboardLock {
    fn open() -> Option<Self> {
        for _ in 0..10 {
            if unsafe { OpenClipboard(None) }.is_ok() {
                return Some(Self);
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        None
    }
}

impl Drop for ClipboardLock {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

pub fn sequence_number() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// True when the clipboard is empty or holds only text, so a snapshot of its text is a complete snapshot.
pub fn holds_only_text() -> bool {
    let Some(_lock) = ClipboardLock::open() else { return false };
    unsafe {
        if CountClipboardFormats() == 0 {
            return true;
        }
        let mut format = EnumClipboardFormats(0);
        while format != 0 {
            if !TEXT_FAMILY_FORMATS.contains(&format) && !is_bookkeeping_format(format) {
                return false;
            }
            format = EnumClipboardFormats(format);
        }
        true
    }
}

pub fn read_text() -> Option<String> {
    let _lock = ClipboardLock::open()?;
    unsafe {
        let handle = GetClipboardData(u32::from(CF_UNICODETEXT.0)).ok()?;
        let memory = HGLOBAL(handle.0);
        let pointer = GlobalLock(memory) as *const u16;
        if pointer.is_null() {
            return None;
        }
        let mut length = 0usize;
        while *pointer.add(length) != 0 {
            length += 1;
        }
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(pointer, length));
        let _ = GlobalUnlock(memory);
        Some(text)
    }
}

pub fn write_text(text: &str) -> bool {
    let Some(_lock) = ClipboardLock::open() else { return false };
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = EmptyClipboard();
        let Ok(memory) = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2) else { return false };
        let destination = GlobalLock(memory) as *mut u16;
        if destination.is_null() {
            let _ = GlobalFree(Some(memory));
            return false;
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), destination, wide.len());
        let _ = GlobalUnlock(memory);
        if SetClipboardData(u32::from(CF_UNICODETEXT.0), Some(HANDLE(memory.0))).is_err() {
            let _ = GlobalFree(Some(memory));
            return false;
        }
        true
    }
}

pub fn clear() {
    if let Some(_lock) = ClipboardLock::open() {
        unsafe {
            let _ = EmptyClipboard();
        }
    }
}

fn key(virtual_key: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: virtual_key, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn press_with_control(letter: VIRTUAL_KEY) -> bool {
    let inputs = [key(VK_CONTROL, KEYBD_EVENT_FLAGS(0)), key(letter, KEYBD_EVENT_FLAGS(0)), key(letter, KEYEVENTF_KEYUP), key(VK_CONTROL, KEYEVENTF_KEYUP)];
    // SendInput returns how many events it injected; zero means a higher-integrity window blocked them.
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) == inputs.len() as u32 }
}

pub fn send_copy() -> bool {
    press_with_control(VK_C)
}

pub fn send_paste() -> bool {
    press_with_control(VK_V)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn formats() -> Vec<u32> {
        let _lock = ClipboardLock::open().unwrap();
        let mut found = Vec::new();
        unsafe {
            let mut format = EnumClipboardFormats(0);
            while format != 0 {
                found.push(format);
                format = EnumClipboardFormats(format);
            }
        }
        found
    }

    #[test]
    fn text_written_by_the_helper_round_trips_and_counts_as_text_only() {
        // A build machine's service session may have no clipboard to open.
        if ClipboardLock::open().is_none() {
            eprintln!("skipped: the clipboard cannot be opened in this session");
            return;
        }
        assert!(write_text("round trip \u{1F33F}"));
        println!("formats after write: {:?}", formats());
        assert_eq!(read_text().as_deref(), Some("round trip \u{1F33F}"));
        assert!(holds_only_text());
        let before = sequence_number();
        assert!(write_text("second"));
        assert_ne!(before, sequence_number());
        clear();
        assert_eq!(read_text(), None);
        assert!(holds_only_text());
    }
}
