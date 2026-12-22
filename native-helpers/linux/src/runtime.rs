//! The one asynchronous runtime the D-Bus based features (the credential vault, the shortcuts portal, sleep inhibition) share.
//!
//! The JSON-RPC router is synchronous, so each feature drives its async calls to completion with `block_on` from the router thread. The runtime's own worker threads keep D-Bus connections serviced between calls.

use std::future::Future;
use std::sync::OnceLock;
use tokio::runtime::{Builder, Runtime};

static RUNTIME: OnceLock<Runtime> = OnceLock::new();

pub fn runtime() -> &'static Runtime {
    RUNTIME.get_or_init(|| Builder::new_multi_thread().worker_threads(2).thread_name("basil-dbus").enable_all().build().expect("the tokio runtime could not start"))
}

/// Runs `future` to completion from a non-async thread. Must not be called from inside the runtime.
pub fn block_on<F: Future>(future: F) -> F::Output {
    runtime().block_on(future)
}

/// The application id Basil registers with the desktop portals, matching the packaged app.
pub const PORTAL_APP_ID: &str = "com.stratten.basil";

static PORTAL_REGISTRATION: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();

/// Tells the portals which application this process is (a program that is not sandboxed has no id of its own), once. Failure is logged and not fatal: portals still answer an unregistered caller.
pub async fn register_with_portal() {
    PORTAL_REGISTRATION
        .get_or_init(|| async {
            if let Ok(app_id) = ashpd::AppID::try_from(PORTAL_APP_ID) {
                if let Err(e) = ashpd::register_host_app(app_id).await {
                    eprintln!("[basil-linux-helper] could not register with the portal as {PORTAL_APP_ID}: {e}");
                }
            }
        })
        .await;
}
