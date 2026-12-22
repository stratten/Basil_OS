//! What the computer is playing, captured through PipeWire (which also serves PulseAudio programs on current distributions): all of it, or one program's.
//!
//! Everything runs on one PipeWire main-loop thread. The capture streams here are not flagged for real-time processing, so their callbacks arrive on that same thread and the mixer they share needs no locks.
//!
//! - All output: one stream with `stream.capture.sink`, which PipeWire links to the monitor of the default output device.
//! - One program: PipeWire shows each program's audio as one or more playback stream nodes. A registry watcher attaches a capture stream to every playback stream whose process id matches (or, for a sandboxed program whose id cannot be read, whose application name matches) and detaches it when the stream goes away, so a program that starts playing mid-recording is picked up. Several streams are summed by the mixer.

use crate::audio::{float_format_request, read_chunk, track_format, unix_us};
use crate::mixer::Mixer;
use basil_helper_core::platform::{AudioInput, FailureSink, PcmSink, SystemAudioTarget};
use pipewire as pw;
use pw::properties::PropertiesBox;
use pw::spa;
use pw::spa::pod::Pod;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::mpsc::sync_channel;
use std::thread::JoinHandle;
use std::time::Duration;

const SETUP_TIMEOUT: Duration = Duration::from_secs(5);
/// How often what the streams have delivered is summed and handed on.
const MIX_INTERVAL: Duration = Duration::from_millis(20);
/// The class PipeWire gives a program's playback stream.
pub const PLAYBACK_STREAM_CLASS: &str = "Stream/Output/Audio";

