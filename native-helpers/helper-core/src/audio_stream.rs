//! Microphone streams to the host: capture, convert to mono at the requested rate, frame as BSLA, and write to the local endpoint the host connects to.

use crate::events::EventSink;
use crate::platform::{AudioInput, PcmChunk, Platform, SystemAudioTarget};
use crate::resample::{mix_to_mono, StreamResampler};
use crate::wav_backup::WavBackup;
use basil_hotkey_fsm::BinaryAudioFrame;
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// How long stopping a stream waits for its writer to finish before leaving it behind.
const WRITER_STOP_GRACE: Duration = Duration::from_millis(1_500);

/// Track number of the microphone in BSLA frames.
pub const MICROPHONE_TRACK: u8 = 0;
/// Track number of system audio in BSLA frames.
pub const SYSTEM_AUDIO_TRACK: u8 = 1;
/// Frames queued between capture and the writer. Beyond this the oldest audio is the host's problem, because dropping new audio here keeps capture from blocking.
const QUEUE_FRAMES: usize = 128;

pub struct StartedStream {
    pub stream_id: u32,
    pub address: String,
    pub microphone_active: bool,
}

/// A system-audio capture feeding a stream, and the WAV copy it keeps. Dropping it stops the capture first and only then closes the file, so the last audio is written before the header is finalized.
struct SystemCapture {
    input: Option<Box<dyn AudioInput>>,
    backup: Arc<Mutex<WavBackup>>,
}

impl Drop for SystemCapture {
    fn drop(&mut self) {
        self.input = None;
        if let Ok(mut backup) = self.backup.lock() {
            let _ = backup.finish();
        }
    }
}

struct ActiveStream {
    paused: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    cancel_accept: Box<dyn Fn() + Send + Sync>,
    input: Option<Box<dyn AudioInput>>,
    writer: Option<JoinHandle<()>>,
    sample_rate_hz: u32,
    queue: SyncSender<Vec<u8>>,
    system: Option<SystemCapture>,
}

/// What a started system-audio capture tells the host.
pub struct StartedSystemAudio {
    pub source_name: String,
    pub backup_file: String,
}

/// A file-name-safe label for a program: letters, digits, `-` and `_` kept, spaces turned into `_`, the rest dropped, at most 40 characters.
fn backup_base_name(name: &str) -> String {
    let cleaned: String = name.chars().filter_map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { Some(c) } else if c.is_whitespace() { Some('_') } else { None }).take(40).collect();
    if cleaned.is_empty() {
        "Process".to_string()
    } else {
        cleaned
    }
}

/// `<base>-<unix milliseconds>.wav` inside `directory`, with a counter added if that name is somehow taken.
fn backup_file_path(directory: &Path, base_name: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let first = directory.join(format!("{base_name}-{stamp}.wav"));
    if !first.exists() {
        return first;
    }
    (2..).map(|n| directory.join(format!("{base_name}-{stamp}-{n}.wav"))).find(|candidate| !candidate.exists()).unwrap_or(first)
}

pub struct StreamManager {
    next_stream_id: u32,
    streams: HashMap<u32, ActiveStream>,
}

impl Default for StreamManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Turns captured chunks into encoded BSLA frames. Separate from the threads so it can be tested directly.
pub struct FrameBuilder {
    stream_id: u32,
    track: u8,
    output_rate_hz: u32,
    resampler: Option<(u32, StreamResampler)>,
}

impl FrameBuilder {
    /// A builder for the microphone track.
    pub fn new(stream_id: u32, output_rate_hz: u32) -> Self {
        Self::for_track(stream_id, output_rate_hz, MICROPHONE_TRACK)
    }

    pub fn for_track(stream_id: u32, output_rate_hz: u32, track: u8) -> Self {
        Self { stream_id, track, output_rate_hz, resampler: None }
    }

