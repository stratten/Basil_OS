//! The installed-application catalog for the Excluded Apps pickers, read from the freedesktop `.desktop` files.
//!
//! An app's id is its desktop-file id without the `.desktop` suffix (`org.gnome.Nautilus`), which is the application id compositors and portals report for a running window.

use basil_helper_core::imaging::base64_encode;
use basil_helper_core::platform::AppEntry;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const CACHE_LIFETIME: Duration = Duration::from_secs(60);
/// Icons larger than this are skipped rather than embedded in a data URL.
const MAX_ICON_BYTES: u64 = 256 * 1024;
const PREFERRED_ICON_SIZES: [&str; 6] = ["64x64", "48x48", "128x128", "96x96", "256x256", "32x32"];

/// An installed app's id, its display name, and the lowercase names a running window or process might go by.
type MatchKeys = (String, String, Vec<String>);

static CACHE: Mutex<Option<(Instant, Vec<AppEntry>, Vec<MatchKeys>)>> = Mutex::new(None);

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_absolute())
}

fn data_directories() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    match std::env::var("XDG_DATA_HOME").ok().filter(|v| !v.is_empty()) {
        Some(dir) => dirs.push(PathBuf::from(dir)),
        None => dirs.extend(home().map(|h| h.join(".local/share"))),
    }
    let system = std::env::var("XDG_DATA_DIRS").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "/usr/local/share:/usr/share".to_string());
    dirs.extend(system.split(':').filter(|p| !p.is_empty()).map(PathBuf::from));
    for extra in ["/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop"] {
        dirs.push(PathBuf::from(extra));
    }
    dirs.extend(home().map(|h| h.join(".local/share/flatpak/exports/share")));
    let mut seen = HashSet::new();
    dirs.retain(|d| seen.insert(d.clone()));
    dirs
}

/// The fields this catalog needs from the `[Desktop Entry]` group.
#[derive(Debug, Default, PartialEq)]
pub struct DesktopEntry {
    pub name: Option<String>,
    pub icon: Option<String>,
    pub kind: Option<String>,
    pub hidden: bool,
    pub exec: Option<String>,
    pub startup_wm_class: Option<String>,
}

/// Reads the `[Desktop Entry]` group only; other groups (Desktop Actions) carry their own Name and Icon that must not leak in. `Name[xx]` localized keys are ignored in favor of the unlocalized name.
pub fn parse_desktop_entry(contents: &str) -> DesktopEntry {
    let mut entry = DesktopEntry::default();
    let mut in_main_group = false;
    for raw in contents.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            in_main_group = line == "[Desktop Entry]";
            continue;
        }
        if !in_main_group {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim(), value.trim());
        match key {
            "Name" => entry.name = Some(value.to_string()),
            "Icon" => entry.icon = Some(value.to_string()),
            "Type" => entry.kind = Some(value.to_string()),
            "Exec" => entry.exec = Some(value.to_string()),
            "StartupWMClass" => entry.startup_wm_class = Some(value.to_string()),
            "NoDisplay" | "Hidden" if value.eq_ignore_ascii_case("true") => entry.hidden = true,
            _ => {}
        }
    }
    entry
}

fn icon_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = data_directories().into_iter().map(|d| d.join("icons")).collect();
    roots.extend(home().map(|h| h.join(".icons")));
    roots.push(PathBuf::from("/usr/share/pixmaps"));
    roots
}

