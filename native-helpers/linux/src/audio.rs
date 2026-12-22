//! Microphone capture and device listing through PipeWire (which also serves PulseAudio clients on current distributions).
//!
//! PipeWire objects are tied to the thread that made them, so each capture runs its own main loop on its own thread and is stopped by a message to that loop.

use basil_helper_core::platform::{AudioDevice, AudioInput, PcmChunk, PcmSink};
use pipewire as pw;
use pw::properties::properties;
use pw::spa;
use pw::spa::param::format::{MediaSubtype, MediaType};
use pw::spa::param::format_utils;
use pw::spa::pod::Pod;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How long to wait for the PipeWire daemon before concluding it is not running.
const SETUP_TIMEOUT: Duration = Duration::from_secs(5);
const LISTING_TIMEOUT: Duration = Duration::from_secs(3);

pub(crate) fn unix_us() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros() as u64).unwrap_or(0)
}

struct CaptureState {
    format: spa::param::audio::AudioInfoRaw,
    sink: PcmSink,
}

/// Remembers the audio format PipeWire settled on when it announces one.
pub(crate) fn track_format(id: u32, param: Option<&Pod>, format: &mut spa::param::audio::AudioInfoRaw) {
    let Some(param) = param else { return };
    if id != pw::spa::param::ParamType::Format.as_raw() {
        return;
    }
    let Ok((media_type, media_subtype)) = format_utils::parse_format(param) else { return };
    if media_type != MediaType::Audio || media_subtype != MediaSubtype::Raw {
        return;
    }
    let _ = format.parse(param);
}

/// The next block of float samples a capture stream has ready, in the format `track_format` recorded, or `None` when there is nothing usable.
pub(crate) fn read_chunk(stream: &pw::stream::Stream, format: &spa::param::audio::AudioInfoRaw) -> Option<PcmChunk> {
    let mut buffer = stream.dequeue_buffer()?;
    let data = buffer.datas_mut().first_mut()?;
    let channels = format.channels().max(1) as u16;
    let rate = format.rate();
    let valid_bytes = data.chunk().size() as usize;
    let offset = data.chunk().offset() as usize;
    let bytes = data.data()?;
    let end = (offset + valid_bytes).min(bytes.len());
    if rate == 0 || end <= offset {
        return None;
    }
    let samples: Vec<f32> = bytes[offset..end].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    if samples.is_empty() {
        return None;
    }
    Some(PcmChunk { samples, channels, sample_rate_hz: rate, timestamp_us: unix_us() })
}

/// The serialized format request both captures send: float samples at the graph's own rate and channel count, left for the helper to downmix and resample.
pub(crate) fn float_format_request() -> Result<Vec<u8>, String> {
    let mut audio_info = spa::param::audio::AudioInfoRaw::new();
    audio_info.set_format(spa::param::audio::AudioFormat::F32LE);
    let object = pw::spa::pod::Object { type_: pw::spa::utils::SpaTypes::ObjectParamFormat.as_raw(), id: pw::spa::param::ParamType::EnumFormat.as_raw(), properties: audio_info.into() };
    Ok(pw::spa::pod::serialize::PodSerializer::serialize(std::io::Cursor::new(Vec::new()), &pw::spa::pod::Value::Object(object)).map_err(|e| format!("PipeWire format: {e:?}"))?.0.into_inner())
}

