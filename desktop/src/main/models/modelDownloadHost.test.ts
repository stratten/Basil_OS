import { describe, expect, it } from 'vitest';
import { ModelDownloadEntryFilter, modelDownloadSnapshot, parseModelId, type ModelDownloadActivityEntry } from './modelDownloadHost';

const entry = (over: Partial<ModelDownloadActivityEntry>): ModelDownloadActivityEntry => ({
  modelId: 'whisper-large-v3',
  modelType: 'whisper',
  variant: 'large-v3',
  progress: 0.5,
  status: 'downloading',
  totalDownloaded: 50,
  totalSize: 100,
  message: '',
  currentFile: '',
  currentFilePercent: 0,
  filesCompleted: 0,
  totalFiles: 1,
  ...over,
});

describe('modelDownloadSnapshot', () => {
  it('summarizes progress, completion, and failure', () => {
    const downloading = modelDownloadSnapshot([entry({ message: '  Waiting for Hugging Face  ' }), entry({ modelId: 'b-1', status: 'completed', message: 'done' })], 'data:icon');
    expect(downloading).toMatchObject({ phaseMessage: 'Downloading models…', isComplete: false, quantizedPercentage: 50, appIconDataUrl: 'data:icon' });
    expect(downloading.models[0]).toEqual({ modelId: 'whisper-large-v3', status: 'downloading', progress: 50, totalDownloaded: 50, totalSize: 100, isRetrying: false, message: 'Waiting for Hugging Face' });
    expect(downloading.models[1].message).toBeNull();
    expect(modelDownloadSnapshot([entry({ status: 'skipped_installed' })], null)).toMatchObject({ phaseMessage: 'Model setup complete', isComplete: true, quantizedPercentage: 100 });
    expect(modelDownloadSnapshot([entry({ status: 'user_canceled' })], null).phaseMessage).toBe('Download needs attention');
    expect(modelDownloadSnapshot([], null)).toMatchObject({ isComplete: false, quantizedPercentage: 0 });
  });
});

describe('parseModelId', () => {
  it('splits at the first hyphen', () => {
    expect(parseModelId('whisper-large-v3')).toEqual({ modelType: 'whisper', variant: 'large-v3' });
    expect(parseModelId('nohyphen')).toBeNull();
  });
});

describe('ModelDownloadEntryFilter', () => {
  it('keeps a finished row for four seconds after it was first seen finished', () => {
    const filter = new ModelDownloadEntryFilter();
    const done = entry({ status: 'completed' });
    expect(filter.displayed([done], 0)).toHaveLength(1);
    expect(filter.displayed([done], 3_999)).toHaveLength(1);
    expect(filter.displayed([done], 4_000)).toHaveLength(0);
    expect(filter.displayed([entry({})], 5_000)).toHaveLength(1);
    expect(filter.displayed([done], 6_000)).toHaveLength(1);
    expect(filter.displayed([], 7_000)).toHaveLength(0);
    expect(filter.displayed([done], 20_000)).toHaveLength(1);
  });
});
