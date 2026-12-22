//! The Basil native helper for Windows.
//!
//! The Electron host starts this as a child process and talks to it in line-delimited JSON-RPC on stdin and stdout (`basil-native-helper/v1`). It exits when the host closes stdin or the host process ends.

#[cfg(windows)]
mod apps;
#[cfg(windows)]
mod audio_capture;
#[cfg(windows)]
mod audio_sessions;
#[cfg(windows)]
mod capture;
#[cfg(windows)]
mod clipboard;
#[cfg(windows)]
mod hotkeys;
#[cfg(windows)]
mod pipe;
#[cfg(windows)]
mod platform;
#[cfg(windows)]
mod system;
#[cfg(windows)]
mod system_audio;
#[cfg(all(windows, test))]
mod live_system_audio_tests;
#[cfg(windows)]
mod text;
#[cfg(windows)]
mod util;
#[cfg(windows)]
mod vault;

#[cfg(not(windows))]
fn main() {
    eprintln!("basil-win-helper only runs on Windows");
    std::process::exit(1);
}

#[cfg(windows)]
fn exit_when_parent_exits(parent_pid: u32) {
    use windows::Win32::Foundation::WAIT_OBJECT_0;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE};
    std::thread::spawn(move || unsafe {
        // A parent that is already gone cannot be opened; that is also a reason to exit.
        match OpenProcess(PROCESS_SYNCHRONIZE, false, parent_pid) {
            Ok(handle) => {
                let owned = util::OwnedHandle(handle);
                if WaitForSingleObject(owned.0, INFINITE) == WAIT_OBJECT_0 {
                    std::process::exit(0);
                }
            }
            Err(_) => std::process::exit(0),
        }
    });
}

#[cfg(windows)]
fn main() {
    use basil_helper_core::events::LineWriter;
    use basil_helper_core::rpc::Router;
    use basil_helper_core::{argument_value, serve_stdio};
    use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};

    let args: Vec<String> = std::env::args().collect();
    if let Some(parent_pid) = argument_value(&args, "--parent-pid").and_then(|v| v.parse::<u32>().ok()) {
        exit_when_parent_exits(parent_pid);
    }
    // Window rectangles and captures must be in physical pixels on every monitor.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let _com = util::ComApartment::enter();
    let writer = LineWriter::stdout();
    let mut router = Router::new(Box::new(platform::WindowsPlatform::new()), writer.event_sink());
    serve_stdio(&mut router, &writer);
    text::finish_pending_restores();
}
