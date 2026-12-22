//! Keeping the machine awake while Basil records, through the freedesktop Inhibit portal.
//!
//! The portal works the same on GNOME, KDE and the rest, and it needs no special permission, unlike a direct logind lock (which polkit refuses to a program that was not started from the login session itself). The inhibition lasts until its request is closed, which is also what happens if the helper dies.

use crate::runtime::{block_on, register_with_portal};
use ashpd::desktop::inhibit::{InhibitFlags, InhibitOptions, InhibitProxy};
use ashpd::desktop::Request;
use std::collections::HashMap;

pub struct SleepInhibitors {
    held: HashMap<String, Request<()>>,
    next: u32,
}

async fn take_lock(reason: &str) -> Result<Request<()>, String> {
    register_with_portal().await;
    let proxy = InhibitProxy::new().await.map_err(|e| format!("the Inhibit portal is not available: {e}"))?;
    proxy.inhibit(None, InhibitFlags::SUSPEND | InhibitFlags::IDLE, InhibitOptions::default().set_reason(reason)).await.map_err(|e| format!("the desktop refused to stay awake: {e}"))
}

impl SleepInhibitors {
    pub fn new() -> Self {
        Self { held: HashMap::new(), next: 1 }
    }

    /// Takes an inhibition and returns its id, or an empty id (with the reason on stderr) when the portal is not there.
    pub fn acquire(&mut self, reason: &str) -> String {
        match block_on(take_lock(reason)) {
            Ok(request) => {
                let id = format!("linux-sleep-{}", self.next);
                self.next += 1;
                self.held.insert(id.clone(), request);
                id
            }
            Err(message) => {
                eprintln!("[basil-linux-helper] could not prevent sleep: {message}");
                String::new()
            }
        }
    }

    /// Releases one inhibition, or all of them when `id` is `None`.
    pub fn release(&mut self, id: Option<&str>) {
        let released: Vec<Request<()>> = match id {
            Some(id) => self.held.remove(id).into_iter().collect(),
            None => self.held.drain().map(|(_, request)| request).collect(),
        };
        for request in released {
            if let Err(e) = block_on(request.close()) {
                eprintln!("[basil-linux-helper] could not release a sleep inhibition: {e}");
            }
        }
    }

    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.held.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_inhibition_is_taken_and_released_by_id_or_all_at_once() {
        // A build machine has no desktop session, so there is no portal to ask.
        if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
            eprintln!("skipped: no D-Bus session bus");
            return;
        }
        let mut inhibitors = SleepInhibitors::new();
        let first = inhibitors.acquire("Basil test one");
        let second = inhibitors.acquire("Basil test two");
        assert!(!first.is_empty() && !second.is_empty(), "the Inhibit portal should grant an inhibition");
        assert_eq!(inhibitors.count(), 2);
        inhibitors.release(Some(&first));
        assert_eq!(inhibitors.count(), 1);
        inhibitors.release(Some("no-such-id"));
        assert_eq!(inhibitors.count(), 1);
        inhibitors.release(None);
        assert_eq!(inhibitors.count(), 0);
    }
}
