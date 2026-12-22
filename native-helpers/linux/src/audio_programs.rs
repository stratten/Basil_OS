//! The programs that are playing audio, or have a playback stream open, for the Notetaker's "capture one app" picker.
//!
//! PipeWire describes each program's audio as playback stream nodes carrying the program's process id and name. Whether a stream is producing sound right now is the node's state (running), which the registry does not include, so each node is bound and its info event read. Two round trips to the daemon are needed: the first delivers the nodes, the second the state of each.

use crate::apps;
use crate::system_audio::{bind_client, resolve_pid, ClientInfo, PLAYBACK_STREAM_CLASS};
use basil_helper_core::platform::AudioProcess;
use pipewire as pw;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

const LISTING_TIMEOUT: Duration = Duration::from_secs(3);
/// Added to a node id to make a stand-in process id for a program whose real one cannot be read (a sandboxed program); well above any real process id.
const STAND_IN_ID_BASE: u32 = 0x4000_0000;

#[derive(Default, Clone, Debug, PartialEq)]
pub struct Playback {
    pub node: u32,
    /// The client (program connection) that owns the stream, whose process id is used when the stream names none.
    pub client: Option<u32>,
    pub pid: Option<u32>,
    pub application_name: String,
    pub binary: String,
    pub icon_name: String,
    pub portal_app_id: String,
    pub running: bool,
}

fn text(props: &pw::spa::utils::dict::DictRef, key: &str) -> String {
    props.get(key).unwrap_or("").to_string()
}

/// Folds playback streams into one entry per program, leaving out the helper's own process and its parent (the Basil host), whose sounds are not what the user means.
pub fn programs_from(streams: &[Playback], own_pid: u32, parent_pid: u32, resolve: &dyn Fn(&[String]) -> Option<(String, String, Option<String>)>) -> Vec<AudioProcess> {
    let mut by_program: HashMap<String, AudioProcess> = HashMap::new();
    let mut ordered: Vec<&Playback> = streams.iter().collect();
    ordered.sort_by_key(|s| s.node);
    for stream in ordered {
        if stream.pid == Some(own_pid) || stream.pid == Some(parent_pid) {
            continue;
        }
        let key = match stream.pid {
            Some(pid) => format!("pid:{pid}"),
            None => format!("name:{}", stream.application_name),
        };
        let candidates: Vec<String> = [&stream.binary, &stream.application_name, &stream.icon_name, &stream.portal_app_id].into_iter().filter(|c| !c.trim().is_empty()).cloned().collect();
        by_program
            .entry(key)
            .and_modify(|program| program.audio_active |= stream.running)
            .or_insert_with(|| {
                let resolved = resolve(&candidates);
                let fallback_name = [&stream.application_name, &stream.binary].into_iter().find(|n| !n.trim().is_empty()).cloned().unwrap_or_else(|| format!("Audio stream {}", stream.node));
                // A program with no process id is found again by this name, so the name must stay the one PipeWire reports rather than the installed app's display name.
                let name = match (&stream.pid, stream.application_name.is_empty()) {
                    (None, false) => stream.application_name.clone(),
                    _ => resolved.as_ref().map(|(_, name, _)| name.clone()).unwrap_or(fallback_name),
                };
                AudioProcess {
                    pid: stream.pid.unwrap_or(STAND_IN_ID_BASE + stream.node),
                    name,
                    is_app: resolved.is_some() || !stream.icon_name.is_empty(),
                    audio_active: stream.running,
                    app_id: resolved.as_ref().map(|(id, _, _)| id.clone()),
                    icon_data_url: resolved.and_then(|(_, _, icon)| icon),
                }
            });
    }
    by_program.into_values().collect()
}

fn resolve_installed(candidates: &[String]) -> Option<(String, String, Option<String>)> {
    let (id, name) = apps::resolve_app(candidates)?;
    let icon = apps::installed_apps().into_iter().find(|app| app.id == id).and_then(|app| app.icon_data_url);
    Some((id, name, icon))
}

