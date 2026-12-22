//! Characters as X11 keysyms, the key names both the RemoteDesktop portal (Wayland) and the XTEST extension (X11) take.

const KEYSYM_RETURN: i32 = 0xff0d;
const KEYSYM_TAB: i32 = 0xff09;

/// The keysym of a character. Latin-1 characters are their own keysym, and every other Unicode character is its code point plus 0x01000000. Control characters are not typed, except newline and tab.
pub fn keysym_for_char(c: char) -> Option<i32> {
    match c {
        '\n' => Some(KEYSYM_RETURN),
        '\t' => Some(KEYSYM_TAB),
        c if (c as u32) < 0x20 || c as u32 == 0x7f || (0x80..0xa0).contains(&(c as u32)) => None,
        c if (c as u32) <= 0xff => Some(c as i32),
        c => Some((0x0100_0000 + c as u32) as i32),
    }
}

pub fn keysyms_for_text(text: &str) -> Vec<i32> {
    text.chars().filter_map(keysym_for_char).collect()
}

/// The first character that would be typed but that a compositor may not have a key for: anything outside printable ASCII, newline and tab. GNOME's compositor types a keysym only if the active keyboard layout produces it, and it drops the rest without saying so, so a caller that cannot tell must refuse such text instead of reporting success.
pub fn first_character_beyond_ascii(text: &str) -> Option<char> {
    text.chars().find(|c| keysym_for_char(*c).is_some() && !matches!(c, ' '..='~' | '\n' | '\t'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_and_latin_one_are_their_own_keysyms_and_newline_and_tab_become_keys() {
        assert_eq!(keysym_for_char('a'), Some(0x61));
        assert_eq!(keysym_for_char(' '), Some(0x20));
        assert_eq!(keysym_for_char('é'), Some(0xe9));
        assert_eq!(keysym_for_char('\n'), Some(0xff0d));
        assert_eq!(keysym_for_char('\t'), Some(0xff09));
    }

    #[test]
    fn other_unicode_uses_the_unicode_keysym_range_and_emoji_is_in_it() {
        assert_eq!(keysym_for_char('→'), Some(0x0100_2192));
        assert_eq!(keysym_for_char('😀'), Some(0x0101_f600));
    }

    #[test]
    fn text_that_may_not_survive_a_layout_is_found_and_plain_ascii_and_ignored_controls_are_not() {
        assert_eq!(first_character_beyond_ascii("Plain text, 100%!\n\tindented"), None);
        assert_eq!(first_character_beyond_ascii("a\r\nb\u{1}"), None);
        assert_eq!(first_character_beyond_ascii("caf\u{e9}"), Some('\u{e9}'));
        assert_eq!(first_character_beyond_ascii("go \u{2192} there"), Some('\u{2192}'));
        assert_eq!(first_character_beyond_ascii("ok \u{1f600}"), Some('\u{1f600}'));
        assert_eq!(first_character_beyond_ascii(""), None);
    }

    #[test]
    fn control_characters_are_dropped_and_a_windows_line_ending_types_one_return() {
        assert_eq!(keysym_for_char('\u{0}'), None);
        assert_eq!(keysym_for_char('\u{7f}'), None);
        assert_eq!(keysym_for_char('\r'), None);
        assert_eq!(keysyms_for_text("a\r\nb"), vec![0x61, 0xff0d, 0x62]);
        assert!(keysyms_for_text("\u{1}\u{2}").is_empty());
    }
}
