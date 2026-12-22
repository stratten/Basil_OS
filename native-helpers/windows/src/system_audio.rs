//! System-audio capture through WASAPI loopback: everything the default output device plays, or one program (and the programs it started) through the per-process loopback that Windows 11, and Windows 10 from build 20348, provide.
//!
//! Loopback delivers no packets while nothing is playing, so a quiet stretch is filled with silence; the host's timeline and the WAV backup then keep real time instead of closing up the gaps.

use crate::audio_capture::{sample_format, to_float, SampleFormat, BUFFER_DURATION, WAVE_FORMAT_EXTENSIBLE, WAVE_FORMAT_IEEE_FLOAT};
use crate::util::{unix_us, ComApartment, OwnedHandle};
use basil_helper_core::platform::{AudioInput, FailureSink, PcmChunk, PcmSink, SystemAudioTarget};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use windows::core::{implement, Interface, Result as WinResult};
use windows::Win32::Media::Audio::{
    eConsole, eRender, ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
    WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, IAgileObject, IAgileObject_Impl, BLOB, CLSCTX_ALL};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;

/// Quiet for this long means nothing is playing, and the gap is filled with silence.
const QUIET_AFTER_US: u64 = 60_000;
/// How long to wait for a wake-up before checking again.
const POLL_MS: u32 = 20;
/// How long a lost output device is waited for before the capture gives up.
const DEVICE_RETURN_TIMEOUT: Duration = Duration::from_secs(10);
const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(5);
const SETUP_TIMEOUT: Duration = Duration::from_secs(10);

const DEVICE_INVALIDATED: u32 = 0x8889_0004;
const RESOURCES_INVALIDATED: u32 = 0x8889_0026;
const SERVICE_NOT_RUNNING: u32 = 0x8889_0010;

/// The per-process loopback delivers whatever format it is asked for (it has no mix format of its own).
const PROCESS_LOOPBACK_RATE: u32 = 48_000;
const PROCESS_LOOPBACK_CHANNELS: u16 = 2;

pub struct SystemAudioCapture {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl AudioInput for SystemAudioCapture {}

impl Drop for SystemAudioCapture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// How much silence to deliver after `idle_us` without any audio, if any.
fn silence_to_fill(idle_us: u64) -> Option<u64> {
    (idle_us >= QUIET_AFTER_US).then_some(idle_us)
}

fn frames_for(duration_us: u64, rate: u32) -> usize {
    (duration_us * u64::from(rate) / 1_000_000) as usize
}

/// An initialized loopback stream, ready to start.
struct Loopback {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: Option<OwnedHandle>,
    channels: u16,
    rate: u32,
    format: SampleFormat,
    block_align: usize,
}

enum Ended {
    Stopped,
    /// The output device went away (it was unplugged or the default changed); a new one may be waiting.
    DeviceLost(String),
    Failed(String),
}

fn describe(context: &str, error: &windows::core::Error) -> String {
    format!("{context}: {error}")
}

fn is_device_loss(error: &windows::core::Error) -> bool {
    matches!(error.code().0 as u32, DEVICE_INVALIDATED | RESOURCES_INVALIDATED | SERVICE_NOT_RUNNING)
}

fn finish_setup(client: IAudioClient, event_driven: bool, channels: u16, rate: u32, format: SampleFormat, block_align: usize) -> Result<Loopback, String> {
    unsafe {
        let event = if event_driven {
            let event = OwnedHandle(CreateEventW(None, false, false, None).map_err(|e| describe("capture event", &e))?);
            client.SetEventHandle(event.0).map_err(|e| describe("capture event", &e))?;
            Some(event)
        } else {
            None
        };
        let capture: IAudioCaptureClient = client.GetService().map_err(|e| describe("capture service", &e))?;
        Ok(Loopback { client, capture, event, channels, rate, format, block_align })
    }
}

/// Loopback of the default output device, in the device's own mix format. Event callbacks on a loopback stream are not available on every Windows build, so a stream that refuses them is opened again without.
unsafe fn open_default_output() -> Result<Loopback, String> {
    let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| describe("audio enumerator", &e))?;
    let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).map_err(|e| describe("no default output device", &e))?;
    let mut last_error = String::new();
    for event_driven in [true, false] {
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(|e| describe("output activation", &e))?;
        let mix_format = client.GetMixFormat().map_err(|e| describe("output format", &e))?;
        let format = std::ptr::read_unaligned(mix_format);
        let extensible = if format.wFormatTag == WAVE_FORMAT_EXTENSIBLE { Some(std::ptr::read_unaligned(mix_format as *const WAVEFORMATEXTENSIBLE)) } else { None };
        let sample = match sample_format(&format, extensible.as_ref()) {
            Ok(sample) => sample,
            Err(message) => {
                CoTaskMemFree(Some(mix_format as *const _));
                return Err(message);
            }
        };
        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | if event_driven { AUDCLNT_STREAMFLAGS_EVENTCALLBACK } else { 0 };
        let initialized = client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_DURATION, 0, mix_format, None);
        CoTaskMemFree(Some(mix_format as *const _));
        match initialized {
            Ok(()) => return finish_setup(client, event_driven, format.nChannels, format.nSamplesPerSec, sample, usize::from(format.nBlockAlign)),
            Err(e) => last_error = describe("output loopback initialization", &e),
        }
    }
    Err(last_error)
}

