//! The programs that have an audio session on an output device, for the Notetaker's program picker.
//!
//! Windows reports audio per process, and a browser plays sound from a child process (its audio service), not from the window the user thinks of as the program. So each session's process is walked up to the topmost ancestor that runs the same executable, and the program is listed under that process: capturing a process takes its child processes with it, so that is the id that captures the whole program.

use crate::apps;
use crate::system::{app_name_from_path, normalize_path, process_image_path};
use crate::util::ComApartment;
use basil_helper_core::platform::AudioProcess;
use std::collections::{HashMap, HashSet};
use windows::core::Interface;
use windows::Win32::Foundation::S_OK;
use windows::Win32::Media::Audio::{
    eRender, AudioSessionStateActive, AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};

/// How far up a process tree to look for the program's own topmost process; a guard against a malformed tree.
const MAX_ANCESTORS: usize = 32;

/// One process with an audio session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionEntry {
    pub pid: u32,
    pub active: bool,
}

/// One program: the topmost process that runs its executable, and whether any of its sessions is playing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramGroup {
    pub root_pid: u32,
    pub path: Option<String>,
    pub active: bool,
}

/// The topmost ancestor of `pid` that runs the same executable as `pid` (the process itself when its parent runs something else or cannot be read).
pub fn root_process(pid: u32, parent_of: &dyn Fn(u32) -> Option<u32>, path_of: &dyn Fn(u32) -> Option<String>) -> u32 {
    let Some(own_path) = path_of(pid) else { return pid };
    let mut current = pid;
    for _ in 0..MAX_ANCESTORS {
        let Some(parent) = parent_of(current) else { break };
        if parent == 0 || parent == current {
            break;
        }
        match path_of(parent) {
            Some(parent_path) if parent_path.eq_ignore_ascii_case(&own_path) => current = parent,
            _ => break,
        }
    }
    current
}

/// Collapses sessions into programs. A program is skipped when its topmost process is in `excluded` (Basil's own process tree, whose output would feed back into the recording).
pub fn group_sessions(
    sessions: &[SessionEntry],
    parent_of: &dyn Fn(u32) -> Option<u32>,
    path_of: &dyn Fn(u32) -> Option<String>,
    excluded: &[u32],
) -> Vec<ProgramGroup> {
    let skipped: HashSet<u32> = excluded.iter().map(|pid| root_process(*pid, parent_of, path_of)).chain(excluded.iter().copied()).collect();
    let mut by_root: HashMap<u32, ProgramGroup> = HashMap::new();
    for session in sessions.iter().filter(|s| s.pid != 0) {
        let root = root_process(session.pid, parent_of, path_of);
        if skipped.contains(&root) || skipped.contains(&session.pid) {
            continue;
        }
        by_root
            .entry(root)
            .and_modify(|group| group.active |= session.active)
            .or_insert_with(|| ProgramGroup { root_pid: root, path: path_of(root), active: session.active });
    }
    by_root.into_values().collect()
}

/// Every process's parent, from one snapshot of the process table.
fn parent_table() -> HashMap<u32, u32> {
    let mut parents = HashMap::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return parents };
        let snapshot = crate::util::OwnedHandle(snapshot);
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot.0, &mut entry).is_ok();
        while more {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            more = Process32NextW(snapshot.0, &mut entry).is_ok();
        }
    }
    parents
}

/// The sessions on every active output device. A process with sessions on several devices is one entry, active if any session is.
fn read_sessions() -> Result<Vec<SessionEntry>, String> {
    let mut by_pid: HashMap<u32, bool> = HashMap::new();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| format!("audio enumerator: {e}"))?;
        let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).map_err(|e| format!("audio devices: {e}"))?;
        for index in 0..devices.GetCount().unwrap_or(0) {
            let Ok(device) = devices.Item(index) else { continue };
            let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
            for position in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(control) = sessions.GetSession(position) else { continue };
                let Ok(control2) = control.cast::<IAudioSessionControl2>() else { continue };
                if control2.IsSystemSoundsSession() == S_OK {
                    continue;
                }
                let Ok(state) = control.GetState() else { continue };
                if state == AudioSessionStateExpired {
                    continue;
                }
                let Ok(pid) = control2.GetProcessId() else { continue };
                let playing = state == AudioSessionStateActive;
                by_pid.entry(pid).and_modify(|active| *active |= playing).or_insert(playing);
            }
        }
    }
    Ok(by_pid.into_iter().map(|(pid, active)| SessionEntry { pid, active }).collect())
}

