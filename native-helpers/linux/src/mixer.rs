//! Sums the audio of several capture streams into one mono signal.
//!
//! One program can play through several PipeWire streams at once (a browser has one per tab with sound), and a stream can start or stop in the middle of a recording. Each stream's audio is turned to mono at the mixing rate and queued; the owner drains the queues on a short timer, and the drained blocks are added sample by sample. Streams do not deliver in lockstep, so two sources can end up a few milliseconds apart, which does not matter for speech.

use basil_helper_core::platform::{PcmChunk, PcmSink};
use basil_helper_core::resample::{mix_to_mono, StreamResampler};
use std::collections::HashMap;

/// The rate every source is brought to before summing; the stream manager resamples the mix down to the host's rate.
pub const MIX_RATE_HZ: u32 = 48_000;

struct Source {
    resampler: Option<(u32, StreamResampler)>,
    pending: Vec<f32>,
}

pub struct Mixer {
    sources: HashMap<u32, Source>,
    sink: PcmSink,
}

impl Mixer {
    pub fn new(sink: PcmSink) -> Self {
        Self { sources: HashMap::new(), sink }
    }

    /// Queues a block from the stream `source`. A block with no samples, no channels, or no rate is ignored.
    pub fn push(&mut self, source: u32, chunk: &PcmChunk) {
        if chunk.samples.is_empty() || chunk.channels == 0 || chunk.sample_rate_hz == 0 {
            return;
        }
        let mono = mix_to_mono(&chunk.samples, usize::from(chunk.channels));
        let entry = self.sources.entry(source).or_insert_with(|| Source { resampler: None, pending: Vec::new() });
        if chunk.sample_rate_hz == MIX_RATE_HZ {
            entry.pending.extend(mono);
            return;
        }
        if entry.resampler.as_ref().map(|(rate, _)| *rate) != Some(chunk.sample_rate_hz) {
            entry.resampler = Some((chunk.sample_rate_hz, StreamResampler::new(chunk.sample_rate_hz, MIX_RATE_HZ)));
        }
        if let Some((_, resampler)) = entry.resampler.as_mut() {
            entry.pending.extend(resampler.push(&mono));
        }
    }

    /// Sums everything queued so far into one block for the sink, stamped `now_us`. Shorter queues are padded with silence; the sum is clipped to full scale. Nothing is sent when nothing is queued.
    pub fn drain(&mut self, now_us: u64) {
        let length = self.sources.values().map(|s| s.pending.len()).max().unwrap_or(0);
        if length == 0 {
            return;
        }
        let mut mixed = vec![0.0f32; length];
        for source in self.sources.values_mut() {
            for (slot, sample) in mixed.iter_mut().zip(source.pending.drain(..)) {
                *slot += sample;
            }
        }
        for sample in &mut mixed {
            *sample = sample.clamp(-1.0, 1.0);
        }
        (self.sink)(PcmChunk { samples: mixed, channels: 1, sample_rate_hz: MIX_RATE_HZ, timestamp_us: now_us });
    }

    /// Flushes what every source has queued (so the leaving source's last audio is not lost), then forgets `source`.
    pub fn remove(&mut self, source: u32, now_us: u64) {
        self.drain(now_us);
        self.sources.remove(&source);
    }

    #[cfg(test)]
    pub fn source_count(&self) -> usize {
        self.sources.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    type Blocks = Arc<Mutex<Vec<(Vec<f32>, u64)>>>;

    fn new_mixer() -> (Mixer, Blocks) {
        let blocks: Blocks = Arc::new(Mutex::new(Vec::new()));
        let log = blocks.clone();
        let sink: PcmSink = Box::new(move |chunk| {
            assert_eq!((chunk.channels, chunk.sample_rate_hz), (1, MIX_RATE_HZ));
            log.lock().unwrap().push((chunk.samples, chunk.timestamp_us));
        });
        (Mixer::new(sink), blocks)
    }

    fn mono(samples: Vec<f32>, rate: u32) -> PcmChunk {
        PcmChunk { samples, channels: 1, sample_rate_hz: rate, timestamp_us: 0 }
    }

    #[test]
    fn two_streams_are_added_and_the_shorter_is_padded_with_silence() {
        let (mut mixer, blocks) = new_mixer();
        mixer.push(1, &mono(vec![0.25, 0.25, 0.25], MIX_RATE_HZ));
        mixer.push(2, &mono(vec![0.5], MIX_RATE_HZ));
        mixer.drain(99);
        assert_eq!(blocks.lock().unwrap().as_slice(), &[(vec![0.75, 0.25, 0.25], 99)]);
        mixer.drain(100);
        assert_eq!(blocks.lock().unwrap().len(), 1, "an empty queue sends nothing");
    }

    #[test]
    fn a_loud_sum_is_clipped_not_wrapped() {
        let (mut mixer, blocks) = new_mixer();
        mixer.push(1, &mono(vec![0.9, -0.9], MIX_RATE_HZ));
        mixer.push(2, &mono(vec![0.9, -0.9], MIX_RATE_HZ));
        mixer.drain(0);
        assert_eq!(blocks.lock().unwrap()[0].0, vec![1.0, -1.0]);
    }

    #[test]
    fn stereo_is_downmixed_and_other_rates_are_brought_to_the_mixing_rate() {
        let (mut mixer, blocks) = new_mixer();
        mixer.push(1, &PcmChunk { samples: vec![0.2, 0.6, 0.2, 0.6], channels: 2, sample_rate_hz: MIX_RATE_HZ, timestamp_us: 0 });
        mixer.drain(0);
        let downmixed = blocks.lock().unwrap()[0].0.clone();
        assert!(downmixed.len() == 2 && downmixed.iter().all(|s| (s - 0.4).abs() < 1e-6), "{downmixed:?}");

        let (mut slow, slow_blocks) = new_mixer();
        slow.push(7, &mono(vec![0.1; 480], 24_000));
        slow.drain(0);
        let produced = slow_blocks.lock().unwrap()[0].0.len();
        assert!((920..=1000).contains(&produced), "480 samples at 24 kHz become about 960 at 48 kHz, got {produced}");
    }

    #[test]
    fn a_leaving_stream_has_its_last_audio_flushed_and_is_forgotten() {
        let (mut mixer, blocks) = new_mixer();
        mixer.push(1, &mono(vec![0.1, 0.1], MIX_RATE_HZ));
        mixer.push(2, &mono(vec![0.2, 0.2], MIX_RATE_HZ));
        assert_eq!(mixer.source_count(), 2);
        mixer.remove(1, 5);
        assert_eq!(mixer.source_count(), 1);
        let first = blocks.lock().unwrap()[0].0.clone();
        assert!(first.iter().all(|s| (s - 0.3).abs() < 1e-6), "{first:?}");
        mixer.push(2, &mono(vec![0.2], MIX_RATE_HZ));
        mixer.drain(6);
        assert_eq!(blocks.lock().unwrap()[1].0, vec![0.2]);
    }

    #[test]
    fn unusable_blocks_are_ignored() {
        let (mut mixer, blocks) = new_mixer();
        mixer.push(1, &mono(vec![], MIX_RATE_HZ));
        mixer.push(1, &PcmChunk { samples: vec![0.5], channels: 0, sample_rate_hz: MIX_RATE_HZ, timestamp_us: 0 });
        mixer.push(1, &mono(vec![0.5], 0));
        mixer.drain(0);
        assert!(blocks.lock().unwrap().is_empty());
        assert_eq!(mixer.source_count(), 0, "an ignored block does not even register its stream");
    }
}
