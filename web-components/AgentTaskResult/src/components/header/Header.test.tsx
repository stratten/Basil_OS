import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BASIL_TEAM } from '../../copy/teamIdentity';

// The real bubble draws into a canvas, so the mock exposes the colors and mode the header asks it for as attributes the markup can be searched for.
vi.mock('../../../../shared/bubble/AnimatedBubble', () => ({
  default: (props: { mode: string; baseColor: string; accentColor: string }) => (
    <canvas data-bubble-mode={props.mode} data-bubble-base={props.baseColor} data-bubble-accent={props.accentColor} />
  ),
}));

let Header: typeof import('./Header').default;

beforeAll(async () => {
  vi.stubGlobal('window', {});
  Header = (await import('./Header')).default;
});

function renderHeader(overrides: Partial<Parameters<typeof Header>[0]> = {}): string {
  return renderToStaticMarkup(
    <Header
      isProcessing
      isCapturing={false}
      bubbleMode="ambient"
      baseColor="#33559B"
      accentColor="#FFFFFF"
      {...overrides}
    />
  );
}

describe('Header collapsed status', () => {
  it('keeps the title and renders a subordinate status while collapsed', () => {
    const markup = renderHeader({
      isCollapsed: true,
      collapsedTaskTitle: 'Investigate Folder Size',
      collapsedStatusText: 'Planning\\nExecuting',
    });

    expect(markup).toContain(BASIL_TEAM.agentTask.displayName);
    expect(markup).toContain('header-collapsed-task-title');
    expect(markup).toContain('Investigate Folder Size');
    expect(markup).toContain('header-collapsed-status');
    expect(markup).toContain('Planning\nExecuting');
    expect(markup).toContain('data-agent-task-header-controls="true"');
    expect(markup).toContain('data-agent-task-header-identity="true"');
    expect(markup).toContain('data-agent-task-header-bubble="true"');
  });

  it('renders the collapsed title as plain text without markdown syntax', () => {
    const markup = renderHeader({
      isCollapsed: true,
      collapsedTaskTitle: '## **Summarize** _this_ [report](https://example.com) and `notes_v2.md` for baz_qux',
    });

    expect(markup).toContain('<span class="header-collapsed-task-title">Summarize this report and notes_v2.md for baz_qux</span>');
  });

  it('omits the collapsed title when it contains only markdown syntax', () => {
    const markup = renderHeader({ isCollapsed: true, collapsedTaskTitle: '## ' });

    expect(markup).not.toContain('header-collapsed-task-title');
  });

  it('keeps the title without a subordinate status when no status exists', () => {
    const markup = renderHeader({ isCollapsed: true });

    expect(markup).toContain(BASIL_TEAM.agentTask.displayName);
    expect(markup).not.toContain('header-collapsed-status');
  });

  it('reserves stop-control space only when a stop action is available', () => {
    const withoutStop = renderHeader({ isCollapsed: true });
    const unavailableStop = renderHeader({ isCollapsed: true, showCancelStop: true });
    const withStop = renderHeader({ isCollapsed: true, showCancelStop: true, onCancelRunning: vi.fn() });

    expect(withoutStop).toContain('class="header-right"');
    expect(unavailableStop).toContain('class="header-right"');
    expect(withStop).toContain('class="header-right has-stop-action"');
  });

  it('keeps long collapsed content in the DOM while Stop uses hover-disclosed space', () => {
    const markup = renderHeader({
      isCollapsed: true,
      collapsedTaskTitle: 'Investigate a deliberately long task title without idle truncation',
      collapsedStatusText: 'Reviewing a deliberately long current status message',
      showCancelStop: true,
      onCancelRunning: vi.fn(),
    });

    expect(markup).toContain('Investigate a deliberately long task title without idle truncation');
    expect(markup).toContain('Reviewing a deliberately long current status message');
    expect(markup).toContain('class="header-right has-stop-action"');
    expect(markup).toContain('aria-label="Stop"');
    expect(markup).toContain('basil-stop-action--icon');
  });

  it('omits only the task subtitle when the generated title is absent', () => {
    const markup = renderHeader({
      isCollapsed: true,
      collapsedStatusText: 'Reading screen context',
    });

    expect(markup).toContain(BASIL_TEAM.agentTask.displayName);
    expect(markup).not.toContain('header-collapsed-task-title');
    expect(markup).toContain('header-collapsed-status');
  });

  it('does not render collapsed status while expanded', () => {
    const markup = renderHeader({
      isCollapsed: false,
      collapsedTaskTitle: 'Investigate Folder Size',
      collapsedStatusText: 'Planning',
    });

    expect(markup).toContain(BASIL_TEAM.agentTask.displayName);
    expect(markup).not.toContain('header-collapsed-task-title');
    expect(markup).not.toContain('header-collapsed-status');
  });

  it('keeps the task title under the window title while expanded when one is supplied', () => {
    const markup = renderHeader({ isCollapsed: false, expandedTaskTitle: '## **Review** the Lido token' });

    expect(markup).toContain(BASIL_TEAM.agentTask.displayName);
    expect(markup).toContain('<span class="header-task-title" title="Review the Lido token">Review the Lido token</span>');
    expect(markup).not.toContain('header-collapsed-task-title');
  });

  it('shows no expanded task title when none is supplied or it is only markdown syntax', () => {
    expect(renderHeader({ isCollapsed: false })).not.toContain('header-task-title');
    expect(renderHeader({ isCollapsed: false, expandedTaskTitle: '## ' })).not.toContain('header-task-title');
  });

  it('shows only the collapsed title, never both, once collapsed', () => {
    const markup = renderHeader({
      isCollapsed: true,
      collapsedTaskTitle: 'Review the Lido token',
      expandedTaskTitle: 'Review the Lido token',
    });

    expect(markup).toContain('header-collapsed-task-title');
    expect(markup).not.toContain('header-task-title');
  });

  it('hides close and minimize controls when hideWindowControls is true', () => {
    const markup = renderHeader({ hideWindowControls: true });

    expect(markup).not.toContain('aria-label="Close"');
    expect(markup).not.toContain('aria-label="Minimize"');
    expect(markup).toContain('header-team-icon');
    expect(markup).toContain('header-bubble');
  });

  it('uses the compact Board toolbar with the Conversation-style Stop control when embedded', () => {
    const markup = renderHeader({
      embedded: true,
      taskTitle: 'Investigate Folder Size',
      showCancelStop: true,
      onCancelRunning: vi.fn(),
    });

    expect(markup).toContain('embedded-task-toolbar');
    expect(markup).toContain('Investigate Folder Size');
    expect(markup).toContain('basil-stop-action');
    expect(markup).toContain('>Stop</button>');
    expect(markup).not.toContain('header-stop-icon');
    expect(markup).not.toContain('header-bubble');
    expect(markup).not.toContain('aria-label="Close"');
    expect(markup).not.toContain('aria-label="Minimize"');
    expect(markup).not.toContain('header-team-icon');
    expect(markup).not.toContain('Open in a separate window');
  });

  it('strips Markdown syntax from the embedded task title', () => {
    const markup = renderHeader({
      embedded: true,
      taskTitle: '**Amazon Order:** [Vibe & Celsius](https://amazon.example)',
    });

    expect(markup).toContain('Amazon Order: Vibe &amp; Celsius');
    expect(markup).not.toContain('**');
    expect(markup).not.toContain('https://amazon.example');
  });

  it('uses the same visible Stop and disabled Stopping control in the standalone header', () => {
    const activeMarkup = renderHeader({
      showCancelStop: true,
      onCancelRunning: vi.fn(),
    });
    const cancelingMarkup = renderHeader({
      showCancelStop: true,
      isCanceling: true,
      onCancelRunning: vi.fn(),
    });

    expect(activeMarkup).toContain('basil-stop-action');
    expect(activeMarkup).toContain('basil-stop-action--icon');
    expect(activeMarkup).toContain('aria-label="Stop"');
    expect(activeMarkup).not.toContain('>Stop</button>');
    expect(activeMarkup).not.toContain('header-stop-icon');
    expect(cancelingMarkup).toContain('aria-label="Stopping"');
    expect(cancelingMarkup).toContain('disabled=""');
    expect(cancelingMarkup).toContain('class="header-right has-stop-action is-stopping"');
  });

  it('shows Pause to the left of the icon Stop button while the task runs', () => {
    const markup = renderHeader({
      isCollapsed: true,
      showCancelStop: true,
      onCancelRunning: vi.fn(),
      runPauseState: 'running',
      onPauseRunning: vi.fn(),
      onResumeRunning: vi.fn(),
    });

    expect(markup).toContain('class="header-right has-stop-action has-pause-action"');
    expect(markup).toContain('aria-label="Pause"');
    expect(markup.indexOf('basil-pause-action')).toBeGreaterThan(-1);
    expect(markup.indexOf('basil-pause-action')).toBeLessThan(markup.indexOf('basil-stop-action'));
  });

  it('turns Pause into Resume when the task is paused', () => {
    const markup = renderHeader({
      showCancelStop: true,
      onCancelRunning: vi.fn(),
      runPauseState: 'paused',
      onPauseRunning: vi.fn(),
      onResumeRunning: vi.fn(),
    });

    expect(markup).toContain('aria-label="Resume"');
    expect(markup).not.toContain('aria-label="Pause"');
  });

  it('shows no Pause button without a pause state or without handlers', () => {
    const noState = renderHeader({ showCancelStop: true, onCancelRunning: vi.fn(), onPauseRunning: vi.fn(), onResumeRunning: vi.fn() });
    const noHandlers = renderHeader({ showCancelStop: true, onCancelRunning: vi.fn(), runPauseState: 'running' });

    expect(noState).not.toContain('basil-pause-action');
    expect(noHandlers).not.toContain('basil-pause-action');
    expect(noState).toContain('class="header-right has-stop-action"');
  });

  it('keeps the text Stop and no Pause in the embedded toolbar', () => {
    const markup = renderHeader({
      embedded: true,
      showCancelStop: true,
      onCancelRunning: vi.fn(),
      runPauseState: 'running',
      onPauseRunning: vi.fn(),
      onResumeRunning: vi.fn(),
    });

    expect(markup).toContain('>Stop</button>');
    expect(markup).not.toContain('basil-pause-action');
  });
});