/// The programs with an audio session, named and given an icon from the installed-app catalog when their executable is in it.
pub fn list_programs() -> Result<Vec<AudioProcess>, String> {
    let _com = ComApartment::enter();
    let sessions = read_sessions()?;
    let parents = parent_table();
    let parent_of = |pid: u32| parents.get(&pid).copied();
    let path_of = |pid: u32| process_image_path(pid).map(|path| normalize_path(&path));
    let own = std::process::id();
    let excluded: Vec<u32> = [Some(own), parents.get(&own).copied()].into_iter().flatten().collect();
    let groups = group_sessions(&sessions, &parent_of, &path_of, &excluded);
    let catalog = apps::installed_apps();
    let mut programs: Vec<AudioProcess> = groups
        .into_iter()
        .map(|group| {
            let path = group.path.clone().unwrap_or_default();
            let installed = catalog.iter().find(|app| app.id.eq_ignore_ascii_case(&path));
            let name = installed.map(|app| app.name.clone()).unwrap_or_else(|| if path.is_empty() { format!("Process {}", group.root_pid) } else { app_name_from_path(&path) });
            AudioProcess {
                pid: group.root_pid,
                name,
                is_app: installed.is_some(),
                audio_active: group.active,
                app_id: installed.map(|app| app.id.clone()),
                icon_data_url: installed.and_then(|app| app.icon_data_url.clone()),
            }
        })
        .collect();
    programs.sort_by_key(|program| (program.name.to_lowercase(), program.pid));
    Ok(programs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> (HashMap<u32, u32>, HashMap<u32, String>) {
        // explorer(1) > chrome(10) > chrome utility(11) > chrome helper(12); explorer(1) > spotify(20); spotify(20) > crashpad(21)
        let parents = HashMap::from([(10, 1), (11, 10), (12, 11), (20, 1), (21, 20), (1, 0)]);
        let paths = HashMap::from([
            (1, r"c:\windows\explorer.exe".to_string()),
            (10, r"c:\chrome\chrome.exe".to_string()),
            (11, r"C:\Chrome\Chrome.exe".to_string()),
            (12, r"c:\chrome\chrome.exe".to_string()),
            (20, r"c:\spotify\spotify.exe".to_string()),
            (21, r"c:\spotify\crashpad_handler.exe".to_string()),
        ]);
        (parents, paths)
    }

    fn group(sessions: &[SessionEntry], excluded: &[u32]) -> Vec<ProgramGroup> {
        let (parents, paths) = tree();
        let mut groups = group_sessions(sessions, &|pid| parents.get(&pid).copied(), &|pid| paths.get(&pid).cloned(), excluded);
        groups.sort_by_key(|g| g.root_pid);
        groups
    }

    #[test]
    fn a_browsers_audio_child_is_listed_as_the_browser_not_as_the_child() {
        let groups = group(&[SessionEntry { pid: 12, active: true }], &[]);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].root_pid, 10, "the topmost process of the same executable");
        assert_eq!(groups[0].path.as_deref(), Some(r"c:\chrome\chrome.exe"));
    }

    #[test]
    fn several_sessions_of_one_program_are_one_entry_that_is_active_if_any_is() {
        let groups = group(&[SessionEntry { pid: 11, active: false }, SessionEntry { pid: 12, active: true }, SessionEntry { pid: 10, active: false }], &[]);
        assert_eq!(groups, vec![ProgramGroup { root_pid: 10, path: Some(r"c:\chrome\chrome.exe".to_string()), active: true }]);
    }

    #[test]
    fn a_different_executable_stops_the_climb_even_if_it_is_the_parent() {
        let groups = group(&[SessionEntry { pid: 21, active: true }, SessionEntry { pid: 20, active: false }], &[]);
        assert_eq!(groups.iter().map(|g| g.root_pid).collect::<Vec<_>>(), vec![20, 21]);
    }

    #[test]
    fn the_excluded_tree_and_system_sounds_are_not_listed() {
        let groups = group(&[SessionEntry { pid: 12, active: true }, SessionEntry { pid: 20, active: true }, SessionEntry { pid: 0, active: true }], &[11]);
        assert_eq!(groups.iter().map(|g| g.root_pid).collect::<Vec<_>>(), vec![20], "excluding one chrome process excludes the whole chrome program");
    }

    #[test]
    fn a_process_that_cannot_be_read_is_listed_as_itself() {
        let (parents, _) = tree();
        let groups = group_sessions(&[SessionEntry { pid: 99, active: false }], &|pid| parents.get(&pid).copied(), &|_| None, &[]);
        assert_eq!(groups, vec![ProgramGroup { root_pid: 99, path: None, active: false }]);
    }

    #[test]
    fn a_looping_parent_table_ends_the_climb() {
        let looped = |pid: u32| Some(if pid == 5 { 6 } else { 5 });
        let same_path = |_: u32| Some("c:\\loop.exe".to_string());
        let root = root_process(5, &looped, &same_path);
        assert!(root == 5 || root == 6);
    }
}