fn read_playback_streams() -> Result<Vec<Playback>, String> {
    pw::init();
    let found: Rc<RefCell<HashMap<u32, Playback>>> = Rc::new(RefCell::new(HashMap::new()));
    let mainloop = pw::main_loop::MainLoopRc::new(None).map_err(|e| e.to_string())?;
    let context = pw::context::ContextRc::new(&mainloop, None).map_err(|e| e.to_string())?;
    let core = context.connect_rc(None).map_err(|e| format!("could not connect to PipeWire (is it running?): {e}"))?;
    let registry = core.get_registry_rc().map_err(|e| e.to_string())?;

    let bound: Rc<RefCell<Vec<(pw::node::Node, pw::node::NodeListener)>>> = Rc::new(RefCell::new(Vec::new()));
    let clients: Rc<RefCell<HashMap<u32, ClientInfo>>> = Rc::new(RefCell::new(HashMap::new()));
    let bound_clients: Rc<RefCell<Vec<(pw::client::Client, pw::client::ClientListener)>>> = Rc::new(RefCell::new(Vec::new()));
    let (collect, bind_registry, keep, known_clients, keep_clients) = (found.clone(), registry.clone(), bound.clone(), clients.clone(), bound_clients.clone());
    let _registry_listener = registry
        .add_listener_local()
        .global(move |global| {
            if global.type_ == pw::types::ObjectType::Client {
                let described = known_clients.clone();
                if let Some(bound) = bind_client(&bind_registry, global, move |client_id, info| {
                    described.borrow_mut().insert(client_id, info);
                }) {
                    keep_clients.borrow_mut().push(bound);
                }
                return;
            }
            let Some(props) = global.props else { return };
            if global.type_ != pw::types::ObjectType::Node || props.get("media.class") != Some(PLAYBACK_STREAM_CLASS) {
                return;
            }
            collect.borrow_mut().insert(
                global.id,
                Playback {
                    node: global.id,
                    client: props.get("client.id").and_then(|c| c.parse().ok()),
                    pid: props.get("application.process.id").and_then(|p| p.parse().ok()),
                    application_name: text(props, "application.name"),
                    binary: text(props, "application.process.binary"),
                    icon_name: text(props, "application.icon-name"),
                    portal_app_id: text(props, "pipewire.access.portal.app_id"),
                    running: false,
                },
            );
            let Ok(node) = bind_registry.bind::<pw::node::Node, _>(global) else { return };
            let (states, id) = (collect.clone(), global.id);
            let listener = node
                .add_listener_local()
                .info(move |info| {
                    if let Some(stream) = states.borrow_mut().get_mut(&id) {
                        stream.running = matches!(info.state(), pw::node::NodeState::Running);
                    }
                })
                .register();
            keep.borrow_mut().push((node, listener));
        })
        .register();

    // Round trip one delivers the nodes (and binds them); round trip two delivers each node's state.
    let pending = Rc::new(RefCell::new(Some(core.sync(0).map_err(|e| e.to_string())?)));
    let second_started = Rc::new(Cell::new(false));
    let (quit_loop, sync_core, sync_pending, sync_stage) = (mainloop.clone(), core.clone(), pending.clone(), second_started.clone());
    let _core_listener = core
        .add_listener_local()
        .done(move |id, seq| {
            if id != pw::core::PW_ID_CORE || *sync_pending.borrow() != Some(seq) {
                return;
            }
            if sync_stage.get() {
                quit_loop.quit();
            } else {
                sync_stage.set(true);
                *sync_pending.borrow_mut() = sync_core.sync(0).ok();
            }
        })
        .register();
    let timeout_loop = mainloop.clone();
    let timer = mainloop.loop_().add_timer(move |_| timeout_loop.quit());
    let _ = timer.update_timer(Some(LISTING_TIMEOUT), None);
    mainloop.run();

    let known_clients = clients.borrow();
    let streams: Vec<Playback> = found
        .borrow()
        .values()
        .cloned()
        .map(|mut stream| {
            let client = stream.client.and_then(|c| known_clients.get(&c));
            stream.pid = resolve_pid(stream.pid, client);
            if stream.binary.is_empty() {
                stream.binary = client.map(|c| c.binary.clone()).unwrap_or_default();
            }
            stream
        })
        .collect();
    Ok(streams)
}