describe('Header move handle', () => {
  it('has a two-hairline grip on the floating window header, with no box and no dots', () => {
    const markup = renderHeader();

    expect(markup).toContain('data-window-move-handle="true"');
    expect(markup).toMatch(/window-move-handle[^>]*><i><\/i><i><\/i><\/span>/);
    expect(markup).not.toContain('move-handle-dots');
  });

  it('keeps the grip on the collapsed window, so every state of the window shows where it drags', () => {
    const markup = renderHeader({ isCollapsed: true });

    expect(markup).toContain('data-window-move-handle="true"');
    expect(markup).toMatch(/window-move-handle[^>]*><i><\/i><i><\/i><\/span>/);
  });

  it('places the grip directly in the header, not inside the title block, so it centers on the window', () => {
    const markup = renderHeader();

    expect(markup).toMatch(/<div class="widget-header window-move-host"><span class="window-move-handle"/);
    expect(markup).not.toContain('has-move-handle');
  });

  it('omits the grip from the embedded toolbar, which is not a movable window', () => {
    expect(renderHeader({ embedded: true })).not.toContain('window-move-handle');
  });
});

describe('Header bubble for a paused task', () => {
  const bubble = (overrides: Partial<Parameters<typeof Header>[0]>) => renderHeader({ isProcessing: false, ...overrides });

  it('draws a paused task in neutral gray, not the amber that means your turn', () => {
    const markup = bubble({ isPaused: true });

    expect(markup).toContain('data-bubble-base="var(--text-tertiary)"');
    expect(markup).not.toContain('var(--warning-base)');
    expect(markup).toContain('data-bubble-mode="ambient"');
  });

  it('keeps amber for a real request for input, even while paused', () => {
    const markup = bubble({ isAwaitingInput: true, isPaused: true });

    expect(markup).toContain('data-bubble-base="var(--warning-base)"');
    expect(markup).toContain('data-bubble-mode="processing"');
  });

  it('still shows work in progress, such as another task working, over the paused gray', () => {
    const markup = bubble({ isProcessing: true, isPaused: true });

    expect(markup).toContain('data-bubble-base="var(--processing-base)"');
    expect(markup).not.toContain('var(--text-tertiary)"');
  });

  it('keeps the resting green when the task is neither paused nor busy', () => {
    const markup = bubble({});

    expect(markup).toContain('data-bubble-base="var(--ready-base)"');
  });
});

