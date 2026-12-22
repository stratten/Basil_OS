//! Notifications from the helper to the host, and the one writer that keeps them from interleaving with responses.

use serde_json::{json, Value};
use std::io::Write;
use std::sync::{Arc, Mutex};

/// Sends one JSON-RPC notification (`method` and `params`) to the host.
pub type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// Writes whole lines to one output, so a response and a notification from different threads never share a line.
#[derive(Clone)]
pub struct LineWriter {
    out: Arc<Mutex<Box<dyn Write + Send>>>,
}

impl LineWriter {
    pub fn new(out: Box<dyn Write + Send>) -> Self {
        Self { out: Arc::new(Mutex::new(out)) }
    }

    pub fn stdout() -> Self {
        Self::new(Box::new(std::io::stdout()))
    }

    pub fn write_line(&self, line: &str) {
        let mut out = self.out.lock().unwrap();
        let _ = out.write_all(line.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }

    pub fn event_sink(&self) -> EventSink {
        let writer = self.clone();
        Arc::new(move |method, params| {
            writer.write_line(&json!({ "jsonrpc": "2.0", "method": method, "params": params }).to_string());
        })
    }
}

/// An event sink that discards everything, for tests and for a router that has no host to tell.
pub fn null_sink() -> EventSink {
    Arc::new(|_, _| {})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone)]
    struct Shared(Arc<Mutex<Vec<u8>>>);
    impl Write for Shared {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn events_are_single_json_rpc_notification_lines() {
        let buffer = Arc::new(Mutex::new(Vec::new()));
        let writer = LineWriter::new(Box::new(Shared(buffer.clone())));
        (writer.event_sink())("event.hotkeys.triggered", json!({ "bindingId": "x", "text": "a\nb" }));
        let text = String::from_utf8(buffer.lock().unwrap().clone()).unwrap();
        assert_eq!(text.matches('\n').count(), 1);
        let parsed: Value = serde_json::from_str(text.trim()).unwrap();
        assert_eq!(parsed["method"], "event.hotkeys.triggered");
        assert!(parsed.get("id").is_none());
        assert_eq!(parsed["params"]["text"], "a\nb");
    }
}