    /// Mono samples at the stream's rate for this chunk, or `None` when the chunk produced no output samples yet.
    pub fn resample(&mut self, chunk: &PcmChunk) -> Option<Vec<f32>> {
        if chunk.samples.is_empty() || chunk.channels == 0 || chunk.sample_rate_hz == 0 {
            return None;
        }
        let mono = mix_to_mono(&chunk.samples, usize::from(chunk.channels));
        if self.resampler.as_ref().map(|(rate, _)| *rate) != Some(chunk.sample_rate_hz) {
            self.resampler = Some((chunk.sample_rate_hz, StreamResampler::new(chunk.sample_rate_hz, self.output_rate_hz)));
        }
        let samples = self.resampler.as_mut()?.1.push(&mono);
        if samples.is_empty() {
            None
        } else {
            Some(samples)
        }
    }

    /// The encoded frame for samples `resample` returned.
    pub fn encode(&self, timestamp_us: u64, samples: Vec<f32>) -> Vec<u8> {
        BinaryAudioFrame { stream_id: self.stream_id, track: self.track, channels: 1, sample_rate_hz: self.output_rate_hz, capture_timestamp_us: timestamp_us, samples }.encode()
    }

    /// Returns the encoded frame for this chunk, or `None` when the chunk produced no output samples yet.
    pub fn build(&mut self, chunk: &PcmChunk) -> Option<Vec<u8>> {
        let samples = self.resample(chunk)?;
        Some(self.encode(chunk.timestamp_us, samples))
    }
}

impl StreamManager {
    pub fn new() -> Self {
        Self { next_stream_id: 1, streams: HashMap::new() }
    }

    /// Starts a stream that carries the microphone.
    pub fn start(&mut self, platform: &dyn Platform, output_rate_hz: u32) -> Result<StartedStream, String> {
        self.start_with(platform, output_rate_hz, true)
    }

