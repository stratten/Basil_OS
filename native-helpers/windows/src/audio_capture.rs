//! Microphone capture through WASAPI in shared mode on the default capture device, and the device lists.

use crate::util::{unix_us, ComApartment, OwnedHandle};
use basil_helper_core::platform::{AudioDevice, AudioInput, PcmChunk, PcmSink};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::Arc;
use std::thread::JoinHandle;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::WAIT_OBJECT_0;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, EDataFlow, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
    AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, DEVICE_STATE_ACTIVE, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL, STGM_READ};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;

const WAVE_FORMAT_PCM: u16 = 1;
pub(crate) const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
pub(crate) const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
/// 200 ms in 100 ns units.
pub(crate) const BUFFER_DURATION: i64 = 2_000_000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum SampleFormat {
    Float32,
    Int16,
    Int32,
}

/// What the shared-mode mix format holds. WASAPI mixes to float32 in practice, but 16- and 32-bit integer formats are accepted rather than refused.
pub(crate) fn sample_format(format: &WAVEFORMATEX, extensible: Option<&WAVEFORMATEXTENSIBLE>) -> Result<SampleFormat, String> {
    let tag = match (format.wFormatTag, extensible) {
        (WAVE_FORMAT_EXTENSIBLE, Some(ext)) => {
            let sub = ext.SubFormat;
            if sub.data1 == u32::from(WAVE_FORMAT_IEEE_FLOAT) {
                WAVE_FORMAT_IEEE_FLOAT
            } else if sub.data1 == u32::from(WAVE_FORMAT_PCM) {
                WAVE_FORMAT_PCM
            } else {
                return Err(format!("unsupported audio sub-format {:08x}", sub.data1));
            }
        }
        (tag, _) => tag,
    };
    match (tag, format.wBitsPerSample) {
        (WAVE_FORMAT_IEEE_FLOAT, 32) => Ok(SampleFormat::Float32),
        (WAVE_FORMAT_PCM, 16) => Ok(SampleFormat::Int16),
        (WAVE_FORMAT_PCM, 32) => Ok(SampleFormat::Int32),
        (tag, bits) => Err(format!("unsupported audio format (tag {tag}, {bits} bits)")),
    }
}

pub(crate) fn to_float(bytes: &[u8], format: SampleFormat) -> Vec<f32> {
    match format {
        SampleFormat::Float32 => bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect(),
        SampleFormat::Int16 => bytes.chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).collect(),
        SampleFormat::Int32 => bytes.chunks_exact(4).map(|b| (i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64 / 2_147_483_648.0) as f32).collect(),
    }
}

pub struct WasapiCapture {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl AudioInput for WasapiCapture {}

impl Drop for WasapiCapture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Opens the default microphone. Returns once capture has started or failed, so a missing device is reported to the caller instead of lost on the thread.
pub fn open_default_microphone(sink: PcmSink, ended: Arc<AtomicBool>) -> Result<Box<dyn AudioInput>, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = sync_channel::<Result<(), String>>(1);
    let thread_stop = stop.clone();
    let thread = std::thread::Builder::new()
        .name("basil-wasapi-capture".to_string())
        .spawn(move || {
            let _com = ComApartment::enter();
            match unsafe { capture_loop(sink, &thread_stop, &ready_tx) } {
                Ok(()) => {}
                Err(message) => {
                    // If setup failed the caller is waiting for this; if capture died later, the stream must close.
                    let _ = ready_tx.try_send(Err(message.clone()));
                    eprintln!("[basil-win-helper] microphone capture ended: {message}");
                }
            }
            ended.store(true, Ordering::Relaxed);
        })
        .map_err(|e| format!("could not start the capture thread: {e}"))?;
    match ready_rx.recv_timeout(std::time::Duration::from_secs(10)) {
        Ok(Ok(())) => Ok(Box::new(WasapiCapture { stop, thread: Some(thread) })),
        Ok(Err(message)) => {
            let _ = thread.join();
            Err(message)
        }
        Err(_) => {
            stop.store(true, Ordering::Relaxed);
            Err("the microphone did not start within 10 seconds".to_string())
        }
    }
}

