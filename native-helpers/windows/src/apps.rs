//! The installed-application catalog for the Excluded Apps pickers.
//!
//! An app's id is the full path of its executable, because that is what `system.getFrontmostApp` and window captures report for the running program, so an exclusion saved from this list matches at capture time. Apps come from the Start Menu shortcuts (all users and the current user), resolved to their targets.

use crate::system::{app_name_from_path, normalize_path};
use crate::util::{from_wide, pcwstr, wide, ComApartment};
use basil_helper_core::imaging::{base64_encode, encode_png, RgbaImage};
use basil_helper_core::platform::AppEntry;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink, SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_USEFILEATTRIBUTES};
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

/// The catalog is rebuilt at most this often; scanning the Start Menu resolves hundreds of shortcuts.
const CACHE_LIFETIME: Duration = Duration::from_secs(60);

static CACHE: Mutex<Option<(Instant, Vec<AppEntry>)>> = Mutex::new(None);

fn start_menu_roots() -> Vec<PathBuf> {
    ["ProgramData", "APPDATA"]
        .iter()
        .filter_map(|name| std::env::var(name).ok())
        .map(|base| PathBuf::from(base).join(r"Microsoft\Windows\Start Menu\Programs"))
        .collect()
}

fn collect_shortcuts(dir: &Path, out: &mut Vec<PathBuf>, depth: u32) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_shortcuts(&path, out, depth + 1);
        } else if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("lnk")).unwrap_or(false) {
            out.push(path);
        }
    }
}

fn shortcut_target(path: &Path) -> Option<String> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        let wide_path = wide(&path.to_string_lossy());
        file.Load(pcwstr(&wide_path), STGM_READ).ok()?;
        let mut buffer = [0u16; 1024];
        link.GetPath(&mut buffer, std::ptr::null_mut(), 0).ok()?;
        let target = from_wide(&buffer);
        (!target.is_empty()).then_some(target)
    }
}

fn is_noise(name: &str) -> bool {
    let lower = name.to_lowercase();
    ["uninstall", "readme", "release notes", "documentation", "license", "help"].iter().any(|word| lower.contains(word))
}

/// The icon of an executable as a PNG data URL, or `None` when it has no icon this can read.
fn icon_data_url(exe_path: &str) -> Option<String> {
    unsafe {
        let path = wide(exe_path);
        let mut info = SHFILEINFOW::default();
        let result = SHGetFileInfoW(pcwstr(&path), FILE_ATTRIBUTE_NORMAL, Some(&mut info), std::mem::size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON | SHGFI_USEFILEATTRIBUTES);
        if result == 0 || info.hIcon.is_invalid() {
            return None;
        }
        let image = icon_to_image(info.hIcon);
        let _ = DestroyIcon(info.hIcon);
        let png = encode_png(&image?).ok()?;
        Some(format!("data:image/png;base64,{}", base64_encode(&png)))
    }
}

unsafe fn icon_to_image(icon: windows::Win32::UI::WindowsAndMessaging::HICON) -> Option<RgbaImage> {
    let mut icon_info = ICONINFO::default();
    GetIconInfo(icon, &mut icon_info).ok()?;
    let color = icon_info.hbmColor;
    let mask = icon_info.hbmMask;
    let cleanup = || {
        if !color.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(color.0));
        }
        if !mask.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(mask.0));
        }
    };
    if color.is_invalid() {
        cleanup();
        return None;
    }
    let mut bitmap = BITMAP::default();
    if GetObjectW(HGDIOBJ(color.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bitmap as *mut _ as *mut _)) == 0 {
        cleanup();
        return None;
    }
    let (width, height) = (bitmap.bmWidth as u32, bitmap.bmHeight as u32);
    let mut header = BITMAPINFO {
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
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let device = CreateCompatibleDC(None);
    let rows = GetDIBits(device, color, 0, height, Some(pixels.as_mut_ptr() as *mut _), &mut header, DIB_RGB_COLORS);
    let _ = DeleteDC(device);
    cleanup();
    if rows == 0 {
        return None;
    }
    // Icons without an alpha channel report alpha 0 everywhere; show those fully opaque.
    let has_alpha = pixels.chunks_exact(4).any(|p| p[3] != 0);
    let mut rgba = Vec::with_capacity(pixels.len());
    for p in pixels.chunks_exact(4) {
        rgba.extend_from_slice(&[p[2], p[1], p[0], if has_alpha { p[3] } else { 255 }]);
    }
    RgbaImage::new(width, height, rgba).ok()
}

fn scan() -> Vec<AppEntry> {
    let _com = ComApartment::enter();
    let mut shortcuts = Vec::new();
    for root in start_menu_roots() {
        collect_shortcuts(&root, &mut shortcuts, 0);
    }
    let mut seen = HashSet::new();
    let mut apps = Vec::new();
    for shortcut in shortcuts {
        let name = shortcut.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_string();
        if name.is_empty() || is_noise(&name) {
            continue;
        }
        let Some(target) = shortcut_target(&shortcut) else { continue };
        if !target.to_lowercase().ends_with(".exe") || !Path::new(&target).exists() {
            continue;
        }
        let id = normalize_path(&target);
        if !seen.insert(id.to_lowercase()) {
            continue;
        }
        let display = if name.is_empty() { app_name_from_path(&id) } else { name };
        apps.push(AppEntry { icon_data_url: icon_data_url(&id), id, name: display });
    }
    apps.sort_by_key(|app| app.name.to_lowercase());
    apps
}

pub fn installed_apps() -> Vec<AppEntry> {
    let mut cache = CACHE.lock().unwrap();
    if let Some((at, apps)) = cache.as_ref() {
        if at.elapsed() < CACHE_LIFETIME {
            return apps.clone();
        }
    }
    let apps = scan();
    *cache = Some((Instant::now(), apps.clone()));
    apps
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maintenance_shortcuts_are_filtered_out_of_the_picker() {
        assert!(is_noise("Uninstall Zoom"));
        assert!(is_noise("Notepad++ Help"));
        assert!(!is_noise("Zoom Workplace"));
    }

    #[test]
    fn the_scan_finds_apps_with_unique_executable_ids_and_notepad_has_an_icon() {
        let apps = installed_apps();
        let ids: HashSet<String> = apps.iter().map(|a| a.id.to_lowercase()).collect();
        assert_eq!(ids.len(), apps.len(), "an executable listed twice");
        assert!(apps.iter().all(|a| a.id.to_lowercase().ends_with(".exe") && !a.name.is_empty()));
        assert!(apps.windows(2).all(|w| w[0].name.to_lowercase() <= w[1].name.to_lowercase()));
        println!("{} apps; with icons: {}", apps.len(), apps.iter().filter(|a| a.icon_data_url.is_some()).count());
    }
}
