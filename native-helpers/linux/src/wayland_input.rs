//! Typing text into whatever has keyboard focus on Wayland, through the RemoteDesktop portal.
//!
//! Wayland lets no program inject keys on its own, so Basil asks the desktop for a keyboard-only remote-control session. The desktop shows a consent dialog the first time. The session is created with `PersistMode::ExplicitlyRevoked`, and the restore token the desktop returns is kept in the credential vault, so later insertions start without a dialog until the user revokes access in the desktop's settings.
//!
//! The session is opened for one insertion and closed straight after, so the desktop's "remote control" indicator is only lit while Basil is typing. Characters are sent as keysyms, not as hardware key codes, so the result does not depend on the keyboard layout and nothing touches the clipboard. Setting the clipboard is not offered here: a Wayland program that is not focused cannot own the selection.

use crate::keysyms::keysyms_for_text;
use crate::runtime::{block_on, register_with_portal};
use crate::vault::SecretServiceVault;
use ashpd::desktop::remote_desktop::{DeviceType, KeyState, NotifyKeyboardKeysymOptions, RemoteDesktop, SelectDevicesOptions, StartOptions};
use ashpd::desktop::{CreateSessionOptions, PersistMode};
use std::time::Duration;
use tokio::time::timeout;

const TOKEN_NAMESPACE: &str = "com.basil.portalTokens";
const TOKEN_KEY: &str = "remote-desktop-keyboard";
/// Long enough for a person to read and answer the consent dialog.
const CONSENT_WAIT: Duration = Duration::from_secs(90);

async fn type_keysyms(keysyms: &[i32], restore_token: Option<String>) -> Result<Option<String>, String> {
    register_with_portal().await;
    let remote = RemoteDesktop::new().await.map_err(|e| format!("the RemoteDesktop portal is not available on this desktop: {e}"))?;
    let session = remote.create_session(CreateSessionOptions::default()).await.map_err(|e| format!("the desktop refused a remote-control session: {e}"))?;
    let select = SelectDevicesOptions::default().set_devices(DeviceType::KEYBOARD).set_persist_mode(PersistMode::ExplicitlyRevoked).set_restore_token(restore_token.as_deref());
    let outcome = async {
        remote.select_devices(&session, select).await.map_err(|e| format!("the keyboard could not be requested: {e}"))?.response().map_err(|e| format!("the keyboard request was refused: {e}"))?;
        let started = remote.start(&session, None, StartOptions::default()).await.map_err(|e| format!("the remote-control session did not start: {e}"))?;
        let devices = started.response().map_err(|e| format!("the user declined keyboard access, or the desktop did: {e}"))?;
        if !devices.devices().contains(DeviceType::KEYBOARD) {
            return Err("the desktop did not grant keyboard access".to_string());
        }
        for keysym in keysyms {
            remote.notify_keyboard_keysym(&session, *keysym, KeyState::Pressed, NotifyKeyboardKeysymOptions::default()).await.map_err(|e| format!("a key could not be sent: {e}"))?;
            remote.notify_keyboard_keysym(&session, *keysym, KeyState::Released, NotifyKeyboardKeysymOptions::default()).await.map_err(|e| format!("a key could not be sent: {e}"))?;
        }
        Ok(devices.restore_token().map(str::to_string))
    }
    .await;
    let _ = session.close().await;
    outcome
}

/// Types `text` into the focused window. On success returns the method name the host reports; on failure returns the reason, which the platform logs.
pub fn insert_text(vault: &SecretServiceVault, text: &str) -> Result<&'static str, String> {
    let keysyms = keysyms_for_text(text);
    if keysyms.is_empty() {
        return Err("there was nothing typeable in the text".to_string());
    }
    let stored = vault.get(TOKEN_NAMESPACE, TOKEN_KEY).ok().flatten();
    let result = block_on(async { timeout(CONSENT_WAIT, type_keysyms(&keysyms, stored.clone())).await.unwrap_or_else(|_| Err("timed out waiting for the keyboard consent dialog".to_string())) })?;
    if let Some(token) = result {
        if stored.as_deref() != Some(token.as_str()) {
            if let Err(e) = vault.set(TOKEN_NAMESPACE, TOKEN_KEY, &token) {
                eprintln!("[basil-linux-helper] could not remember the keyboard consent, so it will be asked again next time: {e}");
            }
        }
    }
    Ok("remote_desktop_keysyms")
}
