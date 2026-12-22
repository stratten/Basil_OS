//! Which kind of graphical session the helper is running in, since Wayland and X11 offer completely different powers to a program.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayKind {
    Wayland,
    X11,
    /// No graphical session (a console, an SSH login, a build machine).
    None,
}

/// Decides from the three facts the session environment provides. `XDG_SESSION_TYPE` is trusted first, because an X11-only program is still given a `DISPLAY` under Wayland (XWayland), and treating that as an X11 session would show the user nothing useful: a Wayland session's X server only reports its own clients.
pub fn detect_from(session_type: Option<&str>, has_wayland_display: bool, has_x_display: bool) -> DisplayKind {
    match session_type.map(str::to_ascii_lowercase).as_deref() {
        Some("wayland") => return DisplayKind::Wayland,
        Some("x11") => return if has_x_display { DisplayKind::X11 } else { DisplayKind::None },
        _ => {}
    }
    if has_wayland_display {
        DisplayKind::Wayland
    } else if has_x_display {
        DisplayKind::X11
    } else {
        DisplayKind::None
    }
}

pub fn detect() -> DisplayKind {
    let present = |name: &str| std::env::var_os(name).map(|v| !v.is_empty()).unwrap_or(false);
    detect_from(std::env::var("XDG_SESSION_TYPE").ok().as_deref(), present("WAYLAND_DISPLAY"), present("DISPLAY"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_declared_session_type_wins_over_a_display_variable_xwayland_provides() {
        assert_eq!(detect_from(Some("wayland"), true, true), DisplayKind::Wayland);
        assert_eq!(detect_from(Some("Wayland"), false, true), DisplayKind::Wayland);
        assert_eq!(detect_from(Some("x11"), false, true), DisplayKind::X11);
    }

    #[test]
    fn an_x11_session_without_a_display_is_not_a_session() {
        assert_eq!(detect_from(Some("x11"), false, false), DisplayKind::None);
        assert_eq!(detect_from(Some("tty"), false, false), DisplayKind::None);
    }

    #[test]
    fn with_no_declared_type_the_display_variables_decide() {
        assert_eq!(detect_from(None, true, true), DisplayKind::Wayland);
        assert_eq!(detect_from(None, false, true), DisplayKind::X11);
        assert_eq!(detect_from(None, false, false), DisplayKind::None);
        assert_eq!(detect_from(Some(""), false, true), DisplayKind::X11);
    }
}
