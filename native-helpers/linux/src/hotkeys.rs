//! Global hotkeys through the freedesktop GlobalShortcuts portal.
//!
//! Wayland does not let a program watch the keyboard, so Basil asks the desktop to own each shortcut and to report when it goes down and up. The desktop may show a dialog the first time, and the user can change the keys there, so what is registered is a preferred trigger, not a guarantee.
//!
//! Limits that follow from this and are stated to the host instead of hidden: a binding that is a double-press of a lone modifier key cannot be expressed to the portal and is not registered; and the "record a new shortcut" flow cannot see arbitrary keys.

use crate::runtime::{register_with_portal, runtime};
use ashpd::desktop::global_shortcuts::{BindShortcutsOptions, GlobalShortcuts, NewShortcut};
use ashpd::desktop::{CreateSessionOptions, Session};
use basil_helper_core::hotkey_engine::{BindingSpec, HotkeyEngine};
use basil_helper_core::keymap::mac_keycode_to_evdev;
use basil_helper_core::ModifierKey;
use futures_util::StreamExt;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use tokio::task::JoinHandle;

/// How long a configure call waits for the portal to accept the session before reporting that hotkeys are not active.
const SESSION_WAIT: Duration = Duration::from_secs(5);

/// How long registering shortcuts may go unanswered before the host is told the desktop is probably showing an approval dialog. A desktop that has already stored an answer replies in a fraction of this.
const CONSENT_NOTICE_DELAY: Duration = Duration::from_millis(1500);

fn unix_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// The X keysym name of the physical key a macOS key code names, as the shortcuts specification writes it.
fn key_name(mac_code: i32) -> Option<String> {
    let evdev = mac_keycode_to_evdev(mac_code)?;
    let letters_row = |first: u32, letters: &str| letters.chars().enumerate().find(|(i, _)| evdev == first + *i as u32).map(|(_, c)| c.to_string());
    let name = letters_row(16, "qwertyuiop")
        .or_else(|| letters_row(30, "asdfghjkl"))
        .or_else(|| letters_row(44, "zxcvbnm"))
        .or_else(|| letters_row(2, "1234567890"))
        .or_else(|| match evdev {
            59..=68 => Some(format!("F{}", evdev - 58)),
            87 => Some("F11".to_string()),
            88 => Some("F12".to_string()),
            _ => None,
        })
        .or_else(|| {
            let named = match evdev {
                1 => "Escape",
                12 => "minus",
                13 => "equal",
                14 => "BackSpace",
                15 => "Tab",
                26 => "bracketleft",
                27 => "bracketright",
                28 => "Return",
                39 => "semicolon",
                40 => "apostrophe",
                41 => "grave",
                43 => "backslash",
                51 => "comma",
                52 => "period",
                53 => "slash",
                57 => "space",
                103 => "Up",
                105 => "Left",
                106 => "Right",
                108 => "Down",
                _ => return None,
            };
            Some(named.to_string())
        })?;
    Some(name)
}

/// The preferred trigger for a binding: Command is Control on this platform and Control is the Super key, as everywhere outside macOS.
pub fn preferred_trigger(spec: &BindingSpec) -> Option<String> {
    let key = key_name(spec.key_code?)?;
    let mut parts: Vec<&str> = Vec::new();
    for modifier in &spec.modifiers {
        parts.push(match modifier {
            ModifierKey::Command => "CTRL",
            ModifierKey::Control => "LOGO",
            ModifierKey::Option => "ALT",
            ModifierKey::Shift => "SHIFT",
        });
    }
    // Stable order whatever order the set iterates in.
    parts.sort_by_key(|p| ["CTRL", "ALT", "SHIFT", "LOGO"].iter().position(|m| m == p));
    parts.push(&key);
    Some(parts.join("+"))
}

/// The id registered with the portal for a binding. GNOME keeps the trigger it stored the first time it saw a shortcut id and ignores a different preferred trigger for that id later, so a binding the user changes in Basil would silently keep its old keys. The trigger is therefore part of the id: a changed binding is a new shortcut that gets the new keys, and the old stored one is no longer bound by any session.
fn portal_shortcut_id(binding_id: &str, trigger: &str) -> String {
    format!("{binding_id}@{trigger}")
}

/// The Basil binding id inside an id made by `portal_shortcut_id`. Binding ids never contain `@`.
fn binding_id(portal_id: &str) -> &str {
    portal_id.split_once('@').map_or(portal_id, |(id, _)| id)
}

enum Status {
    SessionReady,
    Unavailable(String),
}

pub struct PortalHotkeys {
    commands: UnboundedSender<Vec<BindingSpec>>,
    last_sent: Vec<BindingSpec>,
}

