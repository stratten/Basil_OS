//! Live checks of system-audio capture against the real audio stack. They play audible tones and need an output device, so they are ignored by default; run them on a Windows machine with
//! `cargo test live_system_audio -- --ignored --nocapture --test-threads=1`.

use crate::audio_sessions::list_programs;
use crate::system_audio::open_system_audio;
use basil_helper_core::platform::{PcmChunk, SystemAudioTarget};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const TONE_RATE: u32 = 48_000;

/// A mono 16-bit sine at a quiet level, long enough that it is still playing when every check has run.
fn write_tone(path: &Path, hz: f32, seconds: u32) {
    let frames = TONE_RATE * seconds;
    let mut bytes = Vec::with_capacity(44 + frames as usize * 2);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + frames * 2).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&TONE_RATE.to_le_bytes());
    bytes.extend_from_slice(&(TONE_RATE * 2).to_le_bytes());
    bytes.extend_from_slice(&2u16.to_le_bytes());
    bytes.extend_from_slice(&16u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&(frames * 2).to_le_bytes());
    for n in 0..frames {
        let value = (0.2 * (2.0 * std::f32::consts::PI * hz * n as f32 / TONE_RATE as f32).sin() * 32767.0) as i16;
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    std::fs::write(path, bytes).expect("write tone");
}

fn play(path: &Path) -> Child {
    Command::new("powershell")
        .args(["-NoProfile", "-Command", &format!("(New-Object Media.SoundPlayer '{}').PlaySync()", path.display())])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start a player")
}

/// The amplitude of the `hz` component of `samples` (Goertzel).
fn amplitude(samples: &[f32], rate: u32, hz: f32) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let coefficient = 2.0 * (2.0 * std::f32::consts::PI * hz / rate as f32).cos();
    let (mut previous, mut before) = (0.0f32, 0.0f32);
    for sample in samples {
        let current = sample + coefficient * previous - before;
        before = previous;
        previous = current;
    }
    let power = previous * previous + before * before - coefficient * previous * before;
    2.0 * power.max(0.0).sqrt() / samples.len() as f32
}

struct Heard {
    mono: Vec<f32>,
    rate: u32,
    chunks: usize,
}

/// Captures `target` for `seconds` and returns what arrived, mixed down to mono.
fn listen(target: &SystemAudioTarget, seconds: f32) -> Result<Heard, String> {
    let chunks: Arc<Mutex<Vec<PcmChunk>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_chunks = chunks.clone();
    let failures: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink_failures = failures.clone();
    let capture = open_system_audio(target, Box::new(move |chunk| sink_chunks.lock().unwrap().push(chunk)), Box::new(move |message| sink_failures.lock().unwrap().push(message)))?;
    std::thread::sleep(Duration::from_secs_f32(seconds));
    drop(capture);
    assert!(failures.lock().unwrap().is_empty(), "a failure was reported during normal use: {:?}", failures.lock().unwrap());
    let chunks = chunks.lock().unwrap();
    let rate = chunks.first().map(|c| c.sample_rate_hz).unwrap_or(TONE_RATE);
    let mono = chunks
        .iter()
        .flat_map(|chunk| chunk.samples.chunks(usize::from(chunk.channels.max(1))).map(|frame| frame.iter().sum::<f32>() / frame.len() as f32).collect::<Vec<_>>())
        .collect();
    Ok(Heard { mono, rate, chunks: chunks.len() })
}

fn check(name: &str, passed: bool, detail: String) -> bool {
    println!("{}  {name}  [{detail}]", if passed { "PASS" } else { "FAIL" });
    passed
}