pub struct SystemAudioCapture {
    quit: Option<pw::channel::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl AudioInput for SystemAudioCapture {}

impl Drop for SystemAudioCapture {
    fn drop(&mut self) {
        if let Some(quit) = self.quit.take() {
            let _ = quit.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct StreamData {
    format: spa::param::audio::AudioInfoRaw,
    source: u32,
}

/// One live capture stream. The listener is declared first so it is removed before the stream it listens to.
struct Capture {
    _listener: pw::stream::StreamListener<StreamData>,
    _stream: pw::stream::StreamRc,
}

/// Opens a capture stream feeding `mixer` as `source`. With `target` it links to that PipeWire object (a playback stream); without, to the monitor of the default output.
fn open_capture_stream(core: &pw::core::CoreRc, mixer: &Rc<RefCell<Mixer>>, source: u32, target: Option<&str>, on_error: Rc<dyn Fn(String)>) -> Result<Capture, String> {
    let mut properties = PropertiesBox::new();
    properties.insert("media.type", "Audio");
    properties.insert("media.category", "Capture");
    properties.insert("media.role", "Production");
    properties.insert("application.name", "Basil");
    match target {
        Some(object) => properties.insert("target.object", object),
        None => properties.insert("stream.capture.sink", "true"),
    }
    let stream = pw::stream::StreamRc::new(core.clone(), "Basil system audio", properties).map_err(|e| format!("PipeWire stream: {e}"))?;
    let feed = mixer.clone();
    let listener = stream
        .add_local_listener_with_user_data(StreamData { format: Default::default(), source })
        .state_changed(move |_, _, _, new| {
            if let pw::stream::StreamState::Error(message) = new {
                on_error(format!("the system audio stream failed: {message}"));
            }
        })
        .param_changed(|_, data, id, param| track_format(id, param, &mut data.format))
        .process(move |stream, data| {
            if let Some(chunk) = read_chunk(stream, &data.format) {
                feed.borrow_mut().push(data.source, &chunk);
            }
        })
        .register()
        .map_err(|e| format!("PipeWire listener: {e}"))?;
    let values = float_format_request()?;
    let mut params = [Pod::from_bytes(&values).ok_or_else(|| "PipeWire format could not be built".to_string())?];
    stream
        .connect(spa::utils::Direction::Input, None, pw::stream::StreamFlags::AUTOCONNECT | pw::stream::StreamFlags::MAP_BUFFERS, &mut params)
        .map_err(|e| format!("could not start the system audio stream: {e}"))?;
    Ok(Capture { _listener: listener, _stream: stream })
}

/// What the registry says about one program connection (a PipeWire "client").
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ClientInfo {
    pub pid: Option<u32>,
    pub binary: String,
}

/// The process id of the program behind a client. A native PipeWire client's id is the one the daemon itself recorded (`pipewire.sec.pid`, which is the real id even for a sandboxed program), else the one the client reports. A PulseAudio program connects through the `pipewire-pulse` daemon, so the id the daemon recorded is the daemon's own; for those (`client.api` is `pipewire-pulse`) only the id the program reported will do, and with none there is no id.
pub fn client_info(props: &spa::utils::dict::DictRef) -> ClientInfo {
    client_info_from(&|key| props.get(key).map(str::to_string))
}

fn client_info_from(lookup: &dyn Fn(&str) -> Option<String>) -> ClientInfo {
    let binary = lookup("application.process.binary").unwrap_or_default();
    let reported = lookup("application.process.id");
    let pid = if lookup("client.api").as_deref() == Some("pipewire-pulse") { reported } else { lookup("pipewire.sec.pid").or(reported) };
    ClientInfo { pid: pid.and_then(|p| p.parse().ok()), binary }
}

/// The registry only announces a client with a filtered subset of its properties (a PulseAudio program shows nothing but the relay daemon's own `pipewire.sec.pid`), so a client is bound and read from its `info` event, which carries the full set. The returned proxy and listener must be kept alive for as long as updates are wanted.
pub fn bind_client(registry: &pw::registry::RegistryRc, global: &pw::registry::GlobalObject<&spa::utils::dict::DictRef>, on_info: impl Fn(u32, ClientInfo) + 'static) -> Option<(pw::client::Client, pw::client::ClientListener)> {
    let client = registry.bind::<pw::client::Client, _>(global).ok()?;
    let id = global.id;
    let listener = client
        .add_listener_local()
        .info(move |info| {
            if let Some(props) = info.props() {
                on_info(id, client_info(props));
            }
        })
        .register();
    Some((client, listener))
}

/// The program behind a playback stream: the id of the client that created it. The id on the stream node is only a fallback for a stream whose client is not known, because the registry first announces a PulseAudio stream with the relay daemon's own id there and the program's real id arrives in a later update (the client carries it from the start).
pub fn resolve_pid(stream_pid: Option<u32>, client: Option<&ClientInfo>) -> Option<u32> {
    match client {
        Some(client) => client.pid,
        None => stream_pid,
    }
}

/// A program's playback stream node as the registry describes it, before its client is known.
struct PlaybackNode {
    client: Option<u32>,
    stream_pid: Option<u32>,
    application_name: Option<String>,
    /// What `target.object` takes: the stable serial number when PipeWire publishes one, else the node id.
    target: String,
}

/// A playback stream with its program resolved.
struct PlaybackStream {
    pid: Option<u32>,
    application_name: Option<String>,
    target: String,
}

fn playback_node(global: &pw::registry::GlobalObject<&spa::utils::dict::DictRef>) -> Option<PlaybackNode> {
    if global.type_ != pw::types::ObjectType::Node {
        return None;
    }
    let props = global.props?;
    if props.get("media.class") != Some(PLAYBACK_STREAM_CLASS) {
        return None;
    }
    Some(PlaybackNode {
        client: props.get("client.id").and_then(|c| c.parse().ok()),
        stream_pid: props.get("application.process.id").and_then(|p| p.parse().ok()),
        application_name: props.get("application.name").map(str::to_string),
        target: props.get("object.serial").map(str::to_string).unwrap_or_else(|| global.id.to_string()),
    })
}

/// Everything the watcher has seen. A node and its client can be announced in either order, so both are kept and a node is judged again when its client arrives.
#[derive(Default)]
struct Watch {
    clients: HashMap<u32, ClientInfo>,
    bound_clients: HashMap<u32, (pw::client::Client, pw::client::ClientListener)>,
    nodes: HashMap<u32, PlaybackNode>,
}

/// Attaches a capture stream to each playback stream that belongs to the chosen program.
struct Attacher {
    core: pw::core::CoreRc,
    mixer: Rc<RefCell<Mixer>>,
    captures: Rc<RefCell<HashMap<u32, Capture>>>,
    logged: Rc<dyn Fn(String)>,
    pid: u32,
    name: String,
}

impl Attacher {
    fn consider(&self, watch: &Watch, node_id: u32) {
        if self.captures.borrow().contains_key(&node_id) {
            return;
        }
        let Some(node) = watch.nodes.get(&node_id) else { return };
        // A stream whose client has not described itself yet waits: judging it now could match it to the wrong program by name.
        let client = match node.client {
            Some(client_id) => match watch.clients.get(&client_id) {
                Some(info) => Some(info),
                None => return,
            },
            None => None,
        };
        let stream = PlaybackStream { pid: resolve_pid(node.stream_pid, client), application_name: node.application_name.clone(), target: node.target.clone() };
        if !belongs_to(&stream, self.pid, &self.name) {
            return;
        }
        match open_capture_stream(&self.core, &self.mixer, node_id, Some(&stream.target), self.logged.clone()) {
            Ok(capture) => {
                self.captures.borrow_mut().insert(node_id, capture);
            }
            Err(message) => eprintln!("[basil-linux-helper] could not capture one of {}'s streams: {message}", self.name),
        }
    }
}

/// A stream with a readable process id belongs to the program with that id. One without (a sandboxed program) belongs to the program of the same name.
fn belongs_to(stream: &PlaybackStream, pid: u32, name: &str) -> bool {
    match stream.pid {
        Some(stream_pid) => stream_pid == pid,
        None => !name.is_empty() && stream.application_name.as_deref() == Some(name),
    }
}

fn run_capture(target: SystemAudioTarget, sink: PcmSink, on_failure: FailureSink, quit_rx: pw::channel::Receiver<()>, ready: std::sync::mpsc::SyncSender<Result<(), String>>) {
    pw::init();
    let on_failure: Rc<FailureSink> = Rc::new(on_failure);
    let result = (|| -> Result<(), String> {
        let mainloop = pw::main_loop::MainLoopRc::new(None).map_err(|e| format!("PipeWire main loop: {e}"))?;
        let context = pw::context::ContextRc::new(&mainloop, None).map_err(|e| format!("PipeWire context: {e}"))?;
        let core = context.connect_rc(None).map_err(|e| format!("could not connect to PipeWire (is it running?): {e}"))?;
        let mixer = Rc::new(RefCell::new(Mixer::new(sink)));
        let captures: Rc<RefCell<HashMap<u32, Capture>>> = Rc::new(RefCell::new(HashMap::new()));

        let lost = on_failure.clone();
        let quit_when_lost = mainloop.clone();
        let _core_listener = core
            .add_listener_local()
            .error(move |id, _seq, res, message| {
                if id == pw::core::PW_ID_CORE {
                    lost(format!("PipeWire stopped answering: {message} ({res})"));
                    quit_when_lost.quit();
                }
            })
            .register();

        // A failure of the one all-output stream ends the capture; a failure of one program stream is only logged, since its node disappearing detaches it.
        let fatal: Rc<dyn Fn(String)> = {
            let report = on_failure.clone();
            let quit = mainloop.clone();
            Rc::new(move |message| {
                report(message);
                quit.quit();
            })
        };
        let logged: Rc<dyn Fn(String)> = Rc::new(|message| eprintln!("[basil-linux-helper] {message}"));

        let registry = core.get_registry_rc().map_err(|e| format!("PipeWire registry: {e}"))?;
        let (_registry_listener, watch_handle) = match &target {
            SystemAudioTarget::GlobalOutput => {
                captures.borrow_mut().insert(0, open_capture_stream(&core, &mixer, 0, None, fatal)?);
                (None, None)
            }
            SystemAudioTarget::Process { pid, name } => {
                let attacher = Rc::new(Attacher { core: core.clone(), mixer: mixer.clone(), captures: captures.clone(), logged, pid: *pid, name: name.clone() });
                let watch: Rc<RefCell<Watch>> = Rc::new(RefCell::new(Watch::default()));
                let (seen, gone, for_teardown) = (watch.clone(), watch.clone(), watch);
                let (detach_mixer, detach_captures) = (mixer.clone(), captures.clone());
                let bind_registry = registry.clone();
                (
                    Some(
                        registry
                        .add_listener_local()
                        .global(move |global| {
                            if global.type_ == pw::types::ObjectType::Client {
                                let (described, wake) = (seen.clone(), attacher.clone());
                                let bound = bind_client(&bind_registry, global, move |client_id, info| {
                                    described.borrow_mut().clients.insert(client_id, info);
                                    let waiting: Vec<u32> = described.borrow().nodes.iter().filter(|(_, node)| node.client == Some(client_id)).map(|(id, _)| *id).collect();
                                    for node_id in waiting {
                                        wake.consider(&described.borrow(), node_id);
                                    }
                                });
                                if let Some(bound) = bound {
                                    seen.borrow_mut().bound_clients.insert(global.id, bound);
                                }
                            } else if let Some(node) = playback_node(global) {
                                seen.borrow_mut().nodes.insert(global.id, node);
                                attacher.consider(&seen.borrow(), global.id);
                            }
                        })
                        .global_remove(move |id| {
                            let mut watch = gone.borrow_mut();
                            watch.clients.remove(&id);
                            watch.bound_clients.remove(&id);
                            watch.nodes.remove(&id);
                            if detach_captures.borrow_mut().remove(&id).is_some() {
                                detach_mixer.borrow_mut().remove(id, unix_us());
                            }
                        })
                        .register(),
                    ),
                    Some(for_teardown),
                )
            }
        };

        let timer_mixer = mixer.clone();
        let timer = mainloop.loop_().add_timer(move |_| timer_mixer.borrow_mut().drain(unix_us()));
        let _ = timer.update_timer(Some(MIX_INTERVAL), Some(MIX_INTERVAL));

        let loop_to_quit = mainloop.clone();
        let _quit = quit_rx.attach(mainloop.loop_(), move |_| loop_to_quit.quit());
        let _ = ready.send(Ok(()));
        mainloop.run();
        // Each bound client's listener holds the watch and the attacher (which holds the core and the capture streams), and the watch holds the listeners. Emptying the watch breaks that cycle so everything is freed and the capture streams leave PipeWire now rather than when the process exits.
        if let Some(watch) = watch_handle {
            let mut watch = watch.borrow_mut();
            watch.bound_clients.clear();
            watch.clients.clear();
            watch.nodes.clear();
        }
        Ok(())
    })();
    if let Err(message) = result {
        let _ = ready.send(Err(message));
    }
}

/// Starts capturing `target` into `sink`. Fails if PipeWire is not running. A capture that dies later reports through `on_failure`.
pub fn open(target: &SystemAudioTarget, sink: PcmSink, on_failure: FailureSink) -> Result<Box<dyn AudioInput>, String> {
    let (quit_tx, quit_rx) = pw::channel::channel::<()>();
    let (ready_tx, ready_rx) = sync_channel::<Result<(), String>>(1);
    let target = target.clone();
    let thread = std::thread::Builder::new()
        .name("basil-pipewire-system".to_string())
        .spawn(move || run_capture(target, sink, on_failure, quit_rx, ready_tx))
        .map_err(|e| format!("could not start the capture thread: {e}"))?;
    match ready_rx.recv_timeout(SETUP_TIMEOUT) {
        Ok(Ok(())) => Ok(Box::new(SystemAudioCapture { quit: Some(quit_tx), thread: Some(thread) })),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn stream(pid: Option<u32>, name: Option<&str>) -> PlaybackStream {
        PlaybackStream { pid, application_name: name.map(str::to_string), target: "1".to_string() }
    }

    fn client(pairs: &[(&str, &str)]) -> ClientInfo {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        client_info_from(&|key| map.get(key).cloned())
    }

    #[test]
    fn the_daemons_own_record_of_a_clients_process_wins_over_what_the_client_reports() {
        let info = client(&[("pipewire.sec.pid", "111"), ("application.process.id", "222"), ("application.process.binary", "pw-cat")]);
        assert_eq!((info.pid, info.binary.as_str()), (Some(111), "pw-cat"));
        assert_eq!(client(&[("application.process.id", "222")]).pid, Some(222), "used when the daemon recorded none");
        assert_eq!(client(&[("pipewire.sec.pid", "not a number")]).pid, None);
    }

    #[test]
    fn a_pulseaudio_program_is_identified_by_the_id_it_reported_never_by_the_relay_daemons() {
        let relayed = client(&[("client.api", "pipewire-pulse"), ("pipewire.sec.pid", "27547"), ("application.process.id", "1174461"), ("application.process.binary", "pacat")]);
        assert_eq!((relayed.pid, relayed.binary.as_str()), (Some(1174461), "pacat"));
        assert_eq!(client(&[("client.api", "pipewire-pulse"), ("pipewire.sec.pid", "27547")]).pid, None, "the daemon's own id says nothing about the program");
    }

    #[test]
    fn the_client_decides_the_program_and_the_stream_is_only_a_fallback() {
        let known = ClientInfo { pid: Some(10), binary: "pacat".to_string() };
        assert_eq!(resolve_pid(Some(27547), Some(&known)), Some(10), "the id first announced on a PulseAudio stream is the relay daemon's");
        assert_eq!(resolve_pid(Some(55), Some(&ClientInfo::default())), None, "a known client with no id does not borrow the stream's");
        assert_eq!(resolve_pid(Some(55), None), Some(55), "no client known: the stream's own id is all there is");
        assert_eq!(resolve_pid(None, None), None);
    }

    #[test]
    fn a_stream_with_a_process_id_is_matched_by_the_id_and_never_by_name() {
        assert!(belongs_to(&stream(Some(42), Some("Firefox")), 42, "Anything"));
        assert!(!belongs_to(&stream(Some(43), Some("Firefox")), 42, "Firefox"), "another process with the same name is not captured");
    }

    #[test]
    fn a_stream_without_a_process_id_falls_back_to_the_application_name() {
        assert!(belongs_to(&stream(None, Some("Zoom")), 0x4000_0007, "Zoom"));
        assert!(!belongs_to(&stream(None, Some("Zoom")), 0x4000_0007, "Teams"));
        assert!(!belongs_to(&stream(None, None), 5, ""), "with no name to compare there is no match");
        assert!(!belongs_to(&stream(None, Some("")), 5, ""));
    }
}