/// The programs with an audio stream, for the host's picker.
pub fn list_programs() -> Result<Vec<AudioProcess>, String> {
    let streams = read_playback_streams()?;
    Ok(programs_from(&streams, std::process::id(), std::os::unix::process::parent_id(), &resolve_installed))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stream(node: u32, pid: Option<u32>, name: &str, running: bool) -> Playback {
        Playback { node, pid, application_name: name.to_string(), running, ..Default::default() }
    }

    fn no_desktop_entries(_: &[String]) -> Option<(String, String, Option<String>)> {
        None
    }

    #[test]
    fn several_streams_of_one_program_become_one_entry_that_is_active_if_any_is() {
        let streams = vec![stream(10, Some(500), "Firefox", false), stream(11, Some(500), "Firefox", true), stream(12, Some(600), "mpv", false)];
        let mut programs = programs_from(&streams, 1, 2, &no_desktop_entries);
        programs.sort_by_key(|p| p.pid);
        assert_eq!(programs.len(), 2);
        assert_eq!((programs[0].pid, programs[0].name.as_str(), programs[0].audio_active), (500, "Firefox", true));
        assert_eq!((programs[1].pid, programs[1].audio_active), (600, false));
    }

    #[test]
    fn the_helper_and_the_host_that_started_it_are_left_out() {
        let streams = vec![stream(1, Some(7), "Basil helper", true), stream(2, Some(8), "Basil", true), stream(3, Some(9), "Zoom", true)];
        let programs = programs_from(&streams, 7, 8, &no_desktop_entries);
        assert_eq!(programs.len(), 1);
        assert_eq!(programs[0].name, "Zoom");
    }

    #[test]
    fn a_program_whose_process_id_is_unreadable_gets_a_stand_in_id_and_is_grouped_by_name() {
        let streams = vec![stream(21, None, "Spotify", true), stream(22, None, "Spotify", false), stream(23, None, "Discord", false)];
        let mut programs = programs_from(&streams, 1, 2, &no_desktop_entries);
        programs.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(programs.len(), 2);
        assert_eq!((programs[1].name.as_str(), programs[1].pid, programs[1].audio_active), ("Spotify", STAND_IN_ID_BASE + 21, true));
    }

    #[test]
    fn an_installed_app_supplies_its_display_name_id_and_icon_and_counts_as_an_app() {
        let streams = vec![Playback { binary: "firefox".to_string(), ..stream(5, Some(900), "Firefox", true) }, stream(6, Some(901), "pipewire-helper", false)];
        let resolve = |candidates: &[String]| -> Option<(String, String, Option<String>)> {
            candidates.iter().any(|c| c == "firefox").then(|| ("firefox.desktop".to_string(), "Firefox Web Browser".to_string(), Some("data:image/png;base64,AA==".to_string())))
        };
        let mut programs = programs_from(&streams, 1, 2, &resolve);
        programs.sort_by_key(|p| p.pid);
        assert_eq!((programs[0].name.as_str(), programs[0].is_app, programs[0].app_id.as_deref()), ("Firefox Web Browser", true, Some("firefox.desktop")));
        assert_eq!(programs[0].icon_data_url.as_deref(), Some("data:image/png;base64,AA=="));
        assert!(!programs[1].is_app && programs[1].app_id.is_none(), "no desktop entry and no icon name: a background process");
    }

    #[test]
    fn a_program_with_no_process_id_keeps_the_name_pipewire_reports_even_when_an_installed_app_matches() {
        let streams = vec![Playback { binary: "spotify".to_string(), ..stream(40, None, "spotify", true) }];
        let resolve = |_: &[String]| -> Option<(String, String, Option<String>)> { Some(("spotify.desktop".to_string(), "Spotify".to_string(), None)) };
        let programs = programs_from(&streams, 1, 2, &resolve);
        assert_eq!((programs[0].name.as_str(), programs[0].app_id.as_deref(), programs[0].is_app), ("spotify", Some("spotify.desktop"), true));
    }

    #[test]
    fn a_stream_with_no_name_at_all_still_gets_a_label() {
        let programs = programs_from(&[stream(33, Some(3), "", false)], 1, 2, &no_desktop_entries);
        assert_eq!(programs[0].name, "Audio stream 33");
    }
}