describe('Header bubble while a voice follow-up is captured', () => {
  const capture = (overrides: Partial<Parameters<typeof Header>[0]>) => renderHeader({ isProcessing: false, ...overrides });

  it('draws the end-of-speech countdown ring around the recording bubble while the backend is counting down', () => {
    const markup = capture({ isCapturing: true, endOfSpeechSecondsRemaining: 1.5 });

    expect(markup).toContain('data-testid="header-end-of-speech-ring"');
    expect(markup).toContain('data-bubble-mode="audioResponsive"');
    expect(markup).not.toContain('data-testid="header-handoff-ring"');
  });

  it('draws no ring while recording when no countdown is running', () => {
    const markup = capture({ isCapturing: true, endOfSpeechSecondsRemaining: 0 });

    expect(markup).not.toContain('header-end-of-speech-ring');
    expect(markup).not.toContain('header-handoff-ring');
  });

  it('draws no countdown ring once the recording has ended, even with a stale countdown value', () => {
    const markup = capture({ isCapturing: false, endOfSpeechSecondsRemaining: 1.5 });

    expect(markup).not.toContain('header-end-of-speech-ring');
  });

  it('shows the processing bubble with a full ring in the hand-off, instead of falling back to the resting green', () => {
    const markup = capture({ handingOff: true });

    expect(markup).toContain('data-testid="header-handoff-ring"');
    expect(markup).toContain('data-bubble-mode="processing"');
    expect(markup).toContain('data-bubble-base="var(--processing-base)"');
    expect(markup).not.toContain('var(--ready-base)');
  });

  it('never lets a hand-off outrank a live recording', () => {
    const markup = capture({ isCapturing: true, handingOff: true });

    expect(markup).toContain('data-bubble-mode="audioResponsive"');
    expect(markup).toContain('data-bubble-base="var(--recording-base)"');
    expect(markup).not.toContain('header-handoff-ring');
  });

  it('draws no hand-off ring once the task is running, which is the ordinary processing bubble', () => {
    const markup = capture({ isProcessing: true });

    expect(markup).not.toContain('header-handoff-ring');
    expect(markup).toContain('data-bubble-mode="processing"');
  });

  it('is unchanged when nothing is recording or handing off', () => {
    const markup = capture({});

    expect(markup).not.toContain('header-end-of-speech-ring');
    expect(markup).not.toContain('header-handoff-ring');
    expect(markup).toContain('data-bubble-base="var(--ready-base)"');
  });
});

