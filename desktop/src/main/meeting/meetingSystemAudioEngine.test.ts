import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingSession } from './meetingSession';
import { MeetingSystemAudioEngine, type SystemAudioHelperDeps } from './meetingSystemAudioEngine';

function newSession(): MeetingSession {
  return new MeetingSession(false, { changed: () => {}, transcriptChanged: () => {}, meterChanged: () => {} });
}

function deps(listProcesses: SystemAudioHelperDeps['listProcesses']): SystemAudioHelperDeps {
  return { listProcesses } as unknown as SystemAudioHelperDeps;
}

const events = { chunk: () => {}, recorderFailed: () => {}, elapsedSeconds: () => 0 };

const groups = [{ id: 'active-audio', title: 'Currently Producing Audio', processes: [{ id: 4242, name: 'Spotify', audioActive: true }] }];

describe('MeetingSystemAudioEngine.activate', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['darwin', 'win32', 'linux'])('is available on %s whenever the helper can list programs', async (platform) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const session = newSession();
      const engine = new MeetingSystemAudioEngine(session, deps(async () => groups), events);
      await engine.activate();
      expect(session.vm.isSystemAudioAvailable).toBe(true);
      expect(session.vm.availableAudioProcesses).toEqual(groups);
      engine.dispose();
    } finally {
      if (original) Object.defineProperty(process, 'platform', original);
    }
  });

  it('is withdrawn when the helper cannot list programs on this machine', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = newSession();
    const engine = new MeetingSystemAudioEngine(session, deps(async () => { throw new Error('could not connect to PipeWire (is it running?)'); }), events);
    await engine.activate();
    expect(session.vm.isSystemAudioAvailable).toBe(false);
    expect(session.vm.availableAudioProcesses).toEqual([]);
    engine.dispose();
  });

  it('keeps refreshing the list while no program is chosen, and stops once one is', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const session = newSession();
    const engine = new MeetingSystemAudioEngine(session, deps(async () => { calls += 1; return groups; }), events);
    await engine.activate();
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(calls).toBeGreaterThanOrEqual(3);
    engine.setSelectedProcess({ id: 4242, name: 'Spotify' });
    const before = calls;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toBe(before);
    engine.dispose();
  });

  it('does not mark the feature unavailable when a later refresh fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let fail = false;
    const session = newSession();
    const engine = new MeetingSystemAudioEngine(session, deps(async () => { if (fail) throw new Error('helper restarting'); return groups; }), events);
    await engine.activate();
    fail = true;
    expect(await engine.refreshProcesses()).toBe(false);
    expect(session.vm.isSystemAudioAvailable).toBe(true);
    expect(session.vm.availableAudioProcesses).toEqual(groups);
    engine.dispose();
  });
});
