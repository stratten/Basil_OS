//! The Basil native helper for Linux.
//!
//! The Electron host starts this as a child process and talks to it in line-delimited JSON-RPC on stdin and stdout (`basil-native-helper/v1`). It exits when the host closes stdin or the host process ends.

mod apps;
mod atspi_tree;
mod audio;
mod audio_programs;
mod hotkeys;
mod keysyms;
mod mixer;
mod platform;
mod process;
mod runtime;
mod session;
mod shortcut_prefs;
mod sleep;
mod socket;
mod system_audio;
mod vault;
mod wayland;
mod wayland_input;
mod wayland_screen;
mod x11;

use basil_helper_core::events::LineWriter;
use basil_helper_core::rpc::Router;
use basil_helper_core::{argument_value, serve_stdio};

/// Asks the kernel to deliver SIGTERM when the parent dies, and also watches for it from a thread, because the death signal only fires if the parent thread that spawned us exits and a reparented process would otherwise linger.
fn exit_when_parent_exits(parent_pid: i32) {
    unsafe {
        libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
    }
    std::thread::spawn(move || loop {
        if unsafe { libc::getppid() } != parent_pid {
            std::process::exit(0);
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    });
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(parent_pid) = argument_value(&args, "--parent-pid").and_then(|v| v.parse::<i32>().ok()) {
        exit_when_parent_exits(parent_pid);
    }
    let writer = LineWriter::stdout();
    let mut router = Router::new(Box::new(platform::LinuxPlatform::new()), writer.event_sink());
    serve_stdio(&mut router, &writer);
}