async fn open_session(proxy: &GlobalShortcuts, bindings: &[BindingSpec], engine: &Arc<HotkeyEngine>) -> Result<(Session<GlobalShortcuts>, Vec<JoinHandle<()>>), String> {
    let session = proxy.create_session(CreateSessionOptions::default()).await.map_err(|e| format!("the shortcuts portal refused a session: {e}"))?;
    let shortcuts: Vec<NewShortcut> = bindings
        .iter()
        .filter(|spec| spec.double_press_modifier.is_none())
        .filter_map(|spec| preferred_trigger(spec).map(|trigger| NewShortcut::new(portal_shortcut_id(&spec.id, &trigger), format!("Basil: {}", spec.id.replace('_', " "))).preferred_trigger(trigger.as_str())))
        .collect();
    let mut listeners = Vec::new();
    let mut activated = proxy.receive_activated().await.map_err(|e| e.to_string())?;
    let mut deactivated = proxy.receive_deactivated().await.map_err(|e| e.to_string())?;
    let down_engine = engine.clone();
    listeners.push(tokio::spawn(async move {
        while let Some(event) = activated.next().await {
            down_engine.activate_binding(binding_id(event.shortcut_id()), unix_ms());
        }
    }));
    let up_engine = engine.clone();
    listeners.push(tokio::spawn(async move {
        while let Some(event) = deactivated.next().await {
            up_engine.deactivate_binding(binding_id(event.shortcut_id()), unix_ms());
        }
    }));
    if !shortcuts.is_empty() {
        // This is the call that may put a dialog in front of the user, so it is not waited on by `configure`. The desktop draws that dialog, often behind Basil's own windows, so when no answer has come after a moment the host is told to point the person at it.
        let waiting_on: Vec<String> = bindings.iter().filter(|spec| spec.double_press_modifier.is_none() && preferred_trigger(spec).is_some()).map(|spec| spec.id.clone()).collect();
        let request = proxy.bind_shortcuts(&session, &shortcuts, None, BindShortcutsOptions::default());
        tokio::pin!(request);
        let mut announced = false;
        let answer = tokio::select! {
            answer = &mut request => answer,
            _ = tokio::time::sleep(CONSENT_NOTICE_DELAY) => {
                engine.report_consent_pending(&waiting_on);
                announced = true;
                request.await
            }
        };
        let outcome = answer.map_err(|e| format!("the shortcuts could not be registered: {e}")).and_then(|bound| bound.response().map_err(|e| format!("the desktop declined the shortcuts: {e}")));
        if announced {
            engine.report_consent_resolved(outcome.is_ok());
        }
        outcome?;
    }
    Ok((session, listeners))
}

async fn serve(mut commands: tokio::sync::mpsc::UnboundedReceiver<Vec<BindingSpec>>, engine: Arc<HotkeyEngine>, status: SyncSender<Status>) {
    let proxy = match GlobalShortcuts::new().await {
        Ok(proxy) => proxy,
        Err(e) => {
            let _ = status.send(Status::Unavailable(format!("the GlobalShortcuts portal is not available on this desktop: {e}")));
            return;
        }
    };
    register_with_portal().await;
    let _ = status.send(Status::SessionReady);
    let mut current: Option<(Session<GlobalShortcuts>, Vec<JoinHandle<()>>)> = None;
    while let Some(bindings) = commands.recv().await {
        if let Some((session, listeners)) = current.take() {
            for listener in listeners {
                listener.abort();
            }
            let _ = session.close().await;
        }
        match open_session(&proxy, &bindings, &engine).await {
            Ok(opened) => current = Some(opened),
            Err(message) => eprintln!("[basil-linux-helper] {message}"),
        }
    }
}

impl PortalHotkeys {
    /// Starts the portal task and waits briefly for it to reach the portal. Returns an error naming the reason when the portal is not there.
    pub fn start(engine: Arc<HotkeyEngine>) -> Result<Self, String> {
        let (command_tx, command_rx) = unbounded_channel();
        let (status_tx, status_rx) = sync_channel(1);
        runtime().spawn(serve(command_rx, engine, status_tx));
        match status_rx.recv_timeout(SESSION_WAIT) {
            Ok(Status::SessionReady) => Ok(Self { commands: command_tx, last_sent: Vec::new() }),
            Ok(Status::Unavailable(reason)) => Err(reason),
            Err(_) => Err("the shortcuts portal did not answer in time".to_string()),
        }
    }

    /// Registers `bindings` with the desktop when they differ from what is already registered.
    pub fn update(&mut self, bindings: Vec<BindingSpec>) {
        if bindings != self.last_sent {
            self.last_sent = bindings.clone();
            let _ = self.commands.send(bindings);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn spec(key_code: i32, modifiers: &[ModifierKey]) -> BindingSpec {
        BindingSpec { id: "x".into(), key_code: Some(key_code), modifiers: modifiers.iter().copied().collect::<BTreeSet<_>>(), double_press_modifier: None, threshold_ms: 300 }
    }

    #[test]
    fn triggers_use_portal_modifier_names_in_a_fixed_order() {
        assert_eq!(preferred_trigger(&spec(0, &[ModifierKey::Shift, ModifierKey::Command])).as_deref(), Some("CTRL+SHIFT+a"));
        assert_eq!(preferred_trigger(&spec(49, &[ModifierKey::Option])).as_deref(), Some("ALT+space"));
        assert_eq!(preferred_trigger(&spec(122, &[])).as_deref(), Some("F1"));
        assert_eq!(preferred_trigger(&spec(18, &[ModifierKey::Control])).as_deref(), Some("LOGO+1"));
    }

    #[test]
    fn a_binding_without_a_key_or_with_an_unmapped_key_has_no_trigger() {
        let mut no_key = spec(0, &[]);
        no_key.key_code = None;
        assert_eq!(preferred_trigger(&no_key), None);
        assert_eq!(preferred_trigger(&spec(9999, &[])), None);
    }

    #[test]
    fn a_portal_id_carries_the_trigger_and_maps_back_to_the_binding() {
        let alt_space = portal_shortcut_id("agent_task", "ALT+space");
        let alt_shift_space = portal_shortcut_id("agent_task", "ALT+SHIFT+space");
        assert_ne!(alt_space, alt_shift_space);
        assert_eq!(binding_id(&alt_space), "agent_task");
        assert_eq!(binding_id(&alt_shift_space), "agent_task");
        assert_eq!(binding_id("home_board_toggle"), "home_board_toggle");
        assert_eq!(binding_id(&portal_shortcut_id("conversation_toggle", "F8")), "conversation_toggle");
    }
}
