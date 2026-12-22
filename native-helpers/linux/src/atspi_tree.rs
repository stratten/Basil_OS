//! The foreground application, the open windows, and the selected text, read from the desktop's accessibility bus (AT-SPI).
//!
//! Wayland hides other programs' windows from every client, but the accessibility bus is a separate, deliberate channel: toolkits publish each application's windows and text there for screen readers. Basil reads it the same way a screen reader would.
//!
//! What this can and cannot see follows from that. Only applications whose toolkit publishes to the bus appear (GTK and Qt do; Chromium and Electron apps do only when the desktop's accessibility is switched on). Window positions are not published, only sizes. Every call has a time budget because a hung application would otherwise stall the helper.

use crate::runtime::block_on;
use atspi::connection::AccessibilityConnection;
use atspi::proxy::accessible::{AccessibleProxy, ObjectRefExt};
use atspi::proxy::component::ComponentProxy;
use atspi::proxy::text::TextProxy;
use atspi::zbus::names::BusName;
use atspi::{CoordType, Interface, Role, State};
use std::time::{Duration, Instant};
use tokio::sync::OnceCell;
use tokio::time::timeout;

const CALL_BUDGET: Duration = Duration::from_millis(400);
const WALK_BUDGET: Duration = Duration::from_millis(2500);
const MAX_NODES: usize = 2500;

static CONNECTION: OnceCell<AccessibilityConnection> = OnceCell::const_new();

async fn connection() -> Result<&'static AccessibilityConnection, String> {
    CONNECTION.get_or_try_init(|| async { AccessibilityConnection::new().await.map_err(|e| format!("the accessibility bus is not available: {e}")) }).await
}

/// One top-level window an application has published.
#[derive(Debug, Clone, PartialEq)]
pub struct PublishedWindow {
    pub app_name: String,
    pub pid: u32,
    pub title: String,
    pub width: i32,
    pub height: i32,
    pub active: bool,
    pub showing: bool,
}

/// The window the user is working in.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Foreground {
    pub app_name: String,
    pub pid: u32,
    pub window_title: String,
}

async fn within<T>(future: impl std::future::Future<Output = Result<T, atspi::AtspiError>>) -> Option<T> {
    timeout(CALL_BUDGET, future).await.ok()?.ok()
}

async fn within_zbus<T>(future: impl std::future::Future<Output = Result<T, atspi::zbus::Error>>) -> Option<T> {
    timeout(CALL_BUDGET, future).await.ok()?.ok()
}

async fn process_id(conn: &atspi::zbus::Connection, bus_name: &str) -> u32 {
    let Ok(name) = BusName::try_from(bus_name.to_string()) else { return 0 };
    let Ok(proxy) = atspi::zbus::fdo::DBusProxy::new(conn).await else { return 0 };
    timeout(CALL_BUDGET, proxy.get_connection_unix_process_id(name)).await.ok().and_then(|r| r.ok()).unwrap_or(0)
}

async fn accessible<'a>(conn: &'a atspi::zbus::Connection, object: &'a atspi::ObjectRefOwned) -> Option<AccessibleProxy<'a>> {
    within(object.as_accessible_proxy(conn)).await
}

/// Every window of every application on the bus, in the order the registry lists applications.
async fn windows_of_all_applications() -> Result<Vec<PublishedWindow>, String> {
    let bus = connection().await?;
    let conn = bus.connection();
    let started = Instant::now();
    let root = bus.root_accessible_on_registry().await.map_err(|e| format!("the accessibility registry did not answer: {e}"))?;
    let applications = within_zbus(root.get_children()).await.unwrap_or_default();
    let mut windows = Vec::new();
    for application in applications {
        if started.elapsed() > WALK_BUDGET {
            break;
        }
        let Some(app) = accessible(conn, &application).await else { continue };
        let app_name = within_zbus(app.name()).await.unwrap_or_default();
        let pid = match application.name() {
            Some(name) => process_id(conn, name.as_str()).await,
            None => 0,
        };
        for child in within_zbus(app.get_children()).await.unwrap_or_default() {
            let Some(window) = accessible(conn, &child).await else { continue };
            let role = within_zbus(window.get_role()).await.unwrap_or(Role::Invalid);
            if !matches!(role, Role::Frame | Role::Window | Role::Dialog | Role::Alert | Role::FileChooser) {
                continue;
            }
            let state = within_zbus(window.get_state()).await.unwrap_or_default();
            let title = within_zbus(window.name()).await.unwrap_or_default();
            let (width, height) = window_size(conn, &child).await;
            windows.push(PublishedWindow { app_name: app_name.clone(), pid, title, width, height, active: state.contains(State::Active), showing: state.contains(State::Showing) });
        }
    }
    Ok(windows)
}