/// Hands the result of `ActivateAudioInterfaceAsync` to the thread that is waiting for it. The handler is free-threaded (`IAgileObject`) because Windows calls it from one of its own threads.
#[implement(IActivateAudioInterfaceCompletionHandler, IAgileObject)]
struct ActivationDone {
    done: Sender<()>,
}

impl IAgileObject_Impl for ActivationDone_Impl {}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationDone_Impl {
    fn ActivateCompleted(&self, _operation: windows::core::Ref<'_, IActivateAudioInterfaceAsyncOperation>) -> WinResult<()> {
        let _ = self.done.send(());
        Ok(())
    }
}

/// A `VT_BLOB` variant that points at `params`. It must not be dropped (dropping clears the blob, which is not owned memory), so it is wrapped in `ManuallyDrop` by the caller.
unsafe fn blob_variant(params: &mut AUDIOCLIENT_ACTIVATION_PARAMS) -> PROPVARIANT {
    PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 { blob: BLOB { cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32, pBlobData: params as *mut _ as *mut u8 } },
            }),
        },
    }
}

/// `ERROR_INVALID_PARAMETER`, which `OpenProcess` reports for a process id that is not running. Windows itself accepts such an id for loopback and then captures nothing.
const ERROR_INVALID_PARAMETER: u32 = 87;

fn process_is_gone(pid: u32) -> bool {
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    match unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) } {
        Ok(handle) => {
            drop(OwnedHandle(handle));
            false
        }
        Err(e) => e.code() == windows::core::HRESULT::from_win32(ERROR_INVALID_PARAMETER),
    }
}

