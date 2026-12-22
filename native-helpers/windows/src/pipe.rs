//! The Named Pipe the host connects to for one audio stream.
//!
//! The pipe is private to the current user (an explicit DACL, because the default one lets other accounts read it), accepts only local clients, and refuses a second server so another process cannot squat the name.

use crate::util::{pcwstr, wide, OwnedHandle};
use basil_helper_core::platform::StreamEndpoint;
use std::io::Write;
use windows::core::w;
use windows::Win32::Foundation::{GetLastError, LocalFree, ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE, HLOCAL, INVALID_HANDLE_VALUE};
use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FlushFileBuffers, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_SHARE_NONE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
};
use windows::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT};

/// Owner and SYSTEM only; the DACL is protected so nothing inherits access.
const PIPE_SDDL: windows::core::PCWSTR = w!("D:P(A;;GA;;;OW)(A;;GA;;;SY)");

pub struct PipeEndpoint {
    path: String,
    handle: OwnedHandle,
}

impl PipeEndpoint {
    pub fn create(stream_id: u32) -> Result<Self, String> {
        let path = format!(r"\\.\pipe\basil-helper-audio-{}-{stream_id}", std::process::id());
        let wide_path = wide(&path);
        unsafe {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            ConvertStringSecurityDescriptorToSecurityDescriptorW(PIPE_SDDL, SDDL_REVISION_1, &mut descriptor, None)
                .map_err(|e| format!("could not build the pipe security descriptor: {e}"))?;
            let attributes = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: descriptor.0, bInheritHandle: false.into() };
            let handle = CreateNamedPipeW(
                pcwstr(&wide_path),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                256 * 1024,
                4096,
                0,
                Some(&attributes),
            );
            let _ = LocalFree(Some(HLOCAL(descriptor.0)));
            if handle == INVALID_HANDLE_VALUE {
                return Err(format!("could not create the audio pipe: {}", windows::core::Error::from_thread()));
            }
            Ok(Self { path, handle: OwnedHandle(handle) })
        }
    }
}

struct PipeWriter {
    handle: OwnedHandle,
}

impl Write for PipeWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let mut written = 0u32;
        unsafe { WriteFile(self.handle.0, Some(buf), Some(&mut written), None) }.map_err(|e| std::io::Error::other(e.to_string()))?;
        Ok(written as usize)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for PipeWriter {
    fn drop(&mut self) {
        unsafe {
            let _ = FlushFileBuffers(self.handle.0);
            let _ = DisconnectNamedPipe(self.handle.0);
        }
    }
}

impl StreamEndpoint for PipeEndpoint {
    fn address(&self) -> String {
        self.path.clone()
    }

    fn accept(self: Box<Self>) -> std::io::Result<Box<dyn Write + Send>> {
        let connected = unsafe { ConnectNamedPipe(self.handle.0, None) };
        // A client that connected between CreateNamedPipe and ConnectNamedPipe is reported as an error that means success.
        if let Err(error) = connected {
            if unsafe { GetLastError() } != ERROR_PIPE_CONNECTED && error.code() != ERROR_PIPE_CONNECTED.to_hresult() {
                return Err(std::io::Error::other(error.to_string()));
            }
        }
        let PipeEndpoint { handle, .. } = *self;
        Ok(Box::new(PipeWriter { handle }))
    }

    fn canceller(&self) -> Box<dyn Fn() + Send + Sync> {
        let path = self.path.clone();
        Box::new(move || {
            // Connecting a client is what makes a blocked ConnectNamedPipe return.
            let wide_path = wide(&path);
            unsafe {
                if let Ok(client) = CreateFileW(pcwstr(&wide_path), GENERIC_READ.0 | GENERIC_WRITE.0, FILE_SHARE_NONE, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None) {
                    drop(OwnedHandle(client));
                }
            }
        })
    }
}
