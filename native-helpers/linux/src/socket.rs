//! The Unix socket one audio stream's frames are written to.
//!
//! The socket lives in the user's runtime directory (`$XDG_RUNTIME_DIR`, mode 0700, so no other account can reach it) and is also chmod 0600. It is removed when the stream ends.

use basil_helper_core::platform::StreamEndpoint;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;

pub struct SocketEndpoint {
    path: PathBuf,
    listener: UnixListener,
}

/// The private directory sockets are created in: the runtime directory when the session has one, otherwise a 0700 directory named for the user under the temp directory.
fn socket_directory() -> Result<PathBuf, String> {
    if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|p| p.is_dir()) {
        return Ok(runtime);
    }
    let fallback = std::env::temp_dir().join(format!("basil-helper-{}", unsafe { libc::geteuid() }));
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&fallback).map_err(|e| format!("could not create {}: {e}", fallback.display()))?;
    let mode = std::fs::metadata(&fallback).map_err(|e| e.to_string())?.permissions().mode() & 0o777;
    if mode != 0o700 {
        return Err(format!("{} exists but is not private (mode {mode:o})", fallback.display()));
    }
    Ok(fallback)
}

impl SocketEndpoint {
    pub fn create(stream_id: u32) -> Result<Self, String> {
        let path = socket_directory()?.join(format!("basil-helper-audio-{}-{}.sock", std::process::id(), stream_id));
        // A socket left by a crashed helper with the same pid is stale by definition.
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).map_err(|e| format!("could not create the audio socket {}: {e}", path.display()))?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).map_err(|e| format!("could not restrict the audio socket: {e}"))?;
        Ok(Self { path, listener })
    }
}

/// Removes the socket file when the stream's writer (or an endpoint that was never accepted) goes away.
struct SocketWriter {
    stream: UnixStream,
    path: PathBuf,
}

impl Write for SocketWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.stream.write(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.stream.flush()
    }
}

impl Drop for SocketWriter {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

impl StreamEndpoint for SocketEndpoint {
    fn address(&self) -> String {
        self.path.to_string_lossy().into_owned()
    }

    fn accept(self: Box<Self>) -> std::io::Result<Box<dyn Write + Send>> {
        let path = self.path.clone();
        match self.listener.accept() {
            Ok((stream, _)) => Ok(Box::new(SocketWriter { stream, path })),
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                Err(e)
            }
        }
    }

    fn canceller(&self) -> Box<dyn Fn() + Send + Sync> {
        let path = self.path.clone();
        Box::new(move || {
            // Connecting to our own socket makes the blocked `accept` return; the writer then sees the stop flag and exits.
            let _ = UnixStream::connect(&path);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn a_client_receives_what_the_writer_sends_and_the_socket_file_is_removed_afterwards() {
        let endpoint = SocketEndpoint::create(901).unwrap();
        let address = endpoint.address();
        let mode = std::fs::metadata(&address).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let server = std::thread::spawn(move || {
            let mut writer = Box::new(endpoint).accept().unwrap();
            writer.write_all(b"BSLA-test").unwrap();
        });
        let mut client = UnixStream::connect(&address).unwrap();
        let mut received = Vec::new();
        client.read_to_end(&mut received).unwrap();
        server.join().unwrap();
        assert_eq!(received, b"BSLA-test");
        assert!(!std::path::Path::new(&address).exists());
    }

    #[test]
    fn cancelling_a_pending_accept_returns_and_removes_the_socket() {
        let endpoint = SocketEndpoint::create(902).unwrap();
        let address = endpoint.address();
        let cancel = endpoint.canceller();
        let waiter = std::thread::spawn(move || Box::new(endpoint).accept().map(|_| ()));
        std::thread::sleep(std::time::Duration::from_millis(100));
        cancel();
        assert!(waiter.join().unwrap().is_ok());
        assert!(!std::path::Path::new(&address).exists());
    }
}