    /// Starts a stream. Without the microphone the stream carries nothing until system audio is attached to it, and the microphone is never opened (so no privacy indicator lights for a system-audio-only recording).
    pub fn start_with(&mut self, platform: &dyn Platform, output_rate_hz: u32, capture_microphone: bool) -> Result<StartedStream, String> {
        let stream_id = self.next_stream_id;
        let endpoint = platform.bind_audio_endpoint(stream_id)?;
        let address = endpoint.address();
        let cancel_accept = endpoint.canceller();
        let (tx, rx) = sync_channel::<Vec<u8>>(QUEUE_FRAMES);
        let paused = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));

        let mut builder = FrameBuilder::new(stream_id, output_rate_hz);
        let sink_paused = paused.clone();
        let sink_stop = stop.clone();
        let sink_tx: SyncSender<Vec<u8>> = tx.clone();
        let ended = Arc::new(AtomicBool::new(false));
        let input = if capture_microphone {
            Some(platform.open_microphone(Box::new(move |chunk| {
                if sink_paused.load(Ordering::Relaxed) || sink_stop.load(Ordering::Relaxed) {
                    return;
                }
                if let Some(frame) = builder.build(&chunk) {
                    let _ = sink_tx.try_send(frame);
                }
            }), ended.clone())?)
        } else {
            None
        };

        let writer_stop = stop.clone();
        let writer_ended = ended;
        let writer = std::thread::Builder::new()
            .name(format!("basil-audio-stream-{stream_id}"))
            .spawn(move || {
                let Ok(mut out) = endpoint.accept() else { return };
                loop {
                    if writer_stop.load(Ordering::Relaxed) || writer_ended.load(Ordering::Relaxed) {
                        return;
                    }
                    match rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(frame) => {
                            if out.write_all(&frame).and_then(|_| out.flush()).is_err() {
                                return;
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            })
            .map_err(|e| format!("could not start the audio writer: {e}"))?;

        self.next_stream_id += 1;
        self.streams.insert(stream_id, ActiveStream { paused, stop, cancel_accept, input, writer: Some(writer), sample_rate_hz: output_rate_hz, queue: tx, system: None });
        Ok(StartedStream { stream_id, address, microphone_active: capture_microphone })
    }

    /// Attaches system audio (everything, or one program) to a running stream as track 1, and keeps a WAV copy in `backup_directory`. Replaces any system capture already on the stream. If the capture dies later, `events` gets `audio.systemAudioFailed`.
    pub fn start_system_audio(&mut self, platform: &dyn Platform, stream_id: u32, target: &SystemAudioTarget, backup_directory: &Path, events: EventSink) -> Result<StartedSystemAudio, String> {
        let stream = self.streams.get_mut(&stream_id).ok_or_else(|| "The audio stream is not running.".to_string())?;
        stream.system = None;
        std::fs::create_dir_all(backup_directory).map_err(|e| format!("could not create the recording folder: {e}"))?;
        let (source_name, base_name) = match target {
            SystemAudioTarget::GlobalOutput => ("System Audio".to_string(), "SystemAudio".to_string()),
            SystemAudioTarget::Process { pid, name } => {
                let label = if name.trim().is_empty() { format!("Unknown ({pid})") } else { name.clone() };
                let base = backup_base_name(&label);
                (label, base)
            }
        };
        let file = backup_file_path(backup_directory, &base_name);
        let backup = Arc::new(Mutex::new(WavBackup::create(&file, stream.sample_rate_hz).map_err(|e| format!("could not create the recording file: {e}"))?));

        let mut builder = FrameBuilder::for_track(stream_id, stream.sample_rate_hz, SYSTEM_AUDIO_TRACK);
        let (sink_paused, sink_stop, sink_tx, sink_backup) = (stream.paused.clone(), stream.stop.clone(), stream.queue.clone(), backup.clone());
        let sink = Box::new(move |chunk: PcmChunk| {
            if sink_paused.load(Ordering::Relaxed) || sink_stop.load(Ordering::Relaxed) {
                return;
            }
            let Some(samples) = builder.resample(&chunk) else { return };
            if let Ok(mut wav) = sink_backup.lock() {
                if let Err(e) = wav.write_samples(&samples) {
                    eprintln!("[basil-helper] the system audio recording file could not be written: {e}");
                }
            }
            let _ = sink_tx.try_send(builder.encode(chunk.timestamp_us, samples));
        });
        let on_failure = Box::new(move |message: String| events("audio.systemAudioFailed", json!({ "streamId": stream_id, "message": message })));
        match platform.open_system_audio(target, sink, on_failure) {
            Ok(input) => {
                stream.system = Some(SystemCapture { input: Some(input), backup });
                Ok(StartedSystemAudio { source_name, backup_file: file.to_string_lossy().into_owned() })
            }
            Err(message) => {
                drop(backup);
                let _ = std::fs::remove_file(&file);
                Err(message)
            }
        }
    }

    /// Stops the stream's system-audio capture and finalizes its WAV file; the stream and its endpoint stay open. False when the stream had none.
    pub fn stop_system_audio(&mut self, stream_id: u32) -> bool {
        self.streams.get_mut(&stream_id).and_then(|stream| stream.system.take()).is_some()
    }

    pub fn pause(&mut self, stream_id: u32) -> bool {
        self.streams.get(&stream_id).map(|s| s.paused.store(true, Ordering::Relaxed)).is_some()
    }

    pub fn resume(&mut self, stream_id: u32) -> bool {
        self.streams.get(&stream_id).map(|s| s.paused.store(false, Ordering::Relaxed)).is_some()
    }

    /// Stops capture, releases the device, and ends the writer. Returns false for an unknown stream.
    pub fn stop(&mut self, stream_id: u32) -> bool {
        let Some(mut stream) = self.streams.remove(&stream_id) else { return false };
        stream.stop.store(true, Ordering::Relaxed);
        stream.system = None;
        stream.input = None;
        (stream.cancel_accept)();
        if let Some(writer) = stream.writer.take() {
            // A writer blocked on a connected client that stopped reading (a full pipe or socket buffer) cannot see the stop flag. Waiting for it would freeze every request behind this one, so after a grace period it is left to end when that client disconnects.
            let give_up = Instant::now() + WRITER_STOP_GRACE;
            while !writer.is_finished() && Instant::now() < give_up {
                std::thread::sleep(Duration::from_millis(10));
            }
            if writer.is_finished() {
                let _ = writer.join();
            } else {
                eprintln!("[basil-helper] audio stream {stream_id}: its client is not reading, so the writer is left to end when the client disconnects");
            }
        }
        true
    }

    pub fn stop_all(&mut self) {
        let ids: Vec<u32> = self.streams.keys().copied().collect();
        for id in ids {
            self.stop(id);
        }
    }

    pub fn active_count(&self) -> usize {
        self.streams.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::{FailureSink, HelloInfo, PcmSink, StreamEndpoint};
    use std::collections::BTreeMap;
    use std::io::Write;
    use std::sync::{Condvar, Mutex};

    #[derive(Clone, Default)]
    struct Pipe {
        bytes: Arc<Mutex<Vec<u8>>>,
        connected: Arc<(Mutex<bool>, Condvar)>,
        closed: Arc<AtomicBool>,
    }

    struct FakeEndpoint(Pipe);
    struct PipeWriter(Arc<Mutex<Vec<u8>>>, Arc<AtomicBool>);
    impl Drop for PipeWriter {
        fn drop(&mut self) {
            self.1.store(true, Ordering::Relaxed);
        }
    }
    impl Write for PipeWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl StreamEndpoint for FakeEndpoint {
        fn address(&self) -> String {
            "fake-endpoint".to_string()
        }
        fn accept(self: Box<Self>) -> std::io::Result<Box<dyn Write + Send>> {
            let (lock, cvar) = &*self.0.connected;
            let mut connected = lock.lock().unwrap();
            while !*connected {
                connected = cvar.wait_timeout(connected, Duration::from_millis(50)).unwrap().0;
                if Arc::strong_count(&self.0.bytes) == 1 {
                    return Err(std::io::Error::other("canceled"));
                }
            }
            Ok(Box::new(PipeWriter(self.0.bytes.clone(), self.0.closed.clone())))
        }
        fn canceller(&self) -> Box<dyn Fn() + Send + Sync> {
            let connected = self.0.connected.clone();
            Box::new(move || {
                let (lock, cvar) = &*connected;
                *lock.lock().unwrap() = true;
                cvar.notify_all();
            })
        }
    }

    struct FakeInput;
    impl AudioInput for FakeInput {}

    struct FakePlatform {
        pipe: Pipe,
        sink: Arc<Mutex<Option<PcmSink>>>,
        ended: Arc<Mutex<Option<Arc<AtomicBool>>>>,
        fail_microphone: bool,
        system_sink: Arc<Mutex<Option<PcmSink>>>,
        system_failure: Arc<Mutex<Option<FailureSink>>>,
        system_opened: Arc<Mutex<Vec<SystemAudioTarget>>>,
        fail_system: bool,
    }
    impl Platform for FakePlatform {
        fn hello(&self) -> HelloInfo {
            HelloInfo { platform: "test", display_server: String::new(), capabilities: BTreeMap::new() }
        }
        fn bind_audio_endpoint(&self, _stream_id: u32) -> Result<Box<dyn StreamEndpoint>, String> {
            Ok(Box::new(FakeEndpoint(self.pipe.clone())))
        }
        fn open_microphone(&self, sink: PcmSink, ended: Arc<AtomicBool>) -> Result<Box<dyn AudioInput>, String> {
            *self.ended.lock().unwrap() = Some(ended);
            if self.fail_microphone {
                return Err("no microphone".to_string());
            }
            *self.sink.lock().unwrap() = Some(sink);
            Ok(Box::new(FakeInput))
        }
        fn open_system_audio(&self, target: &SystemAudioTarget, sink: PcmSink, on_failure: FailureSink) -> Result<Box<dyn AudioInput>, String> {
            if self.fail_system {
                return Err("no audio server".to_string());
            }
            self.system_opened.lock().unwrap().push(target.clone());
            *self.system_sink.lock().unwrap() = Some(sink);
            *self.system_failure.lock().unwrap() = Some(on_failure);
            Ok(Box::new(FakeInput))
        }
    }

    fn platform(fail_microphone: bool) -> FakePlatform {
        FakePlatform {
            pipe: Pipe::default(),
            sink: Arc::new(Mutex::new(None)),
            ended: Arc::new(Mutex::new(None)),
            fail_microphone,
            system_sink: Arc::new(Mutex::new(None)),
            system_failure: Arc::new(Mutex::new(None)),
            system_opened: Arc::new(Mutex::new(Vec::new())),
            fail_system: false,
        }
    }

    fn connect_host(platform: &FakePlatform) {
        let (lock, cvar) = &*platform.pipe.connected;
        *lock.lock().unwrap() = true;
        cvar.notify_all();
    }

    fn scratch_directory(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        std::env::temp_dir().join(format!("basil-system-audio-{label}-{}-{nanos}", std::process::id()))
    }

    fn silent_events() -> EventSink {
        Arc::new(|_, _| {})
    }

    fn wav_samples(path: &str) -> Vec<i16> {
        let bytes = std::fs::read(path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        let declared = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;
        assert_eq!(declared, bytes.len() - 44, "the header says how much audio the file holds");
        bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect()
    }

    fn wait_for(predicate: impl Fn() -> bool) {
        for _ in 0..200 {
            if predicate() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("condition not reached");
    }

    fn chunk(samples: Vec<f32>, channels: u16, rate: u32, at: u64) -> PcmChunk {
        PcmChunk { samples, channels, sample_rate_hz: rate, timestamp_us: at }
    }

    #[test]
    fn frames_are_mono_sixteen_kilohertz_and_decode_with_the_shared_codec() {
        let mut builder = FrameBuilder::new(7, 16_000);
        let bytes = builder.build(&chunk(vec![0.5; 960 * 2], 2, 48_000, 1234)).unwrap();
        let frame = BinaryAudioFrame::decode(&bytes).unwrap();
        assert_eq!((frame.stream_id, frame.track, frame.channels, frame.sample_rate_hz, frame.capture_timestamp_us), (7, 0, 1, 16_000, 1234));
        assert_eq!(frame.samples.len(), 320);
        assert!(builder.build(&chunk(vec![], 2, 48_000, 0)).is_none());
        assert!(builder.build(&chunk(vec![0.1], 0, 48_000, 0)).is_none());
    }

    #[test]
    fn a_stream_delivers_frames_after_the_host_connects_and_stops_cleanly() {
        let platform = platform(false);
        let mut manager = StreamManager::new();
        let started = manager.start(&platform, 16_000).unwrap();
        assert_eq!((started.stream_id, started.address.as_str(), started.microphone_active), (1, "fake-endpoint", true));

        // Audio captured before the host connects is held, not lost.
        {
            let mut sink = platform.sink.lock().unwrap();
            let sink = sink.as_mut().unwrap();
            sink(chunk(vec![0.25; 480], 1, 16_000, 10));
        }
        {
            let (lock, cvar) = &*platform.pipe.connected;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
        {
            let mut sink = platform.sink.lock().unwrap();
            let sink = sink.as_mut().unwrap();
            sink(chunk(vec![0.5; 160], 1, 16_000, 20));
        }
        wait_for(|| platform.pipe.bytes.lock().unwrap().len() >= 2 * (24 + 4 * 160));
        let bytes = platform.pipe.bytes.lock().unwrap().clone();
        let first = BinaryAudioFrame::decode(&bytes).unwrap();
        assert_eq!(first.samples.len(), 480);
        assert!(manager.stop(1));
        assert!(!manager.stop(1));
        assert_eq!(manager.active_count(), 0);
    }

    #[test]
    fn pause_drops_audio_until_resume() {
        let platform = platform(false);
        let mut manager = StreamManager::new();
        let started = manager.start(&platform, 16_000).unwrap();
        {
            let (lock, cvar) = &*platform.pipe.connected;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
        assert!(manager.pause(started.stream_id));
        platform.sink.lock().unwrap().as_mut().unwrap()(chunk(vec![0.5; 160], 1, 16_000, 1));
        std::thread::sleep(Duration::from_millis(200));
        assert!(platform.pipe.bytes.lock().unwrap().is_empty());
        assert!(manager.resume(started.stream_id));
        platform.sink.lock().unwrap().as_mut().unwrap()(chunk(vec![0.5; 160], 1, 16_000, 2));
        wait_for(|| !platform.pipe.bytes.lock().unwrap().is_empty());
        assert!(!manager.pause(99));
        manager.stop_all();
    }

    #[test]
    fn a_device_that_dies_closes_the_stream_so_the_host_sees_the_interruption() {
        let platform = platform(false);
        let mut manager = StreamManager::new();
        let started = manager.start(&platform, 16_000).unwrap();
        {
            let (lock, cvar) = &*platform.pipe.connected;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
        platform.sink.lock().unwrap().as_mut().unwrap()(chunk(vec![0.5; 160], 1, 16_000, 1));
        wait_for(|| !platform.pipe.bytes.lock().unwrap().is_empty());
        assert!(!platform.pipe.closed.load(Ordering::Relaxed));
        platform.ended.lock().unwrap().as_ref().unwrap().store(true, Ordering::Relaxed);
        wait_for(|| platform.pipe.closed.load(Ordering::Relaxed));
        assert!(manager.stop(started.stream_id));
    }

    #[test]
    fn stopping_before_the_host_connects_does_not_hang() {
        let platform = platform(false);
        let mut manager = StreamManager::new();
        let started = manager.start(&platform, 16_000).unwrap();
        assert!(manager.stop(started.stream_id));
    }

    #[test]
    fn a_microphone_that_cannot_open_is_an_error_and_consumes_no_stream() {
        let platform = platform(true);
        let mut manager = StreamManager::new();
        assert_eq!(manager.start(&platform, 16_000).err().as_deref(), Some("no microphone"));
        assert_eq!(manager.active_count(), 0);
    }

    /// A client that is connected but never reads: its writes block until released.
    struct StalledEndpoint(Arc<AtomicBool>);
    struct StalledWriter(Arc<AtomicBool>);
    impl Write for StalledWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            while !self.0.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl StreamEndpoint for StalledEndpoint {
        fn address(&self) -> String {
            "stalled-endpoint".to_string()
        }
        fn accept(self: Box<Self>) -> std::io::Result<Box<dyn Write + Send>> {
            Ok(Box::new(StalledWriter(self.0.clone())))
        }
        fn canceller(&self) -> Box<dyn Fn() + Send + Sync> {
            Box::new(|| {})
        }
    }
    struct StalledPlatform(Arc<AtomicBool>);
    impl Platform for StalledPlatform {
        fn hello(&self) -> HelloInfo {
            HelloInfo { platform: "test", display_server: String::new(), capabilities: BTreeMap::new() }
        }
        fn bind_audio_endpoint(&self, _stream_id: u32) -> Result<Box<dyn StreamEndpoint>, String> {
            Ok(Box::new(StalledEndpoint(self.0.clone())))
        }
    }

    #[test]
    fn stopping_a_stream_whose_client_stopped_reading_returns_instead_of_freezing() {
        let release = Arc::new(AtomicBool::new(false));
        let platform = StalledPlatform(release.clone());
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).unwrap();
        manager.streams.get(&started.stream_id).unwrap().queue.try_send(vec![0u8; 64]).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        let began = Instant::now();
        assert!(manager.stop(started.stream_id));
        assert!(began.elapsed() < Duration::from_secs(5), "stop waited {:?} for a writer that cannot finish", began.elapsed());
        assert_eq!(manager.active_count(), 0);
        release.store(true, Ordering::Relaxed);
    }

    #[test]
    fn a_stream_started_without_the_microphone_never_opens_it() {
        let platform = platform(true);
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).expect("a failing microphone does not matter when none is wanted");
        assert!(!started.microphone_active);
        assert!(platform.ended.lock().unwrap().is_none(), "open_microphone was never called");
        assert!(manager.stop(started.stream_id));
    }

    #[test]
    fn system_audio_arrives_on_track_one_and_is_copied_to_a_wav_file_that_is_finished_on_stop() {
        let platform = platform(false);
        let directory = scratch_directory("track-one");
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).unwrap();
        connect_host(&platform);
        let target = SystemAudioTarget::Process { pid: 4242, name: "Zoom Meeting".to_string() };
        let system = manager.start_system_audio(&platform, started.stream_id, &target, &directory, silent_events()).unwrap();
        assert_eq!(system.source_name, "Zoom Meeting");
        assert!(system.backup_file.contains("Zoom_Meeting-") && system.backup_file.ends_with(".wav"), "{}", system.backup_file);
        assert_eq!(platform.system_opened.lock().unwrap().as_slice(), &[target]);

        platform.system_sink.lock().unwrap().as_mut().unwrap()(chunk(vec![0.5; 960 * 2], 2, 48_000, 77));
        wait_for(|| platform.pipe.bytes.lock().unwrap().len() >= 24 + 4 * 320);
        let bytes = platform.pipe.bytes.lock().unwrap().clone();
        let frame = BinaryAudioFrame::decode(&bytes).unwrap();
        assert_eq!((frame.stream_id, frame.track, frame.channels, frame.sample_rate_hz, frame.capture_timestamp_us), (1, 1, 1, 16_000, 77));

        assert!(manager.stop_system_audio(started.stream_id));
        assert!(!manager.stop_system_audio(started.stream_id), "a second stop finds nothing to stop");
        let copied = wav_samples(&system.backup_file);
        assert_eq!(copied.len(), frame.samples.len(), "the file holds the same audio the host received");
        assert!(copied.iter().all(|s| (*s - 16_384).abs() <= 1), "0.5 full scale, as 16-bit");
        assert!(manager.stop(started.stream_id));
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn starting_system_audio_again_finishes_the_first_file_and_begins_a_second() {
        let platform = platform(false);
        let directory = scratch_directory("replace");
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).unwrap();
        let first = manager.start_system_audio(&platform, started.stream_id, &SystemAudioTarget::GlobalOutput, &directory, silent_events()).unwrap();
        assert_eq!(first.source_name, "System Audio");
        let second = manager.start_system_audio(&platform, started.stream_id, &SystemAudioTarget::GlobalOutput, &directory, silent_events()).unwrap();
        assert_ne!(first.backup_file, second.backup_file);
        assert_eq!(wav_samples(&first.backup_file).len(), 0, "the replaced capture's file was closed with a valid header");
        manager.stop_all();
        assert_eq!(wav_samples(&second.backup_file).len(), 0);
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn a_capture_that_dies_reports_it_as_an_event_for_its_stream() {
        let platform = platform(false);
        let directory = scratch_directory("failure");
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).unwrap();
        let log: Arc<Mutex<Vec<(String, serde_json::Value)>>> = Arc::new(Mutex::new(Vec::new()));
        let sink_log = log.clone();
        let events: EventSink = Arc::new(move |method, params| sink_log.lock().unwrap().push((method.to_string(), params)));
        manager.start_system_audio(&platform, started.stream_id, &SystemAudioTarget::GlobalOutput, &directory, events).unwrap();
        platform.system_failure.lock().unwrap().as_ref().unwrap()("the audio server went away".to_string());
        let logged = log.lock().unwrap().clone();
        assert_eq!(logged, vec![("audio.systemAudioFailed".to_string(), json!({ "streamId": started.stream_id, "message": "the audio server went away" }))]);
        manager.stop_all();
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn a_capture_that_cannot_start_is_an_error_and_leaves_no_file_behind() {
        let mut platform = platform(false);
        platform.fail_system = true;
        let directory = scratch_directory("cannot-start");
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).unwrap();
        let error = manager.start_system_audio(&platform, started.stream_id, &SystemAudioTarget::GlobalOutput, &directory, silent_events()).err();
        assert_eq!(error.as_deref(), Some("no audio server"));
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 0, "the empty recording file was removed");
        let unknown = manager.start_system_audio(&platform, 99, &SystemAudioTarget::GlobalOutput, &directory, silent_events()).err();
        assert_eq!(unknown.as_deref(), Some("The audio stream is not running."));
        manager.stop_all();
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn a_recording_folder_that_cannot_be_created_is_an_error() {
        let platform = platform(false);
        let blocker = scratch_directory("blocked");
        std::fs::write(&blocker, b"a file, not a folder").unwrap();
        let mut manager = StreamManager::new();
        let started = manager.start_with(&platform, 16_000, false).unwrap();
        let error = manager.start_system_audio(&platform, started.stream_id, &SystemAudioTarget::GlobalOutput, &blocker.join("inside"), silent_events()).err().unwrap();
        assert!(error.starts_with("could not create the recording folder"), "{error}");
        manager.stop_all();
        std::fs::remove_file(&blocker).ok();
    }

    #[test]
    fn backup_names_keep_only_safe_characters() {
        assert_eq!(backup_base_name("Zoom Meeting: /etc/passwd?"), "Zoom_Meeting_etcpasswd");
        assert_eq!(backup_base_name("///"), "Process");
        assert_eq!(backup_base_name(&"a".repeat(100)).len(), 40);
        assert_eq!(backup_base_name("Café"), "Café");
    }
}
