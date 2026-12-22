//! The grouped program list `audio.listProcesses` returns: the same group ids, titles, and entry fields the macOS helper uses, so the host's picker needs no per-platform branch.

use crate::platform::AudioProcess;
use serde_json::{json, Value};

fn by_name(a: &AudioProcess, b: &AudioProcess) -> std::cmp::Ordering {
    a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.pid.cmp(&b.pid))
}

fn entry(process: &AudioProcess) -> Value {
    let mut value = json!({
        "id": process.pid,
        "name": process.name,
        "kind": if process.is_app { "app" } else { "process" },
        "audioActive": process.audio_active,
    });
    if let Some(app_id) = &process.app_id {
        value["bundleId"] = json!(app_id);
    }
    if let Some(icon) = &process.icon_data_url {
        value["iconDataUrl"] = json!(icon);
    }
    value
}

fn group(id: &str, title: &str, mut processes: Vec<&AudioProcess>) -> Value {
    processes.sort_by(|a, b| by_name(a, b));
    json!({ "id": id, "title": title, "processes": processes.into_iter().map(entry).collect::<Vec<_>>() })
}

/// Programs producing sound come first in one group; the rest are split into apps and background processes. An empty group is left out.
pub fn groups_json(processes: &[AudioProcess]) -> Vec<Value> {
    let mut groups = Vec::new();
    let active: Vec<&AudioProcess> = processes.iter().filter(|p| p.audio_active).collect();
    if !active.is_empty() {
        groups.push(group("active-audio", "Currently Producing Audio", active));
    }
    let idle_apps: Vec<&AudioProcess> = processes.iter().filter(|p| !p.audio_active && p.is_app).collect();
    if !idle_apps.is_empty() {
        groups.push(group("app", "Apps", idle_apps));
    }
    let idle_processes: Vec<&AudioProcess> = processes.iter().filter(|p| !p.audio_active && !p.is_app).collect();
    if !idle_processes.is_empty() {
        groups.push(group("process", "Processes", idle_processes));
    }
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: u32, name: &str, is_app: bool, audio_active: bool) -> AudioProcess {
        AudioProcess { pid, name: name.to_string(), is_app, audio_active, app_id: None, icon_data_url: None }
    }

    #[test]
    fn active_programs_lead_and_the_rest_split_into_apps_and_processes() {
        let list = vec![process(1, "zoom", true, false), process(2, "Spotify", true, true), process(3, "pipewire-pulse", false, false), process(4, "Firefox", true, true)];
        let groups = groups_json(&list);
        let titles: Vec<&str> = groups.iter().map(|g| g["title"].as_str().unwrap()).collect();
        assert_eq!(titles, vec!["Currently Producing Audio", "Apps", "Processes"]);
        let active: Vec<&str> = groups[0]["processes"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
        assert_eq!(active, vec!["Firefox", "Spotify"], "sorted without regard to case");
        assert_eq!(groups[1]["id"], "app");
        assert_eq!(groups[2]["id"], "process");
    }

    #[test]
    fn empty_groups_are_left_out_and_no_programs_means_no_groups() {
        assert!(groups_json(&[]).is_empty());
        let groups = groups_json(&[process(7, "mpv", false, false)]);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0]["id"], "process");
    }

    #[test]
    fn an_entry_carries_the_fields_the_host_reads_and_omits_the_absent_ones() {
        let mut browser = process(42, "Chromium", true, true);
        browser.app_id = Some("chromium.desktop".to_string());
        browser.icon_data_url = Some("data:image/png;base64,AAAA".to_string());
        let groups = groups_json(&[browser, process(43, "Plain", true, true)]);
        let first = &groups[0]["processes"][0];
        assert_eq!((first["id"].clone(), first["kind"].clone(), first["audioActive"].clone()), (json!(42), json!("app"), json!(true)));
        assert_eq!(first["bundleId"], "chromium.desktop");
        assert_eq!(first["iconDataUrl"], "data:image/png;base64,AAAA");
        let plain = &groups[0]["processes"][1];
        assert!(plain.get("bundleId").is_none() && plain.get("iconDataUrl").is_none());
    }
}
