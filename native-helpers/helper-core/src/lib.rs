//! The platform-neutral half of the Windows and Linux native helpers.
//!
//! A helper is a child process of the Electron host that speaks line-delimited JSON-RPC 2.0 on stdin and stdout (`basil-native-helper/v1`). This crate owns the protocol, the hotkey matching, the audio framing and the image encoding, so each platform crate only implements `platform::Platform` against its own operating system.

pub mod audio_processes;
pub mod audio_stream;
pub mod events;
pub mod file_vault;
pub mod hotkey_engine;
pub mod imaging;
pub mod key_feed;
pub mod keymap;
pub mod platform;
pub mod resample;
pub mod rpc;
pub mod wav_backup;

#[cfg(test)]
mod rpc_tests;

pub use basil_hotkey_fsm::ModifierKey;
use events::LineWriter;
use rpc::Router;
use std::io::BufRead;

/// Reads requests from stdin until it closes, answering each on `writer`. Returns when the host closes the pipe.
pub fn serve_stdio(router: &mut Router, writer: &LineWriter) {
    let stdin = std::io::stdin();
    for line in stdin.lock().lines().map_while(Result::ok) {
        if let Some(response) = router.handle_line(&line) {
            writer.write_line(&response);
        }
    }
    router.shutdown();
}

/// The value of a `--name value` command-line pair.
pub fn argument_value(args: &[String], name: &str) -> Option<String> {
    let index = args.iter().position(|arg| arg == name)?;
    args.get(index + 1).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argument_value_reads_the_parent_pid_pair() {
        let args: Vec<String> = ["helper", "--protocol", "basil-native-helper/v1", "--parent-pid", "4242"].iter().map(|s| s.to_string()).collect();
        assert_eq!(argument_value(&args, "--parent-pid").as_deref(), Some("4242"));
        assert_eq!(argument_value(&args, "--missing"), None);
        assert_eq!(argument_value(&["--parent-pid".to_string()], "--parent-pid"), None);
    }
}
