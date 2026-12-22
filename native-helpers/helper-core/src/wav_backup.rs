//! The recovery copy of a system-audio capture: a 16-bit mono PCM WAV file that grows while the capture runs.
//!
//! The header carries the data length, which is only known at the end. So the header is rewritten about once a second of audio, and a helper that is killed mid-recording leaves a file a player can still open, up to the last refresh.

use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const HEADER_BYTES: u32 = 44;
const BYTES_PER_SAMPLE: u32 = 2;

pub struct WavBackup {
    writer: Option<BufWriter<File>>,
    path: PathBuf,
    sample_rate_hz: u32,
    data_bytes: u32,
    bytes_since_refresh: u32,
}

fn header(sample_rate_hz: u32, data_bytes: u32) -> [u8; HEADER_BYTES as usize] {
    let mut bytes = [0u8; HEADER_BYTES as usize];
    bytes[0..4].copy_from_slice(b"RIFF");
    bytes[4..8].copy_from_slice(&(HEADER_BYTES - 8 + data_bytes).to_le_bytes());
    bytes[8..16].copy_from_slice(b"WAVEfmt ");
    bytes[16..20].copy_from_slice(&16u32.to_le_bytes());
    bytes[20..22].copy_from_slice(&1u16.to_le_bytes());
    bytes[22..24].copy_from_slice(&1u16.to_le_bytes());
    bytes[24..28].copy_from_slice(&sample_rate_hz.to_le_bytes());
    bytes[28..32].copy_from_slice(&(sample_rate_hz * BYTES_PER_SAMPLE).to_le_bytes());
    bytes[32..34].copy_from_slice(&(BYTES_PER_SAMPLE as u16).to_le_bytes());
    bytes[34..36].copy_from_slice(&16u16.to_le_bytes());
    bytes[36..40].copy_from_slice(b"data");
    bytes[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    bytes
}

impl WavBackup {
    /// Creates the file (and fails if its folder cannot be written) with an empty data section.
    pub fn create(path: &Path, sample_rate_hz: u32) -> std::io::Result<Self> {
        let mut writer = BufWriter::new(File::create(path)?);
        writer.write_all(&header(sample_rate_hz, 0))?;
        writer.flush()?;
        Ok(Self { writer: Some(writer), path: path.to_path_buf(), sample_rate_hz, data_bytes: 0, bytes_since_refresh: 0 })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends mono float samples in -1.0..=1.0 as 16-bit integers; louder samples are clipped.
    pub fn write_samples(&mut self, samples: &[f32]) -> std::io::Result<()> {
        let Some(writer) = self.writer.as_mut() else { return Ok(()) };
        let mut bytes = Vec::with_capacity(samples.len() * BYTES_PER_SAMPLE as usize);
        for sample in samples {
            let value = (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16;
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        writer.write_all(&bytes)?;
        let written = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        self.data_bytes = self.data_bytes.saturating_add(written);
        self.bytes_since_refresh = self.bytes_since_refresh.saturating_add(written);
        if self.bytes_since_refresh >= self.sample_rate_hz * BYTES_PER_SAMPLE {
            self.refresh_header()?;
        }
        Ok(())
    }

    fn refresh_header(&mut self) -> std::io::Result<()> {
        let Some(writer) = self.writer.as_mut() else { return Ok(()) };
        writer.flush()?;
        writer.seek(SeekFrom::Start(0))?;
        writer.write_all(&header(self.sample_rate_hz, self.data_bytes))?;
        writer.flush()?;
        writer.seek(SeekFrom::End(0))?;
        self.bytes_since_refresh = 0;
        Ok(())
    }

    /// Writes the final header and closes the file. Safe to call more than once.
    pub fn finish(&mut self) -> std::io::Result<()> {
        let result = self.refresh_header();
        self.writer = None;
        result
    }
}

impl Drop for WavBackup {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        std::env::temp_dir().join(format!("basil-wav-{label}-{}-{nanos}.wav", std::process::id()))
    }

    fn u32_at(bytes: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
    }

    #[test]
    fn a_finished_file_has_a_header_that_matches_its_audio() {
        let path = temp_path("finished");
        let mut wav = WavBackup::create(&path, 16_000).unwrap();
        wav.write_samples(&[0.0, 0.5, -0.5, 1.0]).unwrap();
        wav.finish().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).ok();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(u32_at(&bytes, 24), 16_000);
        assert_eq!(u32_at(&bytes, 40), 8);
        assert_eq!(u32_at(&bytes, 4), 36 + 8);
        assert_eq!(bytes.len(), 44 + 8);
        let samples: Vec<i16> = bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        assert_eq!(samples, vec![0, 16384, -16384, 32767]);
    }

    #[test]
    fn samples_beyond_full_scale_are_clipped_not_wrapped() {
        let path = temp_path("clip");
        let mut wav = WavBackup::create(&path, 8_000).unwrap();
        wav.write_samples(&[3.0, -3.0]).unwrap();
        drop(wav);
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).ok();
        let samples: Vec<i16> = bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        assert_eq!(samples, vec![32767, -32767]);
    }

    #[test]
    fn a_file_that_is_still_open_is_readable_after_each_second_of_audio() {
        let path = temp_path("midway");
        let mut wav = WavBackup::create(&path, 100).unwrap();
        wav.write_samples(&vec![0.25; 100]).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(u32_at(&bytes, 40), 200, "the header was refreshed once a full second was written");
        assert_eq!(bytes.len(), 44 + 200);
        wav.write_samples(&[0.25; 10]).unwrap();
        wav.finish().unwrap();
        wav.finish().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).ok();
        assert_eq!(u32_at(&bytes, 40), 220);
    }

    #[test]
    fn a_folder_that_cannot_be_written_is_an_error_up_front() {
        let path = std::env::temp_dir().join("basil-no-such-folder-for-wav").join("x.wav");
        assert!(WavBackup::create(&path, 16_000).is_err());
    }
}
