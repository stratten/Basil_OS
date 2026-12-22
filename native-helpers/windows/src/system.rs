//! Foreground window and process identity, sleep inhibition, and the Windows privacy settings.

use crate::util::{from_wide, pcwstr, wide, OwnedHandle};
use basil_helper_core::platform::FrontmostApp;
use windows::core::w;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, SW_SHOWNORMAL};

/// The full path of a process's executable, as the app id the host stores for exclusions. Windows paths are case-insensitive, so the id is the long-path form with the casing the file system holds.
pub fn process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let process = OwnedHandle(process);
        let mut buffer = [0u16; 1024];
        let mut length = buffer.len() as u32;
        QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, windows::core::PWSTR(buffer.as_mut_ptr()), &mut length).ok()?;
        Some(normalize_path(&from_wide(&buffer[..length as usize])))
    }
}

/// The long-path spelling of an existing path, so one executable always has one id.
pub fn normalize_path(path: &str) -> String {
    use windows::Win32::Storage::FileSystem::GetLongPathNameW;
    let input = wide(path);
    let mut buffer = vec![0u16; 2048];
    let length = unsafe { GetLongPathNameW(pcwstr(&input), Some(&mut buffer)) } as usize;
    if length == 0 || length > buffer.len() {
        return path.to_string();
    }
    String::from_utf16_lossy(&buffer[..length])
}

pub fn window_title(hwnd: HWND) -> String {
    unsafe {
        let length = GetWindowTextLengthW(hwnd).max(0) as usize;
        if length == 0 {
            return String::new();
        }
        let mut buffer = vec![0u16; length + 1];
        let copied = GetWindowTextW(hwnd, &mut buffer).max(0) as usize;
        String::from_utf16_lossy(&buffer[..copied])
    }
}

pub fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

pub fn app_name_from_path(path: &str) -> String {
    std::path::Path::new(path).file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_string()
}

pub fn frontmost_app() -> FrontmostApp {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return FrontmostApp::default();
    }
    let pid = window_pid(hwnd);
    let app_id = process_image_path(pid).unwrap_or_default();
    FrontmostApp { app_name: app_name_from_path(&app_id), app_id, pid, window_title: window_title(hwnd) }
}

/// Holds the system awake for the process lifetime of the calling thread. Every RPC runs on the router thread, so prevent and allow always meet on the same thread.
pub fn set_sleep_inhibited(inhibit: bool) {
    unsafe {
        SetThreadExecutionState(if inhibit { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
    }
}

fn consent_value(subkey: &str) -> Option<String> {
    let path = wide(subkey);
    let mut buffer = [0u16; 32];
    let mut size = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, pcwstr(&path), w!("Value"), RRF_RT_REG_SZ, None, Some(buffer.as_mut_ptr() as *mut _), Some(&mut size))
    };
    if status.0 != 0 {
        return None;
    }
    Some(from_wide(&buffer))
}

/// Whether desktop apps may use the microphone, from the Settings > Privacy toggles: the account-wide one and the one for desktop (non-Store) apps. Missing values mean the default, which allows it.
pub fn microphone_permission() -> &'static str {
    const BASE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
    let denied = |value: Option<String>| value.map(|v| v.eq_ignore_ascii_case("Deny")).unwrap_or(false);
    if denied(consent_value(BASE)) || denied(consent_value(&format!(r"{BASE}\NonPackaged"))) {
        "denied"
    } else {
        "granted"
    }
}

/// Opens a `ms-settings:` page.
pub fn open_settings(uri: &str) {
    let target = wide(uri);
    unsafe {
        ShellExecuteW(None, w!("open"), pcwstr(&target), None, None, SW_SHOWNORMAL);
    }
}

pub fn permission_settings_uri(permission: &str) -> Option<&'static str> {
    match permission {
        "microphone" | "system_audio" => Some("ms-settings:privacy-microphone"),
        _ => None,
    }
}