async fn window_size(conn: &atspi::zbus::Connection, window: &atspi::ObjectRefOwned) -> (i32, i32) {
    let Some(name) = window.name() else { return (0, 0) };
    let Ok(builder) = ComponentProxy::builder(conn).destination(BusName::from(name.clone())) else { return (0, 0) };
    let Ok(builder) = builder.path(window.path().clone()) else { return (0, 0) };
    let Ok(proxy) = builder.build().await else { return (0, 0) };
    within_zbus(proxy.get_extents(CoordType::Window)).await.map(|(_, _, w, h)| (w, h)).unwrap_or((0, 0))
}

pub fn list_windows() -> Vec<PublishedWindow> {
    match block_on(windows_of_all_applications()) {
        Ok(windows) => windows,
        Err(message) => {
            eprintln!("[basil-linux-helper] could not list windows: {message}");
            Vec::new()
        }
    }
}

/// The window an application has marked active, if any application publishes one.
pub fn foreground() -> Option<Foreground> {
    list_windows().into_iter().find(|w| w.active).map(|w| Foreground { app_name: w.app_name, pid: w.pid, window_title: w.title })
}

/// What `selected_text` found.
#[derive(Debug, PartialEq, Eq)]
pub enum Selection {
    Text { text: String, app_name: String, pid: u32 },
    /// The focused control is a password field, which Basil never reads.
    Refused,
    None,
}

async fn find_selection() -> Result<Selection, String> {
    let bus = connection().await?;
    let conn = bus.connection();
    let started = Instant::now();
    let root = bus.root_accessible_on_registry().await.map_err(|e| format!("the accessibility registry did not answer: {e}"))?;
    for application in within_zbus(root.get_children()).await.unwrap_or_default() {
        let Some(app) = accessible(conn, &application).await else { continue };
        let pid = match application.name() {
            Some(name) => process_id(conn, name.as_str()).await,
            None => 0,
        };
        let app_name = within_zbus(app.name()).await.unwrap_or_default();
        for child in within_zbus(app.get_children()).await.unwrap_or_default() {
            let Some(window) = accessible(conn, &child).await else { continue };
            let state = within_zbus(window.get_state()).await.unwrap_or_default();
            if !state.contains(State::Active) {
                continue;
            }
            return walk_for_selection(conn, child, app_name, pid, started).await;
        }
    }
    Ok(Selection::None)
}

/// Depth-first through the active window for the focused control, and reads its selection. A control that has a selection but is not marked focused is used only if no focused control has one.
async fn walk_for_selection(conn: &atspi::zbus::Connection, window: atspi::ObjectRefOwned, app_name: String, pid: u32, started: Instant) -> Result<Selection, String> {
    let mut stack = vec![window];
    let mut visited = 0usize;
    let mut fallback: Option<String> = None;
    while let Some(node) = stack.pop() {
        visited += 1;
        if visited > MAX_NODES || started.elapsed() > WALK_BUDGET {
            break;
        }
        let Some(proxy) = accessible(conn, &node).await else { continue };
        let interfaces = within_zbus(proxy.get_interfaces()).await.unwrap_or_default();
        if interfaces.contains(Interface::Text) {
            let state = within_zbus(proxy.get_state()).await.unwrap_or_default();
            let focused = state.contains(State::Focused);
            if focused && within_zbus(proxy.get_role()).await == Some(Role::PasswordText) {
                return Ok(Selection::Refused);
            }
            if let Some(text) = read_selection(conn, &node).await {
                if focused {
                    return Ok(Selection::Text { text, app_name, pid });
                }
                fallback.get_or_insert(text);
            }
        }
        let mut children = within_zbus(proxy.get_children()).await.unwrap_or_default();
        children.reverse();
        stack.extend(children);
    }
    Ok(match fallback {
        Some(text) => Selection::Text { text, app_name, pid },
        None => Selection::None,
    })
}

async fn read_selection(conn: &atspi::zbus::Connection, node: &atspi::ObjectRefOwned) -> Option<String> {
    let name = node.name()?;
    let builder = TextProxy::builder(conn).destination(BusName::from(name.clone())).ok()?.path(node.path().clone()).ok()?;
    let proxy = builder.build().await.ok()?;
    if within_zbus(proxy.get_n_selections()).await? < 1 {
        return None;
    }
    let (start, end) = within_zbus(proxy.get_selection(0)).await?;
    if end <= start {
        return None;
    }
    let text = within_zbus(proxy.get_text(start, end)).await?;
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

pub fn selected_text() -> Selection {
    match block_on(find_selection()) {
        Ok(selection) => selection,
        Err(message) => {
            eprintln!("[basil-linux-helper] could not read the selection: {message}");
            Selection::None
        }
    }
}