/// Loopback of one process and the processes it started.
unsafe fn open_process(pid: u32) -> Result<Loopback, String> {
    if process_is_gone(pid) {
        return Err("That program is no longer running.".to_string());
    }
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS { TargetProcessId: pid, ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE },
        },
    };
    let variant = std::mem::ManuallyDrop::new(blob_variant(&mut params));
    let (done_tx, done_rx) = channel::<()>();
    let handler: IActivateAudioInterfaceCompletionHandler = ActivationDone { done: done_tx }.into();
    let operation = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&*variant as *const PROPVARIANT), &handler).map_err(|e| {
        describe("This version of Windows cannot capture one program's audio (it needs Windows 11, or Windows 10 build 20348 or later). Choose all system audio instead", &e)
    })?;
    done_rx.recv_timeout(ACTIVATION_TIMEOUT).map_err(|_| "Windows did not answer the request to capture that program's audio".to_string())?;
    let mut result = windows::core::HRESULT(0);
    let mut activated: Option<windows::core::IUnknown> = None;
    operation.GetActivateResult(&mut result, &mut activated).map_err(|e| describe("program audio activation", &e))?;
    result.ok().map_err(|e| describe("That program's audio could not be captured (it may have just closed)", &e))?;
    let client: IAudioClient = activated.ok_or("Windows returned no audio client for that program")?.cast().map_err(|e| describe("program audio client", &e))?;
    let wave = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_IEEE_FLOAT,
        nChannels: PROCESS_LOOPBACK_CHANNELS,
        nSamplesPerSec: PROCESS_LOOPBACK_RATE,
        nAvgBytesPerSec: PROCESS_LOOPBACK_RATE * u32::from(PROCESS_LOOPBACK_CHANNELS) * 4,
        nBlockAlign: PROCESS_LOOPBACK_CHANNELS * 4,
        wBitsPerSample: 32,
        cbSize: 0,
    };
    let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_DURATION, 0, &wave, None).map_err(|e| describe("program audio initialization", &e))?;
    finish_setup(client, true, PROCESS_LOOPBACK_CHANNELS, PROCESS_LOOPBACK_RATE, SampleFormat::Float32, usize::from(PROCESS_LOOPBACK_CHANNELS) * 4)
}

/// Reads packets until asked to stop or the stream breaks.
unsafe fn pump(loopback: &Loopback, sink: &mut PcmSink, stop: &AtomicBool) -> Ended {
    if let Err(e) = loopback.client.Start() {
        return Ended::Failed(describe("capture start", &e));
    }
    let mut last_audio = Instant::now();
    let ended = (|| -> Ended {
        while !stop.load(Ordering::Relaxed) {
            match &loopback.event {
                Some(event) => {
                    let _ = WaitForSingleObject(event.0, POLL_MS);
                }
                None => std::thread::sleep(Duration::from_millis(u64::from(POLL_MS) / 2)),
            }
            let mut delivered = false;
            loop {
                let packet_frames = match loopback.capture.GetNextPacketSize() {
                    Ok(frames) => frames,
                    Err(e) if is_device_loss(&e) => return Ended::DeviceLost(describe("output device", &e)),
                    Err(e) => return Ended::Failed(describe("capture packet", &e)),
                };
                if packet_frames == 0 {
                    break;
                }
                let mut data = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                if let Err(e) = loopback.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None) {
                    return if is_device_loss(&e) { Ended::DeviceLost(describe("output device", &e)) } else { Ended::Failed(describe("capture buffer", &e)) };
                }
                let samples = if flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || data.is_null() {
                    vec![0.0f32; frames as usize * usize::from(loopback.channels)]
                } else {
                    to_float(std::slice::from_raw_parts(data, frames as usize * loopback.block_align), loopback.format)
                };
                if let Err(e) = loopback.capture.ReleaseBuffer(frames) {
                    return Ended::Failed(describe("capture release", &e));
                }
                sink(PcmChunk { samples, channels: loopback.channels, sample_rate_hz: loopback.rate, timestamp_us: unix_us() });
                delivered = true;
            }
            let now = Instant::now();
            if delivered {
                last_audio = now;
            } else if let Some(gap_us) = silence_to_fill(now.duration_since(last_audio).as_micros() as u64) {
                let frames = frames_for(gap_us, loopback.rate);
                sink(PcmChunk { samples: vec![0.0f32; frames * usize::from(loopback.channels)], channels: loopback.channels, sample_rate_hz: loopback.rate, timestamp_us: unix_us() });
                last_audio = now;
            }
        }
        Ended::Stopped
    })();
    let _ = loopback.client.Stop();
    ended
}

