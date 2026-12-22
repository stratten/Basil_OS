import { describe, expect, it } from 'vitest';
import { HOST_FIRST_INIT_MAX_ATTEMPTS, HostFirstInit } from './hostFirstInit';

function harness(results: boolean[]) {
  const timers: Array<() => void> = [];
  const calls: unknown[][] = [];
  const init = new HostFirstInit({
    deliver: async (_id, _path, args) => {
      calls.push(args);
      return results.shift() ?? false;
    },
    schedule: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    cancel: () => {},
  });
  const tick = async () => {
    await Promise.resolve();
    await Promise.resolve();
    const next = timers.shift();
    next?.();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { init, calls, timers, tick };
}

describe('HostFirstInit', () => {
  it('retries until the page global exists, then stops and remembers the delivery', async () => {
    const { init, calls, tick } = harness([false, false, true]);
    let n = 0;
    init.start('w', 'window.basilAgentTask.onInit', () => [{ attempt: ++n }]);
    await tick();
    await tick();
    await tick();
    expect(calls).toEqual([[{ attempt: 1 }], [{ attempt: 2 }], [{ attempt: 3 }]]);
    expect(init.wasDelivered('w')).toBe(true);
  });

  it('stops when the page acknowledges first', async () => {
    const { init, calls, timers, tick } = harness([false, false, false]);
    init.start('w', 'window.x.init', () => []);
    await tick();
    init.stop('w');
    await tick();
    await tick();
    expect(calls.length).toBe(2);
    expect(timers.length).toBe(0);
    expect(init.wasDelivered('w')).toBe(false);
  });

  it('gives up after the maximum attempts', async () => {
    const { init, calls, tick } = harness([]);
    init.start('w', 'window.x.init', () => []);
    for (let i = 0; i < HOST_FIRST_INIT_MAX_ATTEMPTS + 5; i++) await tick();
    expect(calls.length).toBe(HOST_FIRST_INIT_MAX_ATTEMPTS);
  });

  it('records a delivery whose page acknowledged before the call returned', async () => {
    const { init, tick } = harness([true]);
    init.start('w', 'window.basilAgentTask.onInit', () => []);
    expect(init.hasSentInit('w')).toBe(true);
    init.stop('w');
    await tick();
    expect(init.wasDelivered('w')).toBe(true);
    expect(init.hasSentInit('w')).toBe(true);
  });

  it('a ready message while no init has been sent asks for one, and a fallback send is remembered', async () => {
    const { init, tick } = harness([false]);
    init.start('w', 'window.x.init', () => []);
    await tick();
    init.stop('w');
    expect(init.hasSentInit('w')).toBe(false);
    init.markDelivered('w');
    expect(init.hasSentInit('w')).toBe(true);
  });

  it('a reload restarts delivery and clears the earlier delivery', async () => {
    const { init, tick } = harness([true, false]);
    init.start('w', 'window.x.init', () => []);
    await tick();
    expect(init.wasDelivered('w')).toBe(true);
    init.start('w', 'window.x.init', () => []);
    expect(init.wasDelivered('w')).toBe(false);
  });
});