pub struct PipewireCapture {
    quit: Option<pw::channel::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl AudioInput for PipewireCapture {}

impl Drop for PipewireCapture {
    fn drop(&mut self) {
        if let Some(quit) = self.quit.take() {
            let _ = quit.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run_capture(sink: PcmSink, ended: Arc<AtomicBool>, quit_rx: pw::channel::Receiver<()>, ready: std::sync::mpsc::SyncSender<Result<(), String>>) {
    pw::init();
    let result = (|| -> Result<(), String> {
        let mainloop = pw::main_loop::MainLoopRc::new(None).map_err(|e| format!("PipeWire main loop: {e}"))?;
        let context = pw::context::ContextRc::new(&mainloop, None).map_err(|e| format!("PipeWire context: {e}"))?;
        let core = context.connect_rc(None).map_err(|e| format!("could not connect to PipeWire (is it running?): {e}"))?;
        let stream = pw::stream::StreamBox::new(
            &core,
            "Basil microphone",
            properties! {
                *pw::keys::MEDIA_TYPE => "Audio",
                *pw::keys::MEDIA_CATEGORY => "Capture",
                *pw::keys::MEDIA_ROLE => "Production",
                *pw::keys::APP_NAME => "Basil",
            },
        )
        .map_err(|e| format!("PipeWire stream: {e}"))?;

        let ended_on_error = ended.clone();
        let quit_on_error = mainloop.clone();
        let _listener = stream
            .add_local_listener_with_user_data(CaptureState { format: Default::default(), sink })
            .state_changed(move |_, _, _, new| {
                if let pw::stream::StreamState::Error(message) = new {
                    eprintln!("[basil-linux-helper] microphone stream failed: {message}");
                    ended_on_error.store(true, Ordering::SeqCst);
                    quit_on_error.quit();
                }
            })
            .param_changed(|_, state, id, param| track_format(id, param, &mut state.format))
            .process(|stream, state| {
                if let Some(chunk) = read_chunk(stream, &state.format) {
                    (state.sink)(chunk);
                }
            })
            .register()
            .map_err(|e| format!("PipeWire listener: {e}"))?;

        let values = float_format_request()?;
        let mut params = [Pod::from_bytes(&values).ok_or_else(|| "PipeWire format could not be built".to_string())?];
        stream
            .connect(spa::utils::Direction::Input, None, pw::stream::StreamFlags::AUTOCONNECT | pw::stream::StreamFlags::MAP_BUFFERS | pw::stream::StreamFlags::RT_PROCESS, &mut params)
            .map_err(|e| format!("could not start the microphone stream: {e}"))?;

        let loop_to_quit = mainloop.clone();
        let _quit = quit_rx.attach(mainloop.loop_(), move |_| loop_to_quit.quit());
        let _ = ready.send(Ok(()));
        mainloop.run();
        Ok(())
    })();
    if let Err(message) = result {
        let _ = ready.send(Err(message));
    }
    // Whether it was asked to stop or died, nothing is capturing any more.
    ended.store(true, Ordering::SeqCst);
}

pub fn open_default_microphone(sink: PcmSink, ended: Arc<AtomicBool>) -> Result<Box<dyn AudioInput>, String> {
    let (quit_tx, quit_rx) = pw::channel::channel::<()>();
    let (ready_tx, ready_rx) = sync_channel::<Result<(), String>>(1);
    let ended_for_thread = ended.clone();
    let thread = std::thread::Builder::new()
        .name("basil-pipewire-capture".to_string())
        .spawn(move || run_capture(sink, ended_for_thread, quit_rx, ready_tx))
        .map_err(|e| format!("could not start the capture thread: {e}"))?;
    match ready_rx.recv_timeout(SETUP_TIMEOUT) {
        Ok(Ok(())) => Ok(Box::new(PipewireCapture { quit: Some(quit_tx), thread: Some(thread) })),
        Ok(Err(message)) => {
            let _ = thread.join();
            Err(message)
        }
        Err(_) => {
            let _ = quit_tx.send(());
            Err("PipeWire did not answer in time".to_string())
        }
    }
}

/// Audio sources and sinks from the PipeWire registry, as (inputs, outputs). Monitor streams and virtual internals are not listed.
pub fn list_devices() -> (Vec<AudioDevice>, Vec<AudioDevice>) {
    pw::init();
    let mut inputs = Vec::new();
    let mut outputs = Vec::new();
    let found = std::rc::Rc::new(std::cell::RefCell::new(Vec::<(String, String, String)>::new()));
    let listing = (|| -> Result<(), String> {
        let mainloop = pw::main_loop::MainLoopRc::new(None).map_err(|e| e.to_string())?;
        let context = pw::context::ContextRc::new(&mainloop, None).map_err(|e| e.to_string())?;
        let core = context.connect_rc(None).map_err(|e| e.to_string())?;
        let registry = core.get_registry_rc().map_err(|e| e.to_string())?;
        let done = std::rc::Rc::new(std::cell::Cell::new(false));
        let pending = core.sync(0).map_err(|e| e.to_string())?;
        let done_flag = done.clone();
        let quit_loop = mainloop.clone();
        let _core_listener = core
            .add_listener_local()
            .done(move |id, seq| {
                if id == pw::core::PW_ID_CORE && seq == pending {
                    done_flag.set(true);
                    quit_loop.quit();
                }
            })
            .register();
        let collected = found.clone();
        let _registry_listener = registry
            .add_listener_local()
            .global(move |global| {
                if global.type_ != pw::types::ObjectType::Node {
                    return;
                }
                let Some(props) = global.props else { return };
                let Some(class) = props.get("media.class") else { return };
                if class != "Audio/Source" && class != "Audio/Sink" {
                    return;
                }
                let name = props.get("node.description").or_else(|| props.get("node.nick")).or_else(|| props.get("node.name")).unwrap_or("Audio device");
                let id = props.get("node.name").map(str::to_string).unwrap_or_else(|| global.id.to_string());
                collected.borrow_mut().push((class.to_string(), id, name.to_string()));
            })
            .register();
        let timeout_loop = mainloop.clone();
        let timer = mainloop.loop_().add_timer(move |_| timeout_loop.quit());
        let _ = timer.update_timer(Some(LISTING_TIMEOUT), None);
        mainloop.run();
        Ok(())
    })();
    if let Err(message) = listing {
        eprintln!("[basil-linux-helper] could not list audio devices: {message}");
    }
    for (class, id, name) in found.borrow().iter() {
        let device = AudioDevice { id: id.clone(), name: name.clone() };
        if class == "Audio/Source" {
            inputs.push(device);
        } else {
            outputs.push(device);
        }
    }
    (inputs, outputs)
}
