//! Capturing the foreground window, and listing the windows on screen.
//!
//! The pixels come from the composed desktop (a screen-device copy of the window's visible rectangle), not from asking the window to paint itself, because that is what the user sees: it includes GPU-drawn content such as a browser's page, which a window-paint request often returns black.

use crate::system::{app_name_from_path, process_image_path, window_pid, window_title};
use basil_helper_core::imaging::RgbaImage;
use basil_helper_core::platform::{CaptureFailure, OnScreenWindow, WindowCapture};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindowLongPtrW, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
};

/// A window larger than this is refused rather than allocated (16K by 16K).
const MAX_PIXELS: u64 = 256 * 1024 * 1024;

fn frame_bounds(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut rect as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32) }.ok()?;
    Some(rect)
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, std::mem::size_of::<u32>() as u32) }.is_ok() && cloaked != 0
}

fn copy_screen_rect(rect: RECT) -> Result<RgbaImage, String> {
    let width = (rect.right - rect.left).max(0) as u32;
    let height = (rect.bottom - rect.top).max(0) as u32;
    if width == 0 || height == 0 {
        return Err("the window has no visible area".to_string());
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("the window is too large to capture".to_string());
    }
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("could not reach the screen".to_string());
        }
        let memory = CreateCompatibleDC(Some(screen));
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let result = match CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(bitmap) if !bits.is_null() => {
                let previous = SelectObject(memory, bitmap.into());
                let copied = BitBlt(memory, 0, 0, width as i32, height as i32, Some(screen), rect.left, rect.top, SRCCOPY | CAPTUREBLT);
                let image = match copied {
                    Ok(()) => RgbaImage::from_bgra_opaque(width, height, std::slice::from_raw_parts(bits as *const u8, width as usize * height as usize * 4)),
                    Err(e) => Err(format!("the screen copy failed: {e}")),
                };
                SelectObject(memory, previous);
                let _ = DeleteObject(bitmap.into());
                image
            }
            _ => Err("could not allocate the capture bitmap".to_string()),
        };
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        result
    }
}

pub fn capture_frontmost_window() -> Result<WindowCapture, CaptureFailure> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return Err(CaptureFailure::NoFrontmostApplication);
    }
    let pid = window_pid(hwnd);
    let app_id = process_image_path(pid);
    let app_name = app_id.as_deref().map(app_name_from_path).unwrap_or_default();
    if unsafe { IsIconic(hwnd) }.as_bool() || is_cloaked(hwnd) {
        return Err(CaptureFailure::NoVisibleWindow { app_name, app_id });
    }
    let Some(rect) = frame_bounds(hwnd) else {
        return Err(CaptureFailure::NoVisibleWindow { app_name, app_id });
    };
    let image = copy_screen_rect(rect).map_err(CaptureFailure::Failed)?;
    Ok(WindowCapture { app_name, app_id, window_title: window_title(hwnd), pid, window_id: hwnd.0 as isize as i64, image })
}

unsafe extern "system" fn collect_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let windows = &mut *(lparam.0 as *mut Vec<(HWND, i32)>);
    if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() && !is_cloaked(hwnd) && GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 == 0 {
        windows.push((hwnd, windows.len() as i32));
    }
    BOOL(1)
}

/// Visible, titled, top-level windows from front to back. `layer` is 0 for every ordinary window, as on macOS; the front-to-back order is the order of the list.
pub fn list_on_screen_windows() -> Vec<OnScreenWindow> {
    let mut found: Vec<(HWND, i32)> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect_window), LPARAM(&mut found as *mut _ as isize));
    }
    found
        .into_iter()
        .filter_map(|(hwnd, _)| {
            let title = window_title(hwnd);
            if title.is_empty() {
                return None;
            }
            let rect = frame_bounds(hwnd)?;
            if rect.right <= rect.left || rect.bottom <= rect.top {
                return None;
            }
            let pid = window_pid(hwnd);
            let app_id = process_image_path(pid);
            Some(OnScreenWindow {
                window_id: hwnd.0 as isize as i64,
                owner_name: app_id.as_deref().map(app_name_from_path).unwrap_or_default(),
                owner_pid: pid,
                app_id,
                title,
                x: f64::from(rect.left),
                y: f64::from(rect.top),
                width: f64::from(rect.right - rect.left),
                height: f64::from(rect.bottom - rect.top),
                layer: 0,
            })
        })
        .collect()
}
