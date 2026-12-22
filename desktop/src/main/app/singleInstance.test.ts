import { describe, expect, it } from 'vitest';
import { basilUrlsIn, claimSingleInstance, type SingleInstanceApp } from './singleInstance';

function fakeApp(grantsLock: boolean) {
  const listeners: Array<(event: unknown, argv: string[]) => void> = [];
  let lockRequests = 0;
  const app: SingleInstanceApp = {
    requestSingleInstanceLock: () => {
      lockRequests += 1;
      return grantsLock;
    },
    on: (_event, listener) => {
      listeners.push(listener);
    },
  };
  return { app, listeners, lockRequests: () => lockRequests };
}

describe('single instance', () => {
  it('takes the lock on Linux and Windows and forwards a second launch', () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { app, listeners } = fakeApp(true);
      const launches: string[][] = [];
      expect(claimSingleInstance(app, { platform, isValidation: false }, (argv) => launches.push(argv))).toBe(true);
      listeners[0]?.({}, ['Basil', 'basil://oauth?code=1']);
      expect(launches).toEqual([['Basil', 'basil://oauth?code=1']]);
    }
  });

  it('tells a second copy to exit when another Basil holds the lock, without listening', () => {
    const { app, listeners } = fakeApp(false);
    expect(claimSingleInstance(app, { platform: 'linux', isValidation: false }, () => undefined)).toBe(false);
    expect(listeners).toHaveLength(0);
  });

  it('leaves macOS to Launch Services and never asks for the lock', () => {
    const { app, lockRequests } = fakeApp(false);
    expect(claimSingleInstance(app, { platform: 'darwin', isValidation: false }, () => undefined)).toBe(true);
    expect(lockRequests()).toBe(0);
  });

  it('never takes the lock in a validation session, which coexists with the real Basil', () => {
    const { app, lockRequests } = fakeApp(false);
    expect(claimSingleInstance(app, { platform: 'linux', isValidation: true }, () => undefined)).toBe(true);
    expect(lockRequests()).toBe(0);
  });

  it('picks only basil links out of a command line', () => {
    expect(basilUrlsIn(['/opt/Basil/basil', '--no-sandbox', 'basil://slack?state=a', 'https://example.com', 'basil://oauth'])).toEqual(['basil://slack?state=a', 'basil://oauth']);
    expect(basilUrlsIn([])).toEqual([]);
  });
});
