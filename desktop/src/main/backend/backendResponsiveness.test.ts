import { describe, expect, it } from 'vitest';
import { BackendResponsivenessTracker } from './backendResponsiveness';

function makeTracker(maxAutomaticRestarts = 3): BackendResponsivenessTracker {
  return new BackendResponsivenessTracker({ offerAfterSeconds: 15, restartAfterSeconds: 60, reofferAfterSeconds: 300, maxAutomaticRestarts, automaticRestartWindowSeconds: 600 });
}

function makeHealthyTracker(maxAutomaticRestarts = 3): BackendResponsivenessTracker {
  const tracker = makeTracker(maxAutomaticRestarts);
  tracker.record(true, 0);
  return tracker;
}

const offer = (unresponsiveSeconds: number) => ({ kind: 'offerRestart', unresponsiveSeconds });
const automatic = (unresponsiveSeconds: number) => ({ kind: 'restartAutomatically', unresponsiveSeconds });

describe('BackendResponsivenessTracker', () => {
  it('never acts on failures before the backend has ever answered', () => {
    const tracker = makeTracker();
    for (let second = 0; second <= 600; second += 5) expect(tracker.record(false, second)).toBeNull();
  });

  it('never acts for a healthy backend', () => {
    const tracker = makeTracker();
    for (let second = 0; second <= 600; second += 5) expect(tracker.record(true, second)).toBeNull();
  });

  it('offers a restart after fifteen seconds and restarts automatically after a minute', () => {
    const tracker = makeHealthyTracker();
    expect(tracker.record(false, 10)).toBeNull();
    expect(tracker.record(false, 24.9)).toBeNull();
    expect(tracker.record(false, 25)).toEqual(offer(15));
    expect(tracker.record(false, 30)).toBeNull();
    expect(tracker.record(false, 69.9)).toBeNull();
    expect(tracker.record(false, 70)).toEqual(automatic(60));
  });

  it('reports an automatic restart even when no offer was made first, as after the Mac slept', () => {
    const tracker = makeHealthyTracker();
    tracker.record(false, 10);
    expect(tracker.record(false, 200)).toEqual(automatic(190));
  });

  it('clears the streak on one successful probe', () => {
    const tracker = makeHealthyTracker();
    expect(tracker.record(false, 10)).toBeNull();
    expect(tracker.record(false, 20)).toBeNull();
    expect(tracker.record(true, 66)).toBeNull();
    expect(tracker.record(false, 70)).toBeNull();
    expect(tracker.record(false, 84)).toBeNull();
    expect(tracker.record(false, 85)).toEqual(offer(15));
  });

  it('reports recovery once after an offer and starts a fresh streak', () => {
    const tracker = makeHealthyTracker();
    tracker.record(false, 10);
    expect(tracker.record(false, 25)).toEqual(offer(15));
    expect(tracker.record(true, 30)).toEqual({ kind: 'recoveredAfterOffer' });
    expect(tracker.record(true, 35)).toBeNull();
    expect(tracker.record(false, 40)).toBeNull();
    expect(tracker.record(false, 54)).toBeNull();
    expect(tracker.record(false, 55)).toEqual(offer(15));
  });

  it('starts a fresh streak and forgets the offer after clearStreak', () => {
    const tracker = makeHealthyTracker();
    tracker.record(false, 10);
    expect(tracker.record(false, 70)).toEqual(automatic(60));
    tracker.clearStreak();
    expect(tracker.record(false, 100)).toBeNull();
    expect(tracker.record(false, 114)).toBeNull();
    expect(tracker.record(false, 115)).toEqual(offer(15));
  });

  it('does not report recovery for an offer that clearStreak ended', () => {
    const tracker = makeHealthyTracker();
    tracker.record(false, 10);
    tracker.record(false, 25);
    tracker.clearStreak();
    expect(tracker.record(true, 80)).toBeNull();
  });

  it('rations automatic restarts and falls back to offers', () => {
    const tracker = makeHealthyTracker(2);
    let now = 10;
    for (let index = 0; index < 2; index += 1) {
      tracker.record(false, now);
      expect(tracker.record(false, now + 60)).toEqual(automatic(60));
      tracker.clearStreak();
      now += 100;
    }
    tracker.record(false, now);
    expect(tracker.record(false, now + 15)).toEqual(offer(15));
    expect(tracker.record(false, now + 60)).toBeNull();
    expect(tracker.automaticRestartIsAllowed(now + 60)).toBe(false);
  });

  it('recovers the automatic restart allowance after the window', () => {
    const tracker = makeHealthyTracker(1);
    tracker.record(false, 10);
    expect(tracker.record(false, 70)).toEqual(automatic(60));
    tracker.clearStreak();
    expect(tracker.automaticRestartIsAllowed(100)).toBe(false);
    expect(tracker.automaticRestartIsAllowed(70 + 600)).toBe(true);
    tracker.record(false, 700);
    expect(tracker.record(false, 760)).toEqual(automatic(60));
  });

  it('re-offers only after the re-offer interval while the streak continues and the allowance is gone', () => {
    const tracker = makeHealthyTracker(0);
    tracker.record(false, 10);
    expect(tracker.record(false, 25)).toEqual(offer(15));
    expect(tracker.record(false, 324.9)).toBeNull();
    expect(tracker.record(false, 325)).toEqual(offer(315));
  });
});
