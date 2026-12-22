//! Small process facts both display paths need: what a running program is called, and the clock.

pub fn unix_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// The names a process goes by, most specific first: the file name of its executable (the real program behind a wrapper script or an interpreter is not followed), then its `comm` name. Empty when the process is gone or unreadable.
pub fn process_names(pid: u32) -> Vec<String> {
    if pid == 0 {
        return Vec::new();
    }
    let mut names = Vec::new();
    if let Ok(exe) = std::fs::read_link(format!("/proc/{pid}/exe")) {
        if let Some(name) = exe.file_name().and_then(|n| n.to_str()) {
            names.push(name.to_string());
        }
    }
    if let Ok(comm) = std::fs::read_to_string(format!("/proc/{pid}/comm")) {
        let comm = comm.trim().to_string();
        if !comm.is_empty() && !names.contains(&comm) {
            names.push(comm);
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_has_a_name_and_pid_zero_has_none() {
        assert!(!process_names(std::process::id()).is_empty());
        assert!(process_names(0).is_empty());
    }

    #[test]
    fn the_clock_is_after_2020() {
        assert!(unix_ms() > 1_577_836_800_000);
    }
}