#[test]
#[ignore = "plays audible tones and needs an output device"]
fn live_system_audio() {
    let directory = std::env::temp_dir().join("basil-live-system-audio");
    std::fs::create_dir_all(&directory).unwrap();
    let (low_path, high_path) = (directory.join("tone440.wav"), directory.join("tone880.wav"));
    write_tone(&low_path, 440.0, 40);
    write_tone(&high_path, 880.0, 40);
    let mut low = play(&low_path);
    let mut high = play(&high_path);
    std::thread::sleep(Duration::from_secs(3));
    let mut ok = true;

    let programs = list_programs().expect("list programs");
    println!("listed {} programs: {:?}", programs.len(), programs.iter().map(|p| (p.pid, p.name.as_str(), p.audio_active)).collect::<Vec<_>>());
    let find = |pid: u32| programs.iter().find(|p| p.pid == pid);
    ok &= check("the 440 Hz player is listed under its process id", find(low.id()).is_some(), format!("pid {}", low.id()));
    ok &= check("the 880 Hz player is listed under its process id", find(high.id()).is_some(), format!("pid {}", high.id()));
    ok &= check("a playing program is marked as producing audio", find(low.id()).map(|p| p.audio_active).unwrap_or(false), String::new());
    ok &= check("Basil's own process is not listed", find(std::process::id()).is_none(), String::new());

    let everything = listen(&SystemAudioTarget::GlobalOutput, 3.0).expect("all-output capture");
    let (a440, a880) = (amplitude(&everything.mono, everything.rate, 440.0), amplitude(&everything.mono, everything.rate, 880.0));
    ok &= check("all-output capture carries both tones", a440 > 0.02 && a880 > 0.02, format!("440={a440:.4} 880={a880:.4} rate={} chunks={}", everything.rate, everything.chunks));

    let only_low = listen(&SystemAudioTarget::Process { pid: low.id(), name: "powershell".to_string() }, 3.0).expect("program capture");
    let (l440, l880) = (amplitude(&only_low.mono, only_low.rate, 440.0), amplitude(&only_low.mono, only_low.rate, 880.0));
    ok &= check("only-440: the chosen program's tone is captured", l440 > 0.02, format!("440={l440:.4} rate={}", only_low.rate));
    ok &= check("only-440: the other program's tone is not", l880 < l440 / 50.0, format!("880={l880:.6}"));

    let only_high = listen(&SystemAudioTarget::Process { pid: high.id(), name: "powershell".to_string() }, 3.0).expect("program capture");
    let (h440, h880) = (amplitude(&only_high.mono, only_high.rate, 440.0), amplitude(&only_high.mono, only_high.rate, 880.0));
    ok &= check("only-880: the chosen program's tone is captured", h880 > 0.02, format!("880={h880:.4}"));
    ok &= check("only-880: the other program's tone is not", h440 < h880 / 50.0, format!("440={h440:.6}"));

    let gone = open_system_audio(&SystemAudioTarget::Process { pid: 0xFFFF_FFF0, name: "nothing".to_string() }, Box::new(|_| {}), Box::new(|_| {}));
    ok &= check("choosing a program that is not running is an error", matches!(&gone, Err(message) if message.contains("no longer running")), format!("{:?}", gone.as_ref().err()));

    let _ = low.kill();
    let _ = high.kill();
    let _ = low.wait();
    let _ = high.wait();
    std::thread::sleep(Duration::from_secs(2));
    let started = Instant::now();
    let quiet = listen(&SystemAudioTarget::GlobalOutput, 2.0).expect("quiet capture");
    let seconds_of_audio = quiet.mono.len() as f32 / quiet.rate as f32;
    ok &= check("a quiet stretch is filled with silence so the timeline keeps real time", seconds_of_audio > 1.5 && seconds_of_audio < 2.6, format!("{seconds_of_audio:.2} s of audio in {:.2} s", started.elapsed().as_secs_f32()));
    let peak = quiet.mono.iter().fold(0.0f32, |peak, sample| peak.max(sample.abs()));
    ok &= check("the filled stretch is silent", peak < 0.01, format!("peak {peak:.5}"));

    let _ = std::fs::remove_dir_all(&directory);
    assert!(ok, "a live system-audio check failed; see the FAIL lines above");
}
