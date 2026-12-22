import { describe, expect, it } from 'vitest';
import {
  audioMimeType,
  formatDuration,
  formatFileSize,
  initialUploadState,
  parseAfinfoDuration,
  transcriptionFromResponse,
  uploadSnapshotPayload,
} from './audioFileUploadLogic';

describe('formatFileSize matches ByteCountFormatter', () => {
  const cases: Array<[number, string]> = [
    [0, 'Zero KB'],
    [1, '0 KB'],
    [499, '0 KB'],
    [500, '1 KB'],
    [1500, '2 KB'],
    [52_300, '52 KB'],
    [999_499, '999 KB'],
    [999_500, '1 MB'],
    [1_234_567, '1.2 MB'],
    [1_250_000, '1.3 MB'],
    [2_040_000, '2 MB'],
    [2_050_000, '2.1 MB'],
    [99_950_000, '100 MB'],
    [123_456_789, '123.5 MB'],
    [1_234_567_890, '1,234.6 MB'],
    [45_678_901_234, '45,678.9 MB'],
  ];
  it.each(cases)('%d bytes', (bytes, expected) => expect(formatFileSize(bytes)).toBe(expected));
});

describe('formatDuration matches DateComponentsFormatter', () => {
  const cases: Array<[number | null, string | null]> = [
    [null, null],
    [0, null],
    [0.4, '0s'],
    [1.6, '1s'],
    [59.6, '59s'],
    [60, '1m'],
    [61.4, '1m 1s'],
    [3599.6, '59m 59s'],
    [3600, '1h'],
    [3661.2, '1h 1m 1s'],
    [90_061, '25h 1m 1s'],
  ];
  it.each(cases)('%s seconds', (seconds, expected) => expect(formatDuration(seconds)).toBe(expected));
});

describe('upload helpers', () => {
  it('builds the snapshot the page reads', () => {
    const state = { ...initialUploadState(), selectedFilePath: '/Users/me/Audio/Call notes.m4a', fileSize: '1.2 MB', fileDuration: 61.4, showError: false, errorMessage: 'stale' };
    expect(uploadSnapshotPayload(state)).toEqual({
      hasSelectedFile: true,
      selectedFileName: 'Call notes.m4a',
      fileSizeDisplay: '1.2 MB',
      fileDurationDisplay: '1m 1s',
      description: '',
      selectedLanguage: 'auto',
      isUploading: false,
      uploadStatus: 'Preparing upload...',
      transcriptionResult: null,
      canUpload: true,
      errorMessage: null,
    });
    expect(uploadSnapshotPayload(initialUploadState())).toMatchObject({ hasSelectedFile: false, selectedFileName: null, canUpload: false });
  });

  it('reads the afinfo duration line', () => {
    expect(parseAfinfoDuration('File: x.wav\nestimated duration: 12.345678 sec\naudio bytes: 1')).toBeCloseTo(12.345678);
    expect(parseAfinfoDuration('Couldn’t open the file')).toBeNull();
  });

  it('uses the response text field, or the whole body', () => {
    expect(transcriptionFromResponse('{"text":"Hello there","duration":3.2}')).toBe('Hello there');
    expect(transcriptionFromResponse('{"detail":"x"}')).toBe('{"detail":"x"}');
    expect(transcriptionFromResponse('plain words')).toBe('plain words');
  });

  it('maps the upload content types', () => {
    expect(audioMimeType('MP3')).toBe('audio/mpeg');
    expect(audioMimeType('ogg')).toBe('audio/ogg');
    expect(audioMimeType('mov')).toBe('application/octet-stream');
  });
});
