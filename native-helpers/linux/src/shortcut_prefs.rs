//! The keyboard shortcuts GNOME has bound, so the host can warn when a Basil shortcut would lose to one of them. Wayland gives an application no way to take a key the desktop already owns, so the only honest answer is to say so up front.
//!
//! GNOME keeps its bindings as GVariant string arrays in GSettings, one schema per component. `gsettings list-recursively` prints them and this module turns the text into `{ source, accelerator }` entries in GTK accelerator form, for example `<Alt>space`.

use serde_json::{json, Value};
use std::process::{Command, Stdio};

/// The schemas that hold desktop-wide bindings. A schema that is not installed is skipped, because `gsettings` fails for it.
const SCHEMAS: &[&str] = &[
    "org.gnome.desktop.wm.keybindings",
    "org.gnome.settings-daemon.plugins.media-keys",
    "org.gnome.shell.keybindings",
    "org.gnome.mutter.keybindings",
    "org.gnome.mutter.wayland.keybindings",
    "org.gnome.shell.extensions.dash-to-dock",
];

/// The quoted strings in a GVariant text array such as `['<Alt>space', 'XF86Launch1']` or `@as []`. A value that is not an array yields nothing.
fn array_strings(value: &str) -> Vec<String> {
    let trimmed = value.trim();
    let body = trimmed.strip_prefix("@as").map(str::trim_start).unwrap_or(trimmed);
    if !body.starts_with('[') {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut current: Option<String> = None;
    let mut escaped = false;
    for ch in body.chars() {
        match current.as_mut() {
            Some(text) if escaped => {
                text.push(ch);
                escaped = false;
            }
            Some(_) if ch == '\\' => escaped = true,
            Some(text) if ch == '\'' => {
                found.push(std::mem::take(text));
                current = None;
            }
            Some(text) => text.push(ch),
            None if ch == '\'' => current = Some(String::new()),
            None => {}
        }
    }
    found
}

/// A string is a keyboard accelerator when it is a bare key name such as `Print`, or modifiers in angle brackets followed by a key name. Paths, schema names and sentences are not.
fn is_accelerator(text: &str) -> bool {
    let mut rest = text;
    while let Some(after) = rest.strip_prefix('<') {
        match after.split_once('>') {
            Some((modifier, remainder)) if !modifier.is_empty() && modifier.chars().all(|c| c.is_ascii_alphanumeric()) => rest = remainder,
            _ => return false,
        }
    }
    !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Turns the output of `gsettings list-recursively <schema>` into shortcut entries. Each line is `schema key value`; only keys whose value is an array of accelerators contribute.
pub fn parse_list_recursively(output: &str) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    for line in output.lines() {
        let mut parts = line.splitn(3, char::is_whitespace);
        let (Some(_schema), Some(key), Some(value)) = (parts.next(), parts.next(), parts.next()) else { continue };
        for accelerator in array_strings(value) {
            if is_accelerator(&accelerator) {
                entries.push((key.to_string(), accelerator));
            }
        }
    }
    entries
}

fn read_schema(schema: &str) -> Option<String> {
    let output = Command::new("gsettings").args(["list-recursively", schema]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The reply to `system.shortcutPreferences` on Linux. `desktopShortcuts` is left out entirely when no schema could be read, which is how the host tells "nothing is bound" from "could not look".
pub fn read() -> Value {
    let mut shortcuts: Vec<Value> = Vec::new();
    let mut readable = false;
    for schema in SCHEMAS {
        let Some(output) = read_schema(schema) else { continue };
        readable = true;
        for (key, accelerator) in parse_list_recursively(&output) {
            shortcuts.push(json!({ "source": key, "accelerator": accelerator }));
        }
    }
    let mut reply = json!({ "functionKeysAreStandard": true });
    if readable {
        reply["desktop"] = json!("GNOME");
        reply["desktopShortcuts"] = Value::Array(shortcuts);
    }
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "org.gnome.desktop.wm.keybindings activate-window-menu ['<Alt>space']\n\
org.gnome.desktop.wm.keybindings switch-input-source ['<Super>space', 'XF86Keyboard']\n\
org.gnome.desktop.wm.keybindings begin-move @as []\n\
org.gnome.desktop.wm.keybindings close ['<Alt>F4']\n\
org.gnome.settings-daemon.plugins.media-keys custom-keybindings @as []\n\
org.gnome.settings-daemon.plugins.media-keys screenshot ['Print']\n\
org.gnome.settings-daemon.plugins.media-keys volume-step 6\n\
org.gnome.settings-daemon.plugins.media-keys terminal ['<Primary><Alt>t']\n";

    #[test]
    fn it_reads_every_accelerator_in_an_array_and_skips_empty_and_non_array_values() {
        let found = parse_list_recursively(SAMPLE);
        assert_eq!(
            found,
            vec![
                ("activate-window-menu".to_string(), "<Alt>space".to_string()),
                ("switch-input-source".to_string(), "<Super>space".to_string()),
                ("switch-input-source".to_string(), "XF86Keyboard".to_string()),
                ("close".to_string(), "<Alt>F4".to_string()),
                ("screenshot".to_string(), "Print".to_string()),
                ("terminal".to_string(), "<Primary><Alt>t".to_string()),
            ]
        );
    }

    #[test]
    fn strings_that_are_not_accelerators_are_ignored() {
        assert!(parse_list_recursively("s custom-keybindings ['/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/']").is_empty());
        assert!(parse_list_recursively("s key ['not an accelerator', '<Alt', '<>x', '']").is_empty());
        assert!(parse_list_recursively("s key 'space'").is_empty());
        assert!(parse_list_recursively("").is_empty());
        assert!(parse_list_recursively("only-one-token").is_empty());
    }

    #[test]
    fn accelerators_need_a_key_after_their_modifiers() {
        assert!(is_accelerator("<Alt>space"));
        assert!(is_accelerator("<Shift><Super>b"));
        assert!(is_accelerator("XF86AudioMute"));
        assert!(is_accelerator("KP_Add"));
        assert!(!is_accelerator("<Alt>"));
        assert!(!is_accelerator("<Alt>space bar"));
        assert!(!is_accelerator(""));
    }

    #[test]
    fn an_escaped_quote_does_not_end_a_string() {
        assert_eq!(array_strings(r"['a\'b', 'c']"), vec!["a'b".to_string(), "c".to_string()]);
    }
}
