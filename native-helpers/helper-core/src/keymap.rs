//! Physical key code translation.
//!
//! The host sends hotkey bindings with macOS virtual key codes, which name physical ANSI key positions. Windows scan codes and Linux evdev codes name the same physical positions, so one table translates both to the macOS code the host expects, and a binding recorded on one platform keeps its meaning on another.

use basil_hotkey_fsm::ModifierKey;

/// Linux evdev key code (which equals the Windows set-1 scan code for non-extended keys) to the macOS virtual key code.
pub fn evdev_to_mac_keycode(code: u32) -> Option<i32> {
    let mac = match code {
        1 => 53,   // Escape
        2 => 18,   // 1
        3 => 19,   // 2
        4 => 20,   // 3
        5 => 21,   // 4
        6 => 23,   // 5
        7 => 22,   // 6
        8 => 26,   // 7
        9 => 28,   // 8
        10 => 25,  // 9
        11 => 29,  // 0
        12 => 27,  // -
        13 => 24,  // =
        14 => 51,  // Backspace
        15 => 48,  // Tab
        16 => 12,  // Q
        17 => 13,  // W
        18 => 14,  // E
        19 => 15,  // R
        20 => 17,  // T
        21 => 16,  // Y
        22 => 32,  // U
        23 => 34,  // I
        24 => 31,  // O
        25 => 35,  // P
        26 => 33,  // [
        27 => 30,  // ]
        28 => 36,  // Return
        30 => 0,   // A
        31 => 1,   // S
        32 => 2,   // D
        33 => 3,   // F
        34 => 5,   // G
        35 => 4,   // H
        36 => 38,  // J
        37 => 40,  // K
        38 => 37,  // L
        39 => 41,  // ;
        40 => 39,  // '
        41 => 50,  // `
        43 => 42,  // backslash
        44 => 6,   // Z
        45 => 7,   // X
        46 => 8,   // C
        47 => 9,   // V
        48 => 11,  // B
        49 => 45,  // N
        50 => 46,  // M
        51 => 43,  // ,
        52 => 47,  // .
        53 => 44,  // /
        57 => 49,  // Space
        59 => 122, // F1
        60 => 120, // F2
        61 => 99,  // F3
        62 => 118, // F4
        63 => 96,  // F5
        64 => 97,  // F6
        65 => 98,  // F7
        66 => 100, // F8
        67 => 101, // F9
        68 => 109, // F10
        87 => 103, // F11
        88 => 111, // F12
        103 => 126, // Up
        105 => 123, // Left
        106 => 124, // Right
        108 => 125, // Down
        111 => 117, // Forward delete
        _ => return None,
    };
    Some(mac)
}

/// Windows reports the arrow keys and Delete as extended keys that share scan codes with the numeric keypad; this maps an extended scan code to the evdev code of the same physical key.
/// The Linux evdev code of the physical key a macOS virtual key code names, for registering a binding with a system that wants key names.
pub fn mac_keycode_to_evdev(mac_code: i32) -> Option<u32> {
    (1..=255u32).find(|code| evdev_to_mac_keycode(*code) == Some(mac_code))
}

pub fn windows_extended_scancode_to_evdev(scan_code: u32) -> Option<u32> {
    match scan_code {
        0x48 => Some(103), // Up
        0x4B => Some(105), // Left
        0x4D => Some(106), // Right
        0x50 => Some(108), // Down
        0x53 => Some(111), // Delete
        _ => None,
    }
}

/// The macOS virtual key code of a Windows key event, from its scan code and the extended-key flag.
pub fn windows_scancode_to_mac_keycode(scan_code: u32, extended: bool) -> Option<i32> {
    let evdev = if extended { windows_extended_scancode_to_evdev(scan_code)? } else { scan_code };
    evdev_to_mac_keycode(evdev)
}

/// How a platform's physical modifier keys are named in bindings.
///
/// `command` is the platform's primary shortcut modifier, so a binding made for the Command key on a Mac triggers from the Control key on Windows and Linux, as Command+C becomes Control+C. `control` then falls to the Windows or Super key, and `option` is Alt. This keeps the four names a bijection, so every saved binding stays reachable.
pub fn modifier_for_windows_virtual_key(vk: u32) -> Option<ModifierKey> {
    match vk {
        0x11 | 0xA2 | 0xA3 => Some(ModifierKey::Command), // Control
        0x5B | 0x5C => Some(ModifierKey::Control),        // Windows key
        0x12 | 0xA4 | 0xA5 => Some(ModifierKey::Option),  // Alt
        0x10 | 0xA0 | 0xA1 => Some(ModifierKey::Shift),
        _ => None,
    }
}

/// The same naming for Linux evdev key codes of the modifier keys.
pub fn modifier_for_evdev(code: u32) -> Option<ModifierKey> {
    match code {
        29 | 97 => Some(ModifierKey::Command),   // Left and right Control
        125 | 126 => Some(ModifierKey::Control), // Left and right Super
        56 | 100 => Some(ModifierKey::Option),   // Left and right Alt (100 is AltGr)
        42 | 54 => Some(ModifierKey::Shift),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_digits_and_punctuation_map_to_the_macos_codes_the_host_sends() {
        assert_eq!(evdev_to_mac_keycode(30), Some(0)); // A
        assert_eq!(evdev_to_mac_keycode(44), Some(6)); // Z
        assert_eq!(evdev_to_mac_keycode(57), Some(49)); // Space
        assert_eq!(evdev_to_mac_keycode(1), Some(53)); // Escape
        assert_eq!(evdev_to_mac_keycode(2), Some(18)); // 1
        assert_eq!(evdev_to_mac_keycode(11), Some(29)); // 0
        assert_eq!(evdev_to_mac_keycode(41), Some(50)); // `
        assert_eq!(evdev_to_mac_keycode(59), Some(122)); // F1
        assert_eq!(evdev_to_mac_keycode(88), Some(111)); // F12
        assert_eq!(mac_keycode_to_evdev(0), Some(30));
        assert_eq!(mac_keycode_to_evdev(49), Some(57));
        assert_eq!(mac_keycode_to_evdev(9999), None);
    }

    #[test]
    fn every_mapped_key_has_a_distinct_macos_code() {
        let mut seen = std::collections::HashSet::new();
        for code in 0..256 {
            if let Some(mac) = evdev_to_mac_keycode(code) {
                assert!(seen.insert(mac), "evdev {code} duplicates mac code {mac}");
            }
        }
        assert_eq!(seen.len(), 69);
    }

    #[test]
    fn extended_windows_keys_become_arrows_instead_of_the_keypad() {
        assert_eq!(windows_scancode_to_mac_keycode(0x48, true), Some(126));
        assert_eq!(windows_scancode_to_mac_keycode(0x48, false), None);
        assert_eq!(windows_scancode_to_mac_keycode(0x4B, true), Some(123));
        assert_eq!(windows_scancode_to_mac_keycode(0x1E, false), Some(0));
    }

    #[test]
    fn modifier_names_are_a_bijection_on_each_platform() {
        let windows: Vec<_> = [0xA2, 0x5B, 0xA4, 0xA0].iter().filter_map(|vk| modifier_for_windows_virtual_key(*vk)).collect();
        let linux: Vec<_> = [29, 125, 56, 42].iter().filter_map(|code| modifier_for_evdev(*code)).collect();
        assert_eq!(windows, vec![ModifierKey::Command, ModifierKey::Control, ModifierKey::Option, ModifierKey::Shift]);
        assert_eq!(windows, linux);
    }
}
