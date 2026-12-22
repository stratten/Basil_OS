import { describe, expect, it } from 'vitest';
import type { BackendApiClient } from '../backend/backendApiClient';
import { MeetingSession } from './meetingSession';
import { MeetingStartupController } from './meetingStartup';

describe('MeetingStartupController.initialize', () => {
  it('makes system audio available before the transcription models finish loading', async () => {
    const session = new MeetingSession(false, { changed: () => {}, transcriptChanged: () => {}, meterChanged: () => {} });
    let releaseSettings: (() => void) | undefined;
    const api = {
      getJson: () => new Promise((resolve) => { releaseSettings = () => resolve({ settings: { live_transcription_by_default: false } }); }),
      requestRaw: async () => ({ status: 200, data: {} }),
    } as unknown as BackendApiClient;
    let refreshed = 0;
    const controller = new MeetingStartupController(session, api, {
      sendControlToActiveSockets: () => {},
      refreshAudioProcesses: async () => {
        refreshed += 1;
        session.vm.isSystemAudioAvailable = true;
      },
    });

    const done = controller.initialize();
    expect(refreshed).toBe(1);
    expect(session.vm.isSystemAudioAvailable).toBe(true);
    expect(session.vm.transcriptionState).toBe('loadingModels');

    releaseSettings?.();
    await done;
    expect(refreshed).toBe(1);
  });
});