describe('Header pin button', () => {
  it('draws no pin when the host window cannot be pinned', () => {
    expect(renderHeader()).not.toContain('this desktop');
    expect(renderHeader({ isWindowPinned: true })).not.toContain('this desktop');
    expect(renderHeader({ onToggleWindowPinned: vi.fn() })).not.toContain('this desktop');
  });

  it('draws a solid pin that offers to unpin while pinned to the desktop and an outline that offers to pin while floating', () => {
    const pinned = renderHeader({ isWindowPinned: true, onToggleWindowPinned: vi.fn() });
    expect(pinned).toContain('aria-label="Unpin from this desktop"');
    expect(pinned).toContain('aria-pressed="true"');
    expect(pinned).toContain('basil-window-control-pin is-pinned');

    const unpinned = renderHeader({ isWindowPinned: false, onToggleWindowPinned: vi.fn() });
    expect(unpinned).toContain('aria-label="Pin to this desktop"');
    expect(unpinned).toContain('aria-pressed="false"');
    expect(unpinned).not.toContain('is-pinned');
  });

  it('leaves the pin out of an embedded copy and of a window that hides its window controls', () => {
    expect(renderHeader({ isWindowPinned: true, onToggleWindowPinned: vi.fn(), embedded: true })).not.toContain('this desktop');
    expect(renderHeader({ isWindowPinned: true, onToggleWindowPinned: vi.fn(), hideWindowControls: true })).not.toContain('this desktop');
  });
});
