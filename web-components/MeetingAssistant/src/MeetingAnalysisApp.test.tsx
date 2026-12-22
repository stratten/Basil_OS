import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingActionProposalDTO, MeetingAnalysisResultDTO, MeetingBridgeEvent } from './bridge/types';
import { settleHostWindowResize } from '@shared/motion/settleHostWindowResize';
import { applyHostDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import MeetingAnalysisApp from './MeetingAnalysisApp';

const mocks = vi.hoisted(() => ({
  eventHandler: null as ((event: MeetingBridgeEvent) => void) | null,
  copyText: vi.fn(),
  exportAnalysis: vi.fn(),
  retryAnalysisModes: vi.fn(),
  viewAnalysis: vi.fn(),
  reportReady: vi.fn(),
  toggleWindowCollapse: vi.fn(),
  reportChromeHeight: vi.fn(),
  setWindowPinned: vi.fn(),
}));

vi.mock('./bridge/meetingBridge', () => ({
  registerEventHandler: (cb: (event: MeetingBridgeEvent) => void) => {
    mocks.eventHandler = cb;
  },
  reportReady: () => mocks.reportReady(),
  toggleWindowCollapse: (collapsed: boolean) => mocks.toggleWindowCollapse(collapsed),
  setWindowPinned: (pinned: boolean) => mocks.setWindowPinned(pinned),
  reportChromeHeight: (...args: unknown[]) => mocks.reportChromeHeight(...args),
  copyText: (...args: unknown[]) => mocks.copyText(...args),
  exportAnalysis: (...args: unknown[]) => mocks.exportAnalysis(...args),
  retryAnalysisModes: (...args: unknown[]) => mocks.retryAnalysisModes(...args),
  viewAnalysis: (...args: unknown[]) => mocks.viewAnalysis(...args),
  closeWindow: vi.fn(),
  minimizeWindow: vi.fn(),
  promoteProposalToTodo: vi.fn(),
  startProposalNow: vi.fn(),
  promoteAllProposalsToTodos: vi.fn(),
  dismissProposal: vi.fn(),
  restoreProposal: vi.fn(),
  updateProposal: vi.fn(),
}));

function makeProposal(overrides: Partial<MeetingActionProposalDTO> = {}): MeetingActionProposalDTO {
  return {
    id: 'proposal-1',
    sourceActionItemIndex: 0,
    sourceTask: 'Follow up with Alex',
    sourceContext: null,
    sourceTimestamp: null,
    sourceSpeaker: null,
    suggestedAgentTask: 'Draft a follow-up email to Alex',
    capabilityType: 'email_draft',
    confidence: 0.9,
    whyBasilCanHelp: 'Basil can draft the follow-up',
    missingInformation: [],
    requiresUserConfirmation: false,
    workspaceSource: 'meeting-1',
    executionStatus: 'proposed',
    submittedAgentTaskId: null,
    todoId: null,
    todoStatus: null,
    lastError: null,
    isEditingDraft: false,
    draftPrompt: 'Draft a follow-up email to Alex',
    liveAgentStatus: null,
    ...overrides,
  };
}

function makeResult(overrides: Partial<MeetingAnalysisResultDTO> = {}): MeetingAnalysisResultDTO {
  return {
    meetingId: 'meeting-1',
    filename: 'analysis.json',
    analyzedAt: '2026-08-14 10:00',
    modelUsed: 'local-model',
    requestedModes: ['summary', 'action_items', 'suggested_actions'],
    modesAnalyzed: ['summary', 'action_items', 'suggested_actions'],
    failedModes: null,
    safetyOmissions: null,
    customInstructions: null,
    actionItems: [{ id: 'ai-1', task: 'Send the brief', assignedTo: 'Alex', deadline: 'Friday', priority: null, context: '', timestamp: 0, speaker: null }],
    suggestedActions: [makeProposal()],
    summary: 'The team agreed to ship Friday.',
    decisions: null,
    questionsAnswers: null,
    sentimentAnalysis: null,
    customAnalysis: null,
    transcriptDuration: 125,
    speakerCount: 2,
    processingTime: 4.2,
    meetingName: 'Launch Review',
    meetingPurpose: null,
    participants: null,
    formattedDuration: '2m 5s',
    formattedProcessingTime: '4.2s',
    ...overrides,
  };
}

function publishResult(result: MeetingAnalysisResultDTO, proposals = result.suggestedActions ?? []) {
  act(() => {
    mocks.eventHandler?.({
      type: 'snapshot',
      revision: 1,
      selectionGeneration: 1,
      protocolVersion: 4,
      analysisResult: result,
      proposals,
    });
  });
}

describe('MeetingAnalysisApp', () => {
  beforeEach(() => {
    mocks.eventHandler = null;
    mocks.copyText.mockReset();
    mocks.exportAnalysis.mockReset();
    mocks.retryAnalysisModes.mockReset();
    mocks.viewAnalysis.mockReset();
    mocks.reportReady.mockReset();
    mocks.toggleWindowCollapse.mockReset();
    mocks.reportChromeHeight.mockReset();
    mocks.setWindowPinned.mockReset();
  });

  it('pins the window to its desktop from the title bar, and unpins it again', async () => {
    render(<MeetingAnalysisApp />);
    publishResult(makeResult());

    const chrome = screen.getByText('Meeting Analysis').closest('.meeting-window-chrome') as HTMLElement;
    const pin = within(chrome).getByRole('button', { name: 'Pin to this desktop' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    expect(mocks.setWindowPinned).not.toHaveBeenCalled();

    await userEvent.click(pin);

    expect(mocks.setWindowPinned).toHaveBeenLastCalledWith(true);
    const unpin = within(chrome).getByRole('button', { name: 'Unpin from this desktop' });
    expect(unpin).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(unpin);

    expect(mocks.setWindowPinned).toHaveBeenLastCalledWith(false);
    expect(mocks.setWindowPinned).toHaveBeenCalledTimes(2);
    expect(within(chrome).getByRole('button', { name: 'Pin to this desktop' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('puts Copy All and Export in the title bar and uses one tab per analysis mode', () => {
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('meeting-window-chrome') ? 56 : 0;
    });

    try {
      render(<MeetingAnalysisApp />);
      publishResult(makeResult());

      const chrome = screen.getByText('Meeting Analysis').closest('.meeting-window-chrome');
      expect(chrome).not.toBeNull();
      expect(within(chrome as HTMLElement).getByRole('button', { name: 'Copy All' })).toBeInTheDocument();
      expect(within(chrome as HTMLElement).getByRole('button', { name: 'Export' })).toBeInTheDocument();
      expect(mocks.reportChromeHeight).toHaveBeenLastCalledWith(56);

      expect(screen.queryByRole('tab', { name: 'Results' })).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Action Items' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'To-Do Suggestions' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Summary' })).toBeInTheDocument();
      expect(screen.getByText('Send the brief')).toBeInTheDocument();
      expect(screen.getByText('1', { selector: '.meeting-action-item-number' })).toBeInTheDocument();
      expect(screen.getByText('Alex', { selector: '.meeting-action-item-meta' }).querySelector('svg')).not.toBeNull();
      expect(screen.getByText('Friday', { selector: '.meeting-action-item-meta' }).querySelector('svg')).not.toBeNull();
      expect(screen.queryByText('The team agreed to ship Friday.')).not.toBeInTheDocument();
    } finally {
      heightSpy.mockRestore();
    }
  });

  it('shows when the meeting took place next to the meeting name under the window title', () => {
    render(<MeetingAnalysisApp />);
    act(() => applyHostDateDisplayPreferences({ style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '12h' }));
    try {
      publishResult(makeResult({ meetingStartTime: '2026-01-23T15:45:00' }));

      const chrome = screen.getByText('Meeting Analysis').closest('.meeting-window-chrome') as HTMLElement;
      expect(chrome.querySelector('.meeting-window-chrome-subtitle')).toHaveTextContent('Launch Review \u00B7 2026-01-23 3:45 PM');

      act(() => applyHostDateDisplayPreferences({ style: 'absolute', dateFormat: 'dmy_text', timeFormat: '24h' }));
      expect(chrome.querySelector('.meeting-window-chrome-subtitle')).toHaveTextContent(/Launch Review \u00B7 23 [A-Z][a-z]{2} 2026, 15:45/);
    } finally {
      act(() => applyHostDateDisplayPreferences(undefined));
    }
  });

  it('shows the linked-work chip for the analyzed meeting even when no meeting is selected in the Notetaker', () => {
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({ meetingId: 'meeting-42' }));

    expect(document.querySelector('.meeting-analysis-metadata .meeting-analysis-linked-work')).not.toBeNull();
    expect(document.querySelector('.meeting-analysis-body')).not.toBeNull();
  });

  it('shows no linked-work chip when the analysis has no meeting id and nothing is selected', () => {
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({ meetingId: null }));

    expect(document.querySelector('.meeting-analysis-linked-work')).toBeNull();
  });

  it('shows only the meeting name when the host did not supply a date', () => {
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({ meetingStartTime: null }));

    const chrome = screen.getByText('Meeting Analysis').closest('.meeting-window-chrome') as HTMLElement;
    const subtitle = chrome.querySelector('.meeting-window-chrome-subtitle');
    expect(subtitle).toHaveTextContent('Launch Review');
    expect(subtitle).not.toHaveTextContent('\u00B7');
  });

  it('places the bulk To-Do action in the suggested-actions header grid', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult());

    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));

    const results = screen.getByRole('heading', { name: 'To-Do Suggestions' }).closest('.meeting-analysis-results');
    expect(results).toHaveClass('meeting-analysis-results--suggested-actions');
    expect(within(results as HTMLElement).getByRole('button', { name: 'Add all 1 to To-Dos' })).toBeInTheDocument();
  });

  it('shows a mode-specific omission notice without exposing transcript text', () => {
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({
      safetyOmissions: [{
        id: 'action-items-20-20-omitted',
        mode: 'action_items',
        startTimestamp: 20,
        endTimestamp: 20,
        segmentCount: 1,
        provider: 'anthropic',
        refusalCategory: 'general_harms',
        refusalExplanation: 'The provider declined this range.',
        recovery: 'omitted_refused_line',
      }],
    }));

    expect(screen.getByRole('status')).toHaveTextContent('Some transcript content was omitted');
    expect(screen.getByRole('status')).toHaveTextContent('00:20');
    expect(screen.queryByText('The provider declined this range.')).not.toBeInTheDocument();
  });

  it('discloses provider restriction details only when a refusal explanation exists', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({
      failedModes: [{
        id: 'summary',
        mode: 'summary',
        category: 'safety',
        message: 'anthropic_output_format ended incompletely: finish_reason=refusal',
        retryable: false,
        refusalCategory: 'general_harms',
        refusalExplanation: 'The provider declined this request.',
      }],
    }));

    await user.click(screen.getByText('Provider restriction details'));
    expect(screen.getByText('The provider declined this request.')).toBeInTheDocument();
  });

  it('shows a plain-language reason with a Retry button and keeps the technical text behind a toggle', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({
      filename: 'meeting-analysis-1',
      failedModes: [{
        id: 'summary',
        mode: 'summary',
        category: 'transient',
        message: 'Structured generation failed for model=claude: APITimeoutError: Request timed out.',
        retryable: true,
      }],
    }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Summary. The model did not respond in time');
    expect(screen.getByText('Technical details')).toBeInTheDocument();
    expect(within(alert).getByText('Technical details').closest('button')).toHaveAttribute('aria-expanded', 'false');

    await user.click(screen.getByRole('button', { name: 'Retry Summary' }));
    expect(mocks.retryAnalysisModes).toHaveBeenCalledWith('meeting-analysis-1', ['summary']);
    expect(screen.queryByRole('button', { name: 'Retry failed analyses' })).not.toBeInTheDocument();
  });

  it('offers no Retry button for a failure that cannot be retried, and one group retry when several can', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult({
      filename: 'meeting-analysis-1',
      failedModes: [
        { id: 'summary', mode: 'summary', category: 'transient', message: 'timeout', retryable: true },
        { id: 'decisions', mode: 'decisions', category: 'transient', message: 'timeout', retryable: true },
        { id: 'questions', mode: 'questions', category: 'internal', message: 'ValueError: bad segment', retryable: false },
      ],
    }));

    expect(screen.queryByRole('button', { name: 'Retry Questions & Answers' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry failed analyses' }));
    expect(mocks.retryAnalysisModes).toHaveBeenCalledWith('meeting-analysis-1', ['summary', 'decisions']);
  });

  it('copies only the selected tab from the section copy button', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult());

    await user.click(screen.getByRole('tab', { name: 'Summary' }));
    await user.click(screen.getByRole('button', { name: 'Copy this section' }));

    expect(mocks.copyText).toHaveBeenCalledTimes(1);
    const [text] = mocks.copyText.mock.calls[0];
    expect(text).toContain('## Summary');
    expect(text).toContain('The team agreed to ship Friday.');
    expect(text).not.toContain('Send the brief');
    expect(text).not.toContain('Follow up with Alex');
  });

  it('copies every completed mode from the title-bar Copy All button', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult());

    await user.click(screen.getByRole('button', { name: 'Copy All' }));

    expect(mocks.copyText).toHaveBeenCalledTimes(1);
    const [text] = mocks.copyText.mock.calls[0];
    expect(text).toContain('# Launch Review');
    expect(text).toContain('## Action Items');
    expect(text).toContain('## To-Do Suggestions');
    expect(text).toContain('## Summary');
  });

  it('confirms the title-bar Copy All with a check and Copied label that revert after a moment', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      render(<MeetingAnalysisApp />);
      publishResult(makeResult());

      const copyAll = screen.getByRole('button', { name: 'Copy All' });
      expect(copyAll.querySelector('path[d="m3 8.2 3.1 3.1L13 4.8"]')).toBeNull();

      fireEvent.click(copyAll);
      const copied = screen.getByRole('button', { name: 'Copied' });
      expect(copied.querySelector('path[d="m3 8.2 3.1 3.1L13 4.8"]')).not.toBeNull();
      expect(mocks.copyText).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(1499);
      });
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByRole('button', { name: 'Copy All' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts the confirmation window when Copy All is clicked again before it reverts', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      render(<MeetingAnalysisApp />);
      publishResult(makeResult());

      fireEvent.click(screen.getByRole('button', { name: 'Copy All' }));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Copied' }));
      expect(mocks.copyText).toHaveBeenCalledTimes(2);

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.getByRole('button', { name: 'Copy All' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('confirms the per-section copy with a check icon that reverts after a moment', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const checkPath = 'path[d="m3 8.2 3.1 3.1L13 4.8"]';
    try {
      render(<MeetingAnalysisApp />);
      publishResult(makeResult());
      fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));

      const sectionCopy = screen.getByRole('button', { name: 'Copy this section' });
      expect(sectionCopy.querySelector(checkPath)).toBeNull();

      fireEvent.click(sectionCopy);
      expect(mocks.copyText).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Copy this section' }).querySelector(checkPath)).not.toBeNull();

      act(() => {
        vi.advanceTimersByTime(1499);
      });
      expect(screen.getByRole('button', { name: 'Copy this section' }).querySelector(checkPath)).not.toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByRole('button', { name: 'Copy this section' }).querySelector(checkPath)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides title-bar copy and export while the window is collapsed', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(makeResult());
    const actionItemsTab = screen.getByRole('tab', { name: 'Action Items' });

    await user.click(screen.getByRole('button', { name: 'Collapse' }));

    expect(screen.queryByRole('button', { name: 'Copy All' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Action Items' })).not.toBeInTheDocument();
    expect(actionItemsTab.isConnected).toBe(true);
    expect(actionItemsTab.closest('[hidden]')).toHaveAttribute('inert');

    await user.click(screen.getByRole('button', { name: 'Expand' }));
    await settleHostWindowResize();
    expect(screen.getByRole('tab', { name: 'Action Items' })).toBe(actionItemsTab);
  });

  it('keeps the ticked suggestions, and the typed title, across a visit to another tab', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(
      makeResult({ filename: 'analysis.json' }),
      [makeProposal({ id: 'p1', sourceTask: 'Email Alex' }), makeProposal({ id: 'p2', sourceTask: 'Book the room' })],
    );
    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));
    await user.click(screen.getByRole('checkbox', { name: /Email Alex/ }));
    await user.click(screen.getByRole('checkbox', { name: /Book the room/ }));
    await user.type(screen.getByRole('textbox', { name: 'Title for the combined suggestion' }), 'Launch prep');
    expect(screen.getByText('2 selected')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Summary' }));
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));

    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect((screen.getByRole('checkbox', { name: /Email Alex/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: /Book the room/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Title for the combined suggestion' })).toHaveValue('Launch prep');
  });

  it('starts the combining choices over when a different analysis opens', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    const proposals = [makeProposal({ id: 'p1', sourceTask: 'Email Alex' }), makeProposal({ id: 'p2', sourceTask: 'Book the room' })];
    publishResult(makeResult({ filename: 'old-analysis.json' }), proposals);
    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));
    await user.click(screen.getByRole('checkbox', { name: /Email Alex/ }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();

    act(() => {
      mocks.eventHandler?.({
        type: 'analysisResultDelta',
        revision: 2,
        selectionGeneration: 1,
        protocolVersion: 4,
        analysisResult: makeResult({ filename: 'new-analysis.json', suggestedActions: proposals }),
      });
    });
    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  });

  it('does not carry handled To-Do state into a newly completed analysis', async () => {
    const user = userEvent.setup();
    render(<MeetingAnalysisApp />);
    publishResult(
      makeResult({ filename: 'old-analysis.json' }),
      [makeProposal({ executionStatus: 'added_to_todos', todoId: 'todo-old' })],
    );
    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));
    expect(screen.getByText('Added to To-Dos (1)')).toBeInTheDocument();

    act(() => {
      mocks.eventHandler?.({
        type: 'analysisResultDelta',
        revision: 2,
        selectionGeneration: 1,
        protocolVersion: 4,
        analysisResult: makeResult({ filename: 'new-analysis.json', suggestedActions: [makeProposal()] }),
      });
    });

    await user.click(screen.getByRole('tab', { name: 'To-Do Suggestions' }));
    expect(screen.getByRole('button', { name: 'Add to To-Dos' })).toBeEnabled();
    expect(screen.queryByText('Added to To-Dos (1)')).not.toBeInTheDocument();
  });
});
