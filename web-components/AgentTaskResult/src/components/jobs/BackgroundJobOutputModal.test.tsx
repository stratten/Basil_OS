// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundJobOutput } from '../../services/backgroundJobsApi';
import { ModalHostContext } from '@shared/dialogs/ModalHostContext';
import { makeBackgroundJob } from './backgroundJobTestData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const getBackgroundJobOutput = vi.fn();
vi.mock('../../services/backgroundJobsApi', () => ({
  getBackgroundJobOutput: (...args: unknown[]) => getBackgroundJobOutput(...args),
}));

import BackgroundJobOutputModal from './BackgroundJobOutputModal';
import { OUTPUT_REFRESH_MS } from './useBackgroundJobOutput';

function outputOf(text: string, truncated = false, status: 'running' | 'exited' = 'running'): BackgroundJobOutput {
  return { root_task_id: 'root-1', job: makeBackgroundJob({ status }), output: text, truncated };
}

describe('BackgroundJobOutputModal', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  const onStop = vi.fn();
  const onDismiss = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    getBackgroundJobOutput.mockReset();
    onClose.mockReset();
    onStop.mockReset().mockResolvedValue(undefined);
    onDismiss.mockReset().mockResolvedValue(undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const render = async (job = makeBackgroundJob()) => {
    await act(async () => {
      root.render(<BackgroundJobOutputModal rootTaskId="root-1" job={job} now={1_125_000} onClose={onClose} onStop={onStop} onDismiss={onDismiss} />);
    });
  };
  const dialog = () => document.body.querySelector('.job-output');
  const text = () => dialog()?.textContent ?? '';
  const button = (name: string) => [...document.body.querySelectorAll('button')].find(candidate => candidate.textContent === name || candidate.getAttribute('aria-label') === name) as HTMLButtonElement | undefined;
  const lines = () => [...document.body.querySelectorAll('.job-output__line-text')].map(line => line.textContent);
  const click = async (element: HTMLElement | undefined) => { await act(async () => { element!.click(); }); };

  it('shows the loaded output with the job, its command, and its status', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('compiling module 1\ncompiling module 2\n'));

    await render();

    expect(getBackgroundJobOutput).toHaveBeenCalledWith('root-1', 'job-1');
    expect(lines()).toEqual(['compiling module 1', 'compiling module 2']);
    expect(text()).toContain('Run the test suite');
    expect(text()).toContain('pytest -q');
    expect(text()).toContain('Running');
    expect(dialog()?.getAttribute('role')).toBe('dialog');
  });

  it('says it is loading before the first answer arrives', async () => {
    getBackgroundJobOutput.mockReturnValue(new Promise(() => undefined));

    await render();

    expect(text()).toContain('Loading output');
  });

  it('says so when the job has printed nothing yet', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf(''));

    await render();

    expect(text()).toContain('This job has not printed anything yet.');
  });

  it('says when earlier output is left out', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('the end', true));

    await render();

    expect(text()).toContain('Showing the end of the output.');
  });

  it('refreshes every couple of seconds while the job runs, one request at a time', async () => {
    getBackgroundJobOutput.mockResolvedValueOnce(outputOf('one')).mockResolvedValue(outputOf('one\ntwo'));
    await render();
    expect(getBackgroundJobOutput).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(OUTPUT_REFRESH_MS); });

    expect(getBackgroundJobOutput).toHaveBeenCalledTimes(2);
    expect(lines()).toEqual(['one', 'two']);
  });

  it('stops refreshing once the job has ended, after one last read for the final lines', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('final', false, 'exited'));
    await render(makeBackgroundJob({ status: 'exited', exit_code: 0, finished_at: 1_030 }));
    const callsAfterRender = getBackgroundJobOutput.mock.calls.length;

    await act(async () => { await vi.advanceTimersByTimeAsync(OUTPUT_REFRESH_MS * 3); });

    expect(getBackgroundJobOutput).toHaveBeenCalledTimes(callsAfterRender);
  });

  it('keeps the last good output on screen and says so when a refresh fails', async () => {
    getBackgroundJobOutput.mockResolvedValueOnce(outputOf('kept')).mockRejectedValue(new Error('offline'));
    await render();

    await act(async () => { await vi.advanceTimersByTimeAsync(OUTPUT_REFRESH_MS); });

    expect(lines()).toEqual(['kept']);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('offline');
  });

  it('says the output could not be loaded when the first read fails', async () => {
    getBackgroundJobOutput.mockRejectedValue(new Error('offline'));

    await render();

    expect(text()).toContain('The output could not be loaded.');
  });

  it('closes on Escape, on Close, and on a press on the backdrop, but not on a press inside the window', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));
    await render();

    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);

    await click(document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]') ?? undefined);
    expect(onClose).toHaveBeenCalledTimes(2);

    await act(async () => { dialog()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(2);

    await act(async () => { document.body.querySelector('[data-testid="job-output-modal"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('moves focus into the dialog when it opens', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));

    await render();

    expect(document.activeElement).toBe(dialog());
  });

  it('is the shared Basil modal, drawn over the viewport when no pane is provided', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));

    await render();

    const backdrop = document.body.querySelector('[data-testid="job-output-modal"]')!;
    expect(backdrop.classList.contains('basil-modal-backdrop')).toBe(true);
    expect(dialog()!.classList.contains('basil-modal-dialog')).toBe(true);
  });

  it('is drawn inside the pane the surface provides, so the sidebar beside it is not covered', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));
    const pane = document.createElement('div');
    document.body.appendChild(pane);

    await act(async () => {
      root.render(
        <ModalHostContext.Provider value={pane}>
          <BackgroundJobOutputModal rootTaskId="root-1" job={makeBackgroundJob()} now={1_125_000} onClose={onClose} onStop={onStop} onDismiss={onDismiss} />
        </ModalHostContext.Provider>,
      );
    });

    const backdrop = pane.querySelector('[data-testid="job-output-modal"]');
    expect(backdrop).not.toBeNull();
    expect(backdrop!.classList.contains('basil-modal-backdrop--viewport')).toBe(false);
    expect(document.body.querySelector(':scope > [data-testid="job-output-modal"]')).toBeNull();
    pane.remove();
  });

  it('offers Stop while the job runs and Dismiss once it has ended, never both', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));
    await render();
    expect(button('Stop')).toBeDefined();
    expect(button('Dismiss')).toBeUndefined();
    await click(button('Stop'));
    expect(onStop).toHaveBeenCalledWith('job-1');

    await render(makeBackgroundJob({ status: 'exited', exit_code: 0, finished_at: 1_030 }));
    expect(button('Stop')).toBeUndefined();
    await click(button('Dismiss'));
    expect(onDismiss).toHaveBeenCalledWith('job-1');
  });

  it('says so when Stop fails and lets the person try again', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));
    onStop.mockRejectedValueOnce(new Error('That background job no longer exists.'));
    await render();

    await click(button('Stop'));

    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('That background job no longer exists.');
    expect(button('Stop')?.disabled).toBe(false);
  });

  it('draws every line as its own numbered row, blank lines included, with the text starting in the same column', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('first\n\n  indented\n10%\r100%\n'));

    await render();

    const rows = [...document.body.querySelectorAll('.job-output__line')];
    expect(rows.map(row => row.querySelector('.job-output__line-number')?.textContent)).toEqual(['1', '2', '3', '4']);
    expect(lines()).toEqual(['first', '', '  indented', '100%']);
    expect(rows.every(row => row.children.length === 2 && row.lastElementChild?.classList.contains('job-output__line-text'))).toBe(true);
  });

  it('drops the cut first line and the line numbers when only the end of the log is shown', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('rt of a cut line\nwhole line\nlast line\n', true));

    await render();

    expect(lines()).toEqual(['whole line', 'last line']);
    expect(document.body.querySelector('.job-output__line-number')).toBeNull();
  });

  it('offers Stop as the shared icon button, not a filled text button', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('x'));

    await render();

    const stop = button('Stop')!;
    expect(stop.classList.contains('basil-stop-action--icon')).toBe(true);
    expect(stop.querySelector('svg')).not.toBeNull();
    expect(stop.textContent).toBe('');
    expect(stop.title).toBe('Stop this job');
  });

  it('renders output with markup characters as plain text', async () => {
    getBackgroundJobOutput.mockResolvedValue(outputOf('<script>alert(1)</script> & done'));

    await render();

    expect(lines()).toEqual(['<script>alert(1)</script> & done']);
    expect(document.body.querySelector('.job-output__text script')).toBeNull();
  });
});