unsafe fn capture_loop(mut sink: PcmSink, stop: &AtomicBool, ready: &std::sync::mpsc::SyncSender<Result<(), String>>) -> Result<(), String> {
    let err = |context: &str, e: windows::core::Error| format!("{context}: {e}");
    let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| err("audio enumerator", e))?;
    let device = enumerator.GetDefaultAudioEndpoint(eCapture, eConsole).map_err(|e| err("no default microphone", e))?;
    let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(|e| err("microphone activation", e))?;
    let mix_format = client.GetMixFormat().map_err(|e| err("microphone format", e))?;
    let format = std::ptr::read_unaligned(mix_format);
    let extensible = if format.wFormatTag == WAVE_FORMAT_EXTENSIBLE { Some(std::ptr::read_unaligned(mix_format as *const WAVEFORMATEXTENSIBLE)) } else { None };
    let sample_format = match sample_format(&format, extensible.as_ref()) {
        Ok(f) => f,
        Err(m) => {
            CoTaskMemFree(Some(mix_format as *const _));
            return Err(m);
        }
    };
    let channels = format.nChannels;
    let rate = format.nSamplesPerSec;
    let block_align = usize::from(format.nBlockAlign);
    let initialized = client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, BUFFER_DURATION, 0, mix_format, None);
    CoTaskMemFree(Some(mix_format as *const _));
    initialized.map_err(|e| err("microphone initialization", e))?;
    let event = OwnedHandle(CreateEventW(None, false, false, None).map_err(|e| err("capture event", e))?);
    client.SetEventHandle(event.0).map_err(|e| err("capture event", e))?;
    let capture: IAudioCaptureClient = client.GetService().map_err(|e| err("capture service", e))?;
    client.Start().map_err(|e| err("microphone start", e))?;
    let _ = ready.try_send(Ok(()));

    let result = (|| -> Result<(), String> {
        while !stop.load(Ordering::Relaxed) {
            if WaitForSingleObject(event.0, 200) != WAIT_OBJECT_0 {
                continue;
            }
            loop {
                let packet_frames = capture.GetNextPacketSize().map_err(|e| err("capture packet", e))?;
                if packet_frames == 0 {
                    break;
                }
                let mut data = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).map_err(|e| err("capture buffer", e))?;
                let samples = if flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || data.is_null() {
                    vec![0.0f32; frames as usize * usize::from(channels)]
                } else {
                    to_float(std::slice::from_raw_parts(data, frames as usize * block_align), sample_format)
                };
                capture.ReleaseBuffer(frames).map_err(|e| err("capture release", e))?;
                sink(PcmChunk { samples, channels, sample_rate_hz: rate, timestamp_us: unix_us() });
            }
        }
        Ok(())
    })();
    let _ = client.Stop();
    result
}

fn device_name(device: &IMMDevice) -> String {
    unsafe {
        let Ok(store) = device.OpenPropertyStore(STGM_READ) else { return String::new() };
        let Ok(value) = store.GetValue(&PKEY_Device_FriendlyName) else { return String::new() };
        match PropVariantToStringAlloc(&value) {
            Ok(text) => {
                let name = text.to_string().unwrap_or_default();
                CoTaskMemFree(Some(text.0 as *const _));
                name
            }
            Err(_) => String::new(),
        }
    }
}

fn devices_for(enumerator: &IMMDeviceEnumerator, flow: EDataFlow) -> Vec<AudioDevice> {
    unsafe {
        let Ok(collection) = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) else { return Vec::new() };
        let count = collection.GetCount().unwrap_or(0);
        (0..count)
            .filter_map(|i| {
                let device = collection.Item(i).ok()?;
                let id = device.GetId().ok()?;
                let id_text = id.to_string().ok()?;
                CoTaskMemFree(Some(id.0 as *const _));
                Some(AudioDevice { id: id_text, name: device_name(&device) })
            })
            .collect()
    }
}

pub fn list_devices() -> (Vec<AudioDevice>, Vec<AudioDevice>) {
    let _com = ComApartment::enter();
    unsafe {
        let Ok(enumerator) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else { return (Vec::new(), Vec::new()) };
        (devices_for(&enumerator, eCapture), devices_for(&enumerator, eRender))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integer_samples_scale_to_the_float_range() {
        let int16: Vec<u8> = [i16::MAX, i16::MIN, 0].iter().flat_map(|s| s.to_le_bytes()).collect();
        let floats = to_float(&int16, SampleFormat::Int16);
        assert!((floats[0] - 0.99997).abs() < 1e-4);
        assert_eq!(floats[1], -1.0);
        assert_eq!(floats[2], 0.0);
        let int32: Vec<u8> = [i32::MIN, 0].iter().flat_map(|s| s.to_le_bytes()).collect();
        assert_eq!(to_float(&int32, SampleFormat::Int32), vec![-1.0, 0.0]);
        let float: Vec<u8> = [0.25f32, -0.5].iter().flat_map(|s| s.to_le_bytes()).collect();
        assert_eq!(to_float(&float, SampleFormat::Float32), vec![0.25, -0.5]);
        assert!(to_float(&[1, 2, 3], SampleFormat::Float32).is_empty());
    }
}