fn find_icon_file(name: &str) -> Option<PathBuf> {
    if Path::new(name).is_absolute() {
        return Path::new(name).is_file().then(|| PathBuf::from(name));
    }
    let roots = icon_roots();
    for size in PREFERRED_ICON_SIZES {
        for root in &roots {
            for theme in ["hicolor", "Yaru", "Adwaita"] {
                let candidate = root.join(theme).join(size).join("apps").join(format!("{name}.png"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    for root in &roots {
        for suffix in ["png", "svg"] {
            let candidate = root.join(format!("{name}.{suffix}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let scalable = root.join("hicolor/scalable/apps").join(format!("{name}.svg"));
        if scalable.is_file() {
            return Some(scalable);
        }
    }
    None
}

fn icon_data_url(name: &str) -> Option<String> {
    let path = find_icon_file(name)?;
    if std::fs::metadata(&path).ok()?.len() > MAX_ICON_BYTES {
        return None;
    }
    let mime = match path.extension().and_then(|e| e.to_str()) {
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", base64_encode(&std::fs::read(&path).ok()?)))
}

/// Splits an `Exec` line into words. Double quotes group words (a program path may contain spaces) and a backslash inside quotes escapes the next character, as the Desktop Entry specification describes.
fn split_exec(exec: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = exec.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => in_quotes = !in_quotes,
            '\\' if in_quotes => {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            }
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    words.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

/// The program a desktop entry's `Exec` line starts, as a bare name: environment assignments and the `env` wrapper are skipped, quotes and the directory are dropped. Launchers such as `flatpak` or `snap` name no program of their own and give `None`.
pub fn exec_program_name(exec: &str) -> Option<String> {
    let all = split_exec(exec);
    let mut tokens = all.iter();
    let mut token = tokens.next()?;
    if token == "env" {
        token = tokens.find(|t| !t.contains('='))?;
    }
    let program = Path::new(token).file_name()?.to_str()?.to_lowercase();
    if matches!(program.as_str(), "flatpak" | "snap" | "gtk-launch" | "sh" | "bash") {
        return None;
    }
    Some(program)
}

fn match_keys(id: &str, entry: &DesktopEntry) -> Vec<String> {
    let mut keys = vec![id.to_lowercase()];
    if let Some(last) = id.rsplit('.').next() {
        keys.push(last.to_lowercase());
    }
    if let Some(class) = entry.startup_wm_class.as_deref().filter(|c| !c.is_empty()) {
        keys.push(class.to_lowercase());
    }
    if let Some(program) = entry.exec.as_deref().and_then(exec_program_name) {
        keys.push(program);
    }
    keys.sort();
    keys.dedup();
    keys
}

fn scan() -> (Vec<AppEntry>, Vec<MatchKeys>) {
    let mut seen = HashSet::new();
    let mut apps = Vec::new();
    let mut index = Vec::new();
    for dir in data_directories() {
        let application_dir = dir.join("applications");
        let Ok(files) = std::fs::read_dir(&application_dir) else { continue };
        let mut paths: Vec<PathBuf> = files.flatten().map(|f| f.path()).filter(|p| p.extension().and_then(|e| e.to_str()) == Some("desktop")).collect();
        paths.sort();
        for path in paths {
            let Some(id) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
            // The first directory in precedence order wins, as the desktop-entry specification says.
            if !seen.insert(id.clone()) {
                continue;
            }
            let Ok(contents) = std::fs::read_to_string(&path) else { continue };
            let entry = parse_desktop_entry(&contents);
            if entry.hidden || entry.kind.as_deref() != Some("Application") {
                continue;
            }
            let Some(name) = entry.name.clone().filter(|n| !n.is_empty()) else { continue };
            index.push((id.clone(), name.clone(), match_keys(&id, &entry)));
            apps.push(AppEntry { icon_data_url: entry.icon.as_deref().and_then(icon_data_url), id, name });
        }
    }
    apps.sort_by_key(|app| app.name.to_lowercase());
    (apps, index)
}

fn refreshed<T>(read: impl FnOnce(&[AppEntry], &[MatchKeys]) -> T) -> T {
    let mut cache = CACHE.lock().unwrap();
    let stale = cache.as_ref().map(|(at, _, _)| at.elapsed() >= CACHE_LIFETIME).unwrap_or(true);
    if stale {
        let (apps, index) = scan();
        *cache = Some((Instant::now(), apps, index));
    }
    let (_, apps, index) = cache.as_ref().expect("the catalog was just filled");
    read(apps, index)
}

pub fn installed_apps() -> Vec<AppEntry> {
    refreshed(|apps, _| apps.to_vec())
}

/// The installed application a running window belongs to, given the names it goes by (window class, process name, the name the toolkit reports). The first candidate that matches any installed app's id, startup class or program name wins, so callers list the most specific name first. Returns the app's id and display name.
pub fn resolve_app(candidates: &[String]) -> Option<(String, String)> {
    refreshed(|_, index| {
        candidates
            .iter()
            .map(|c| c.trim().to_lowercase())
            .filter(|c| !c.is_empty())
            .find_map(|candidate| index.iter().find(|(_, _, keys)| keys.contains(&candidate)).map(|(id, name, _)| (id.clone(), name.clone())))
    })
}

/// Who a running program is, for the host: the installed app's id and name when one matches, and otherwise the first candidate name for both, so a program with no desktop entry still has a stable label.
pub fn identify(candidates: &[String]) -> (String, String) {
    resolve_app(candidates).unwrap_or_else(|| {
        let fallback = candidates.iter().find(|c| !c.trim().is_empty()).cloned().unwrap_or_default();
        (fallback.to_lowercase(), fallback)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_main_group_is_read_and_localized_names_are_ignored() {
        let entry = parse_desktop_entry("# comment\n[Desktop Entry]\nType=Application\nName=Files\nName[de]=Dateien\nIcon=org.gnome.Nautilus\n\n[Desktop Action new-window]\nName=New Window\nIcon=window-new\n");
        assert_eq!(entry, DesktopEntry { name: Some("Files".into()), icon: Some("org.gnome.Nautilus".into()), kind: Some("Application".into()), ..Default::default() });
    }

    #[test]
    fn the_exec_line_names_the_program_and_skips_wrappers_and_launchers() {
        assert_eq!(exec_program_name("/usr/bin/firefox %u"), Some("firefox".to_string()));
        assert_eq!(exec_program_name("env GDK_BACKEND=x11 /opt/Slack/slack %U"), Some("slack".to_string()));
        assert_eq!(exec_program_name("\"/opt/My App/run\" --flag"), Some("run".to_string()));
        assert_eq!(exec_program_name("flatpak run org.gimp.GIMP"), None);
        assert_eq!(exec_program_name(""), None);
    }

    #[test]
    fn a_desktop_entry_is_matched_by_its_id_startup_class_or_program() {
        let entry = parse_desktop_entry("[Desktop Entry]\nType=Application\nName=Slack\nExec=env FOO=1 /opt/Slack/slack %U\nStartupWMClass=Slack\n");
        let keys = match_keys("com.slack.Slack", &entry);
        for expected in ["com.slack.slack", "slack"] {
            assert!(keys.iter().any(|k| k == expected), "{expected} missing from {keys:?}");
        }
    }

    #[test]
    fn hidden_and_no_display_entries_are_flagged() {
        assert!(parse_desktop_entry("[Desktop Entry]\nType=Application\nName=X\nNoDisplay=true\n").hidden);
        assert!(parse_desktop_entry("[Desktop Entry]\nType=Application\nName=X\nHidden=TRUE\n").hidden);
        assert!(!parse_desktop_entry("[Desktop Entry]\nType=Application\nName=X\nNoDisplay=false\n").hidden);
    }

    #[test]
    fn the_scan_returns_unique_ids_sorted_by_name() {
        let apps = installed_apps();
        let ids: HashSet<&String> = apps.iter().map(|a| &a.id).collect();
        assert_eq!(ids.len(), apps.len());
        assert!(apps.windows(2).all(|w| w[0].name.to_lowercase() <= w[1].name.to_lowercase()));
        println!("{} apps, {} with icons", apps.len(), apps.iter().filter(|a| a.icon_data_url.is_some()).count());
    }
}
