//! Converts whatever the capture device delivers (any channel count, any rate) to the mono float32 stream the host asks for.

/// Averages interleaved channels to mono.
pub fn mix_to_mono(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// A streaming area-average resampler: each output sample is the mean of the input span it covers, which also low-passes enough for speech when decimating, for example 48 kHz to 16 kHz.
pub struct StreamResampler {
    /// Input samples per output sample.
    ratio: f64,
    /// Start of the next output sample, in samples from the start of `pending`.
    position: f64,
    pending: Vec<f32>,
}

impl StreamResampler {
    pub fn new(input_rate_hz: u32, output_rate_hz: u32) -> Self {
        let output = output_rate_hz.max(1);
        Self { ratio: f64::from(input_rate_hz.max(1)) / f64::from(output), position: 0.0, pending: Vec::new() }
    }

    pub fn is_passthrough(&self) -> bool {
        (self.ratio - 1.0).abs() < f64::EPSILON
    }

    pub fn push(&mut self, mono: &[f32]) -> Vec<f32> {
        if self.is_passthrough() {
            return mono.to_vec();
        }
        self.pending.extend_from_slice(mono);
        let mut out = Vec::with_capacity((mono.len() as f64 / self.ratio) as usize + 1);
        while self.position + self.ratio <= self.pending.len() as f64 {
            let start = self.position;
            let end = start + self.ratio;
            let first = start.floor() as usize;
            let last = end.ceil() as usize;
            let mut sum = 0.0f64;
            for index in first..last {
                let left = (index as f64).max(start);
                let right = ((index + 1) as f64).min(end);
                sum += f64::from(self.pending[index]) * (right - left);
            }
            out.push((sum / self.ratio) as f32);
            self.position = end;
        }
        let consumed = self.position.floor() as usize;
        if consumed > 0 {
            self.pending.drain(..consumed);
            self.position -= consumed as f64;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_is_averaged_and_mono_is_untouched() {
        assert_eq!(mix_to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(mix_to_mono(&[0.25, -0.25], 1), vec![0.25, -0.25]);
        assert_eq!(mix_to_mono(&[1.0, 1.0, 1.0, 9.0], 3), vec![1.0]);
    }

    #[test]
    fn forty_eight_to_sixteen_kilohertz_keeps_a_third_of_the_samples() {
        let mut resampler = StreamResampler::new(48_000, 16_000);
        let out = resampler.push(&[0.3; 4800]);
        assert_eq!(out.len(), 1600);
        assert!(out.iter().all(|s| (s - 0.3).abs() < 1e-6));
    }

    #[test]
    fn chunk_boundaries_do_not_change_the_output() {
        let signal: Vec<f32> = (0..9_600).map(|i| ((i as f32) * 0.01).sin()).collect();
        let mut whole = StreamResampler::new(44_100, 16_000);
        let expected = whole.push(&signal);
        let mut chunked = StreamResampler::new(44_100, 16_000);
        let mut actual = Vec::new();
        for chunk in signal.chunks(441) {
            actual.extend(chunked.push(chunk));
        }
        assert_eq!(actual.len(), expected.len());
        for (a, e) in actual.iter().zip(&expected) {
            assert!((a - e).abs() < 1e-5);
        }
    }

    #[test]
    fn a_tone_below_the_new_nyquist_keeps_its_amplitude_and_a_tone_above_is_attenuated() {
        let tone = |hz: f32| -> Vec<f32> { (0..48_000).map(|i| (2.0 * std::f32::consts::PI * hz * i as f32 / 48_000.0).sin()).collect() };
        let peak = |samples: &[f32]| samples.iter().skip(100).fold(0.0f32, |m, s| m.max(s.abs()));
        let low = StreamResampler::new(48_000, 16_000).push(&tone(440.0));
        let high = StreamResampler::new(48_000, 16_000).push(&tone(20_000.0));
        assert!(peak(&low) > 0.95);
        assert!(peak(&high) < 0.3);
    }

    #[test]
    fn matching_rates_pass_through_and_upsampling_still_fills_the_output() {
        let mut same = StreamResampler::new(16_000, 16_000);
        assert_eq!(same.push(&[0.1, 0.2]), vec![0.1, 0.2]);
        let mut up = StreamResampler::new(8_000, 16_000);
        assert_eq!(up.push(&[1.0; 100]).len(), 200);
        assert!(StreamResampler::new(16_000, 16_000).push(&[]).is_empty());
    }
}