/// Runs the capture to its end: a program capture simply ends, while an all-output capture waits for a new output device when the old one goes away (headphones unplugged, default changed).
fn run(target: &SystemAudioTarget, mut sink: PcmSink, stop: &AtomicBool, ready: &std::sync::mpsc::SyncSender<Result<(), String>>) -> Result<(), String> {
    let open = || unsafe {
        match target {
            SystemAudioTarget::GlobalOutput => open_default_output(),
            SystemAudioTarget::Process { pid, .. } => open_process(*pid),
        }
    };
    let mut loopback = open()?;
    let _ = ready.try_send(Ok(()));
    loop {
        match unsafe { pump(&loopback, &mut sink, stop) } {
            Ended::Stopped => return Ok(()),
            Ended::Failed(message) => return Err(message),
            Ended::DeviceLost(message) => {
                if !matches!(target, SystemAudioTarget::GlobalOutput) {
                    return Err(message);
                }
                let gave_up = Instant::now() + DEVICE_RETURN_TIMEOUT;
                loopback = loop {
                    if stop.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    match open() {
                        Ok(reopened) => break reopened,
                        Err(reason) if Instant::now() >= gave_up => return Err(format!("{message}; no output device came back: {reason}")),
                        Err(_) => std::thread::sleep(Duration::from_millis(500)),
                    }
                };
            }
        }
    }
}

/// Starts capturing `target` into `sink`. Returns once capture is running or has failed, so an unavailable program or device is reported to the caller; a capture that dies later reports through `on_failure`.
pub fn open_system_audio(target: &SystemAudioTarget, sink: PcmSink, on_failure: FailureSink) -> Result<Box<dyn AudioInput>, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = sync_channel::<Result<(), String>>(1);
    let (thread_stop, thread_target) = (stop.clone(), target.clone());
    let thread = std::thread::Builder::new()
        .name("basil-wasapi-loopback".to_string())
        .spawn(move || {
            let _com = ComApartment::enter();
            if let Err(message) = run(&thread_target, sink, &thread_stop, &ready_tx) {
                if ready_tx.try_send(Err(message.clone())).is_err() && !thread_stop.load(Ordering::Relaxed) {
                    eprintln!("[basil-win-helper] system audio capture ended: {message}");
                    on_failure(message);
                }
            }
        })
        .map_err(|e| format!("could not start the capture thread: {e}"))?;
    match ready_rx.recv_timeout(SETUP_TIMEOUT) {
        Ok(Ok(())) => Ok(Box::new(SystemAudioCapture { stop, thread: Some(thread) })),
        Ok(Err(message)) => {
            let _ = thread.join();
            Err(message)
        }
        Err(_) => {
            stop.store(true, Ordering::Relaxed);
            Err("system audio capture did not start within 10 seconds".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quiet_stretch_is_filled_only_once_it_is_long_enough_to_mean_nothing_is_playing() {
        assert_eq!(silence_to_fill(0), None);
        assert_eq!(silence_to_fill(QUIET_AFTER_US - 1), None);
        assert_eq!(silence_to_fill(QUIET_AFTER_US), Some(QUIET_AFTER_US));
        assert_eq!(silence_to_fill(250_000), Some(250_000));
    }

    #[test]
    fn silence_is_sized_to_the_gap_at_the_devices_rate() {
        assert_eq!(frames_for(60_000, 48_000), 2_880);
        assert_eq!(frames_for(1_000_000, 44_100), 44_100);
        assert_eq!(frames_for(0, 48_000), 0);
    }

    #[test]
    fn only_the_device_going_away_counts_as_a_device_loss() {
        let lost = windows::core::Error::from_hresult(windows::core::HRESULT(DEVICE_INVALIDATED as i32));
        let other = windows::core::Error::from_hresult(windows::core::HRESULT(0x8007_0057u32 as i32));
        assert!(is_device_loss(&lost));
        assert!(!is_device_loss(&other));
    }

    #[test]
    fn the_target_cannot_be_a_process_that_does_not_exist() {
        // 0xFFFF_FFF0 is never a live process id; activation must fail with a message rather than panic or hang.
        let outcome = open_system_audio(&SystemAudioTarget::Process { pid: 0xFFFF_FFF0, name: "nothing".to_string() }, Box::new(|_| {}), Box::new(|_| {}));
        assert!(outcome.is_err());
    }
}
