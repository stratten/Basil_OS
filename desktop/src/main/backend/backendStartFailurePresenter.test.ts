import { describe, expect, it } from 'vitest';
import { BackendStartFailurePresenter, START_FAILURE_REPEAT_SUPPRESSION_MS, type StartFailureChoice } from './backendStartFailurePresenter';

function harness(choice: StartFailureChoice, logPath: string | null = '/logs/backend.log') {
  let clock = 1_000_000;
  const shown: Array<{ reason: string; logPath: string | null }> = [];
  const revealed: string[] = [];
  let quits = 0;
  let release: (() => void) | null = null;
  let hold = false;
  const presenter = new BackendStartFailurePresenter({
    dialog: {
      show: async (options) => {
        shown.push(options);
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        return choice;
      },
    },
    existingLogPath: () => logPath,
    revealLog: (path) => revealed.push(path),
    quit: () => {
      quits += 1;
    },
    now: () => clock,
  });
  return {
    presenter,
    shown,
    revealed,
    quits: () => quits,
    advance: (ms: number) => {
      clock += ms;
    },
    holdOpen: () => {
      hold = true;
    },
    close: () => release?.(),
  };
}

describe('BackendStartFailurePresenter', () => {
  it('shows the reason and the log path', async () => {
    const { presenter, shown } = harness('dismiss');
    await presenter.present('the backend exited with code 1');
    expect(shown).toEqual([{ reason: 'the backend exited with code 1', logPath: '/logs/backend.log' }]);
  });

  it('reveals the log when asked, and quits when asked', async () => {
    const show = harness('showLog');
    await show.presenter.present('x');
    expect(show.revealed).toEqual(['/logs/backend.log']);
    expect(show.quits()).toBe(0);
    const quit = harness('quit');
    await quit.presenter.present('x');
    expect(quit.quits()).toBe(1);
    expect(quit.revealed).toEqual([]);
  });

  it('does not reveal anything when there is no log', async () => {
    const { presenter, revealed, shown } = harness('showLog', null);
    await presenter.present('x');
    expect(shown[0].logPath).toBeNull();
    expect(revealed).toEqual([]);
  });

  it('ignores a request made while the dialog is open', async () => {
    const { presenter, shown, holdOpen, close } = harness('dismiss');
    holdOpen();
    const first = presenter.present('one');
    await presenter.present('two');
    expect(shown.map((entry) => entry.reason)).toEqual(['one']);
    close();
    await first;
  });

  it('ignores a repeat within the suppression window and allows one after it', async () => {
    const { presenter, shown, advance } = harness('dismiss');
    await presenter.present('one');
    advance(START_FAILURE_REPEAT_SUPPRESSION_MS - 1);
    await presenter.present('two');
    expect(shown).toHaveLength(1);
    advance(1);
    await presenter.present('three');
    expect(shown.map((entry) => entry.reason)).toEqual(['one', 'three']);
  });

  it('frees the presenter when the dialog throws', async () => {
    const presenter = new BackendStartFailurePresenter({
      dialog: {
        show: async () => {
          throw new Error('no display');
        },
      },
      existingLogPath: () => null,
      revealLog: () => {},
      quit: () => {},
    });
    await expect(presenter.present('x')).rejects.toThrow('no display');
    expect(presenter.shouldPresent(Date.now() + START_FAILURE_REPEAT_SUPPRESSION_MS)).toBe(true);
  });
});
