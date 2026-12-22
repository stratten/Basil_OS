import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installQuitFlow } from './quitFlow';

const listeners: Array<(event: { preventDefault: () => void }) => void> = [];
const quit = vi.fn();
vi.mock('electron', () => ({
  app: {
    on: (name: string, listener: (event: { preventDefault: () => void }) => void) => {
      if (name === 'before-quit') listeners.push(listener);
    },
    quit: () => quit(),
  },
}));

function fireBeforeQuit(): boolean {
  let prevented = false;
  listeners[listeners.length - 1]!({ preventDefault: () => (prevented = true) });
  return prevented;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('installQuitFlow', () => {
  beforeEach(() => {
    listeners.length = 0;
    quit.mockReset();
  });

  it('asks the quit gate, then requests a backend shutdown, then tears down', async () => {
    const order: string[] = [];
    const flow = installQuitFlow({
      quitGate: () => ({ resolve: async () => true }),
      stopVoiceMode: () => order.push('voice'),
      expectBackendExit: () => order.push('expect'),
      requestBackendShutdown: async () => {
        order.push('shutdown');
      },
      teardown: () => order.push('teardown'),
    });
    expect(fireBeforeQuit()).toBe(true);
    await flush();
    expect(flow.isQuitting()).toBe(true);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(fireBeforeQuit()).toBe(true);
    await flush();
    expect(order).toEqual(['voice', 'expect', 'shutdown']);
    expect(quit).toHaveBeenCalledTimes(2);
    expect(fireBeforeQuit()).toBe(false);
    expect(order).toEqual(['voice', 'expect', 'shutdown', 'teardown']);
  });

  it('stays running when the quit gate declines, and survives an unreachable backend', async () => {
    let allow = false;
    const teardown = vi.fn();
    const flow = installQuitFlow({
      quitGate: () => ({ resolve: async () => allow }),
      stopVoiceMode: () => {},
      expectBackendExit: () => {},
      requestBackendShutdown: async () => {
        throw new Error('unreachable');
      },
      teardown,
    });
    fireBeforeQuit();
    await flush();
    expect(flow.isQuitting()).toBe(false);
    expect(quit).not.toHaveBeenCalled();
    allow = true;
    fireBeforeQuit();
    await flush();
    fireBeforeQuit();
    await flush();
    expect(quit).toHaveBeenCalledTimes(2);
    fireBeforeQuit();
    expect(teardown).toHaveBeenCalledTimes(1);
  });
});
