use std::collections::HashMap;

pub const AUDIO_FRAME_MAGIC: u32 = 0x414C_5342; // "BSLA" little-endian
pub const AUDIO_FRAME_HEADER_BYTES: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ModifierKey {
    Option,
    Command,
    Control,
    Shift,
}

impl ModifierKey {
    pub fn from_str(raw: &str) -> Option<Self> {
        match raw.to_ascii_lowercase().as_str() {
            "option" | "alt" => Some(Self::Option),
            "command" | "cmd" | "meta" | "super" => Some(Self::Command),
            "control" | "ctrl" => Some(Self::Control),
            "shift" => Some(Self::Shift),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Option => "option",
            Self::Command => "command",
            Self::Control => "control",
            Self::Shift => "shift",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DoublePressEvent {
    DoublePress { modifier: ModifierKey, timestamp_ms: i64 },
    Release { modifier: ModifierKey, hold_duration_ms: i64 },
}

#[derive(Debug, Clone)]
pub struct DoublePressFsm {
    pub default_threshold_ms: i64,
    thresholds_ms: HashMap<ModifierKey, i64>,
    last_press_ms: HashMap<ModifierKey, i64>,
    active_hold_start_ms: HashMap<ModifierKey, i64>,
}

impl DoublePressFsm {
    pub fn new(default_threshold_ms: i64) -> Self {
        Self {
            default_threshold_ms,
            thresholds_ms: HashMap::new(),
            last_press_ms: HashMap::new(),
            active_hold_start_ms: HashMap::new(),
        }
    }

    pub fn set_threshold(&mut self, modifier: ModifierKey, threshold_ms: i64) {
        self.thresholds_ms.insert(modifier, threshold_ms);
    }

    pub fn handle_key_down(&mut self, modifier: ModifierKey, timestamp_ms: i64) -> Option<DoublePressEvent> {
        let threshold = *self.thresholds_ms.get(&modifier).unwrap_or(&self.default_threshold_ms);
        if let Some(prev) = self.last_press_ms.get(&modifier).copied() {
            if timestamp_ms - prev <= threshold {
                self.last_press_ms.remove(&modifier);
                self.active_hold_start_ms.insert(modifier, timestamp_ms);
                return Some(DoublePressEvent::DoublePress { modifier, timestamp_ms });
            }
        }
        self.last_press_ms.insert(modifier, timestamp_ms);
        None
    }

    pub fn handle_key_up(&mut self, modifier: ModifierKey, timestamp_ms: i64) -> Option<DoublePressEvent> {
        let started_at = self.active_hold_start_ms.remove(&modifier)?;
        let hold_duration_ms = (timestamp_ms - started_at).max(0);
        Some(DoublePressEvent::Release { modifier, hold_duration_ms })
    }

    pub fn reset(&mut self) {
        self.last_press_ms.clear();
        self.active_hold_start_ms.clear();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControllerState {
    Idle,
    Starting,
    Recording,
    Processing,
    Failed,
}

impl ControllerState {
    pub fn from_str(raw: &str) -> Option<Self> {
        match raw {
            "idle" => Some(Self::Idle),
            "starting" => Some(Self::Starting),
            "recording" => Some(Self::Recording),
            "processing" => Some(Self::Processing),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PressAction {
    Start(u64),
    CancelStartup,
    StopRecording,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseAction {
    DeferStop(u64),
    StopRecording,
    None,
}

#[derive(Debug, Clone, Default)]
pub struct TranscriptionGestureFsm {
    next_id: u64,
    owned_start: Option<(u64, bool)>,
}

impl TranscriptionGestureFsm {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn accept_press(&mut self, controller_state: ControllerState) -> PressAction {
        self.owned_start = None;
        match controller_state {
            ControllerState::Idle | ControllerState::Failed => {
                self.next_id += 1;
                let id = self.next_id;
                self.owned_start = Some((id, false));
                PressAction::Start(id)
            }
            ControllerState::Starting => PressAction::CancelStartup,
            ControllerState::Recording => PressAction::StopRecording,
            ControllerState::Processing => PressAction::None,
        }
    }

    pub fn release(
        &mut self,
        hold_duration_ms: i64,
        threshold_ms: i64,
        push_to_talk_enabled: bool,
        controller_state: ControllerState,
    ) -> ReleaseAction {
        let Some((id, _)) = self.owned_start else {
            return ReleaseAction::None;
        };
        if !push_to_talk_enabled || hold_duration_ms < threshold_ms {
            self.owned_start = None;
            return ReleaseAction::None;
        }
        match controller_state {
            ControllerState::Recording => {
                self.owned_start = None;
                ReleaseAction::StopRecording
            }
            ControllerState::Idle | ControllerState::Starting => {
                self.owned_start = Some((id, true));
                ReleaseAction::DeferStop(id)
            }
            ControllerState::Processing | ControllerState::Failed => {
                self.owned_start = None;
                ReleaseAction::None
            }
        }
    }

    pub fn consume_deferred_stop(&mut self, gesture_id: u64) -> bool {
        if let Some((id, true)) = self.owned_start {
            if id == gesture_id {
                self.owned_start = None;
                return true;
            }
        }
        false
    }

    pub fn reset(&mut self) {
        self.owned_start = None;
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BinaryAudioFrame {
    pub stream_id: u32,
    pub track: u8,
    pub channels: u8,
    pub sample_rate_hz: u32,
    pub capture_timestamp_us: u64,
    pub samples: Vec<f32>,
}

impl BinaryAudioFrame {
    pub fn encode(&self) -> Vec<u8> {
        let payload_bytes = (self.samples.len() * 4) as u32;
        let mut out = Vec::with_capacity(AUDIO_FRAME_HEADER_BYTES + payload_bytes as usize);
        out.extend_from_slice(&AUDIO_FRAME_MAGIC.to_le_bytes());
        out.extend_from_slice(&self.stream_id.to_le_bytes());
        out.push(self.track);
        out.push(self.channels);
        out.extend_from_slice(&((self.sample_rate_hz / 100) as u16).to_le_bytes());
        out.extend_from_slice(&self.capture_timestamp_us.to_le_bytes());
        out.extend_from_slice(&payload_bytes.to_le_bytes());
        for s in &self.samples {
            out.extend_from_slice(&s.to_bits().to_le_bytes());
        }
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < AUDIO_FRAME_HEADER_BYTES {
            return Err("frame too short");
        }
        let magic = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
        if magic != AUDIO_FRAME_MAGIC {
            return Err("invalid magic");
        }
        let stream_id = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
        let track = bytes[8];
        let channels = bytes[9];
        let sample_rate_hz = (u16::from_le_bytes(bytes[10..12].try_into().unwrap()) as u32) * 100;
        let capture_timestamp_us = u64::from_le_bytes(bytes[12..20].try_into().unwrap());
        let payload_bytes = u32::from_le_bytes(bytes[20..24].try_into().unwrap()) as usize;
        if payload_bytes % 4 != 0 || bytes.len() < AUDIO_FRAME_HEADER_BYTES + payload_bytes {
            return Err("invalid or truncated payload");
        }
        let mut samples = Vec::with_capacity(payload_bytes / 4);
        let mut offset = AUDIO_FRAME_HEADER_BYTES;
        while offset < AUDIO_FRAME_HEADER_BYTES + payload_bytes {
            let bits = u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
            samples.push(f32::from_bits(bits));
            offset += 4;
        }
        Ok(Self {
            stream_id,
            track,
            channels,
            sample_rate_hz,
            capture_timestamp_us,
            samples,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn double_press_and_hold_vectors_match_swift() {
        // Single tap does not trigger
        let mut fsm = DoublePressFsm::new(300);
        assert_eq!(fsm.handle_key_down(ModifierKey::Option, 1000), None);
        assert_eq!(fsm.handle_key_up(ModifierKey::Option, 1080), None);

        // Double press within 300ms triggers + release reports hold duration
        let mut fsm = DoublePressFsm::new(300);
        assert_eq!(fsm.handle_key_down(ModifierKey::Option, 1000), None);
        assert_eq!(fsm.handle_key_up(ModifierKey::Option, 1060), None);
        assert_eq!(
            fsm.handle_key_down(ModifierKey::Option, 1220),
            Some(DoublePressEvent::DoublePress { modifier: ModifierKey::Option, timestamp_ms: 1220 })
        );
        assert_eq!(
            fsm.handle_key_up(ModifierKey::Option, 1300),
            Some(DoublePressEvent::Release { modifier: ModifierKey::Option, hold_duration_ms: 80 })
        );

        // Triple press does not double-trigger
        let mut fsm = DoublePressFsm::new(300);
        assert_eq!(fsm.handle_key_down(ModifierKey::Option, 1000), None);
        assert_eq!(fsm.handle_key_up(ModifierKey::Option, 1050), None);
        assert!(matches!(fsm.handle_key_down(ModifierKey::Option, 1150), Some(DoublePressEvent::DoublePress { .. })));
        assert!(matches!(fsm.handle_key_up(ModifierKey::Option, 1200), Some(DoublePressEvent::Release { hold_duration_ms: 50, .. })));
        assert_eq!(fsm.handle_key_down(ModifierKey::Option, 1300), None);
        assert_eq!(fsm.handle_key_up(ModifierKey::Option, 1350), None);

        // Interleaved shift does not corrupt option hold
        let mut fsm = DoublePressFsm::new(300);
        assert_eq!(fsm.handle_key_down(ModifierKey::Option, 1000), None);
        assert_eq!(fsm.handle_key_up(ModifierKey::Option, 1040), None);
        assert!(matches!(fsm.handle_key_down(ModifierKey::Option, 1160), Some(DoublePressEvent::DoublePress { .. })));
        assert_eq!(fsm.handle_key_down(ModifierKey::Shift, 1250), None);
        assert_eq!(fsm.handle_key_up(ModifierKey::Shift, 1300), None);
        assert_eq!(
            fsm.handle_key_up(ModifierKey::Option, 1760),
            Some(DoublePressEvent::Release { modifier: ModifierKey::Option, hold_duration_ms: 600 })
        );
    }

    #[test]
    fn gesture_state_machine_vectors_match_swift() {
        let mut g = TranscriptionGestureFsm::new();
        assert!(matches!(g.accept_press(ControllerState::Idle), PressAction::Start(_)));
        assert_eq!(g.release(650, 400, true, ControllerState::Recording), ReleaseAction::StopRecording);

        let mut g = TranscriptionGestureFsm::new();
        let PressAction::Start(id) = g.accept_press(ControllerState::Idle) else { panic!("expected start") };
        assert_eq!(g.release(500, 400, true, ControllerState::Starting), ReleaseAction::DeferStop(id));
        assert!(g.consume_deferred_stop(id));
        assert!(!g.consume_deferred_stop(id));

        let mut g = TranscriptionGestureFsm::new();
        assert_eq!(g.accept_press(ControllerState::Starting), PressAction::CancelStartup);
        assert_eq!(g.accept_press(ControllerState::Recording), PressAction::StopRecording);
    }

    #[test]
    fn audio_frame_round_trip() {
        let frame = BinaryAudioFrame {
            stream_id: 7,
            track: 2,
            channels: 1,
            sample_rate_hz: 16_000,
            capture_timestamp_us: 123_456_789,
            samples: vec![0.0, 0.5, -0.5, 1.0],
        };
        let bytes = frame.encode();
        assert_eq!(bytes.len(), AUDIO_FRAME_HEADER_BYTES + 16);
        assert_eq!(BinaryAudioFrame::decode(&bytes).unwrap(), frame);
    }
}
