import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleHostWindowResize } from '@shared/motion/settleHostWindowResize';
import MeetingAssistantApp from './MeetingAssistantApp';
import type { MeetingBridgeEvent } from './bridge/types';
import { publishMeetingMeter } from './bridge/meetingMeterStore';

let capturedEventHandler: ((event: MeetingBridgeEvent) => void) | null = null;

vi.mock('./bridge/meetingBridge', () => ({
  registerEventHandler: vi.fn((cb: (event: MeetingBridgeEvent) => void) => {
    capturedEventHandler = cb;
  }),
  reportReady: vi.fn(),
  setSidebarCollapsed: vi.fn(),
  setCompanionPaneExtent: vi.fn(),
  toggleWindowCollapse: vi.fn(),
  toggleRecording: vi.fn(),
  resumeMeeting: vi.fn(),
  startNewMeeting: vi.fn(),
  loadMoreMeetings: vi.fn(),
  pauseRecording: vi.fn(),
  resumeRecording: vi.fn(),
  cancelRecording: vi.fn(),
  setLiveTranscription: vi.fn(),
  setLiveEngine: vi.fn(),
  deleteMeeting: vi.fn(),
  selectMeeting: vi.fn(),
  setMeetingSearch: vi.fn(),
  setMeetingSearchFilters: vi.fn(),
  viewAnalysis: vi.fn(),
}));

vi.mock('./lib/hostAppearance', () => ({
  applyMeetingHostFonts: vi.fn(),
  applyMeetingHostTheme: vi.fn(),
}));

vi.mock('./components/WindowChrome', () => ({
  default: ({ isCollapsed, onToggleCollapse, bubble, collapsedActions, hideWindowControls, canCollapse, subtitle, isRecording }: { isCollapsed: boolean; onToggleCollapse: () => void; bubble?: ReactNode; collapsedActions?: ReactNode; hideWindowControls?: boolean; canCollapse?: boolean; subtitle?: string; isRecording?: boolean }) => (
    <>
      <output data-testid="window-chrome-props">{JSON.stringify({ hideWindowControls: hideWindowControls ?? false, canCollapse: canCollapse ?? true })}</output>
      <output data-testid="window-chrome-subtitle" data-recording={String(isRecording ?? false)}>{subtitle ?? ''}</output>
      {canCollapse !== false && (
        <button type="button" onClick={onToggleCollapse}>{isCollapsed ? 'Expand' : 'Collapse'}</button>
      )}
      {isCollapsed && collapsedActions}
      {bubble}
    </>
  ),
}));

vi.mock('../../shared/bubble/AnimatedBubble', () => ({
  default: ({ audioLevel, mode, baseColor }: { audioLevel: number; mode: string; baseColor: string }) => (
    <output data-testid="bubble-audio-level" data-mode={mode} data-base-color={baseColor}>{audioLevel}</output>
  ),
}));

let transcriptRenderCount = 0;
vi.mock('./components/TranscriptPanel', () => ({
  default: () => {
    transcriptRenderCount += 1;
    return <div data-testid="transcript-render-count">{transcriptRenderCount}</div>;
  },
}));

const minimalUI: MeetingBridgeEvent['ui'] = {
  isRecording: true,
  statusMessage: 'Recording',
  recordingTimeString: '00:05',
  connectionState: 'recording',
  meetingName: 'Meeting',
  meetingPurpose: '',
  meetingParticipants: '',
  isSystemAudioAvailable: false,
  availableAudioProcesses: [],
  enableMicrophone: true,
  systemAudioCaptureMode: 'none',
  selectedAudioProcessId: null,
  transcriptionState: 'listening',
  accumulatedDuration: 0,
  lastTriggerReason: null,
  availableModels: [],
  selectedModel: '',
  isLoadingModels: false,
  hasRecordedAudio: false,
  hasTranscription: false,
  isPostProcessing: false,
  postProcessingModel: '',
  postProcessingProgress: 0,
  postProcessingStage: '',
  postProcessingMessage: '',
  postProcessingCurrentTime: 0,
  postProcessingTotalTime: 0,
  postProcessingETA: 0,
  postProcessingSourceIndex: 0,
  postProcessingSourceTotal: 0,
  postProcessingAggregateProgress: 0,
  postProcessingStartedAutomatically: false,
  activePostProcessingMeetingId: null,
  sessionAutoRetranscribeOnStop: false,
  sessionAutoRetranscribeDuringRecording: false,
  sessionAutoAnalyzeOnComplete: false,
  sessionAutoAnalyzeModes: [],
  sessionAutoAnalyzeCustomInstructions: '',
  sessionAutoAnalyzeTiming: 'afterStop',
  windowRetranscriptionStatus: null,
  isApplyingWindowedRetranscription: false,
  isAnalysisSectionExpanded: false,
  selectedAnalysisModes: [],
  analysisCustomInstructions: '',
  selectedAnalysisModelId: null,
  localAnalysisModels: [],
  apiAnalysisModels: [],
  useApiModelsForAnalysis: false,
  isLoadingAnalysisModels: false,
  isAnalyzing: false,
  analysisProgress: 0,
  analysisMessage: '',
  currentAnalysisMode: null,
  analysisJustCompleted: false,
  analysisStartedAutomatically: false,
  activeAnalysisMeetingId: null,
  isLoadingAnalysisHistory: false,
  isLoadingAnalysisResult: false,
  analysisResultRequestedFilename: null,
  analysisResultLoadError: null,
  isSidebarCollapsed: true,
  isLoadingMeetings: false,
  isLoadingMoreMeetings: false,
  hasMoreMeetings: false,
  meetingHistoryLoadMoreError: null,
  selectedMeetingId: null,
  displayedMeetingWorkOwnerId: null,
  isViewingPastMeeting: false,
  meetingSearchText: '',
  meetingSearchFilters: {
    queryMode: 'and',
    name: '', nameMode: 'and',
    purpose: '', purposeMode: 'and',
    participants: '', participantsMode: 'and',
    transcript: '', transcriptMode: 'and',
    source: '', sourceMode: 'and',
    startDate: null, endDate: null,
    processing: 'any',
    analysis: 'any',
  },
  microphoneAudioLevel: 0,
  systemAudioLevel: 0,
  microphoneInputRecoveryState: 'idle',
  microphoneInputRecoveryMessage: null,
  isCapturePaused: false,
  isLiveTranscriptionEnabled: true,
};

describe('MeetingAssistantApp collapse retention', () => {
  it('keeps the content subtree mounted and inert while collapsed', async () => {
    render(<MeetingAssistantApp />);
    const content = screen.getByText('Connecting to Notetaker…');

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));

    expect(content.isConnected).toBe(true);
    expect(content).toHaveAttribute('hidden');
    expect(content).toHaveAttribute('aria-hidden', 'true');
    expect(content).toHaveAttribute('inert');

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(content).toHaveAttribute('hidden');
    await settleHostWindowResize();

    expect(screen.getByText('Connecting to Notetaker…')).toBe(content);
    expect(content).not.toHaveAttribute('hidden');
    expect(content).not.toHaveAttribute('inert');
  });
});

describe('MeetingAssistantApp collapsed recording controls', () => {
  function connect(ui: MeetingBridgeEvent['ui']) {
    capturedEventHandler = null;
    render(<MeetingAssistantApp />);
    act(() => {
      capturedEventHandler!({
        type: 'snapshot',
        revision: 0,
        selectionGeneration: 0,
        protocolVersion: 4,
        ui,
        transcript: [],
        history: [],
        analysisHistory: [],
        proposals: [],
      });
    });
  }

  it('offers Pause and End only while collapsed and recording', () => {
    connect(minimalUI);
    expect(screen.queryByRole('button', { name: 'End recording' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.getByRole('button', { name: 'Pause recording' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End recording' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(screen.queryByRole('button', { name: 'End recording' })).toBeNull();
  });

  it('hides and inerts the connected body itself while collapsed, so the host window animates around a header-only page', async () => {
    connect(minimalUI);
    const body = document.querySelector('.meeting-body');
    expect(body).not.toBeNull();
    expect(body).not.toHaveAttribute('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(body).toHaveAttribute('hidden');
    expect(body).toHaveAttribute('inert');
    expect(body).toHaveAttribute('aria-hidden', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(body).toHaveAttribute('hidden');
    await settleHostWindowResize();
    expect(body).not.toHaveAttribute('hidden');
    expect(body).not.toHaveAttribute('inert');
  });

  it('shows no collapsed recording controls when nothing is recording', () => {
    connect({ ...minimalUI, isRecording: false });

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.queryByRole('button', { name: 'Pause recording' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End recording' })).toBeNull();
  });
});

describe('MeetingAssistantApp meter render isolation', () => {
  it('updates only the isolated bubble from a meter frame, leaving the connected transcript subtree unrendered', () => {
    transcriptRenderCount = 0;
    capturedEventHandler = null;
    render(<MeetingAssistantApp />);

    act(() => {
      capturedEventHandler!({
        type: 'snapshot',
        revision: 0,
        selectionGeneration: 0,
        protocolVersion: 4,
        ui: minimalUI,
        transcript: [],
        history: [],
        analysisHistory: [],
        proposals: [],
      });
    });

    expect(screen.getByTestId('transcript-render-count')).toHaveTextContent('1');
    expect(screen.getByTestId('bubble-audio-level')).toHaveTextContent('0');

    act(() => {
      publishMeetingMeter({ microphoneAudioLevel: 0.8, systemAudioLevel: 0.3 });
    });

    expect(screen.getByTestId('bubble-audio-level')).toHaveTextContent('0.8');
    expect(screen.getByTestId('transcript-render-count')).toHaveTextContent('1');
  });
});

describe('MeetingAssistantApp paused capture presentation', () => {
  const snapshotWith = (ui: MeetingBridgeEvent['ui'], revision: number): MeetingBridgeEvent => ({
    type: 'snapshot',
    revision,
    selectionGeneration: 0,
    protocolVersion: 4,
    ui,
    transcript: [],
    history: [],
    analysisHistory: [],
    proposals: [],
  });

  it('reserves recording red for a hot microphone and shows a paused capture in amber', () => {
    capturedEventHandler = null;
    render(<MeetingAssistantApp />);

    act(() => { capturedEventHandler!(snapshotWith(minimalUI, 0)); });
    const bubble = screen.getByTestId('bubble-audio-level');
    expect(bubble).toHaveAttribute('data-base-color', 'var(--recording-base)');
    expect(bubble).toHaveAttribute('data-mode', 'audioResponsive');
    expect(screen.getByTestId('window-chrome-subtitle')).toHaveTextContent('Recording · 00:05');
    expect(screen.getByTestId('window-chrome-subtitle')).toHaveAttribute('data-recording', 'true');

    act(() => {
      capturedEventHandler!(snapshotWith({ ...minimalUI, isCapturePaused: true }, 1));
      publishMeetingMeter({ microphoneAudioLevel: 0.8, systemAudioLevel: 0.3 });
    });
    const pausedBubble = screen.getByTestId('bubble-audio-level');
    expect(pausedBubble).toHaveAttribute('data-base-color', 'var(--text-tertiary)');
    expect(pausedBubble).toHaveAttribute('data-mode', 'ambient');
    expect(pausedBubble).toHaveTextContent('0');
    expect(screen.getByTestId('window-chrome-subtitle')).toHaveTextContent('Paused · 00:05');
    expect(screen.getByTestId('window-chrome-subtitle')).toHaveAttribute('data-recording', 'false');
  });
});

describe('MeetingAssistantApp Companion sidebar', () => {
  it('sits on the right edge as an end-side collapsible that reports no width while there is nothing to show', async () => {
    const { setCompanionPaneExtent } = await import('./bridge/meetingBridge');
    capturedEventHandler = null;
    render(<MeetingAssistantApp />);
    act(() => {
      capturedEventHandler!({
        type: 'snapshot',
        revision: 0,
        selectionGeneration: 0,
        protocolVersion: 4,
        ui: { ...minimalUI },
        transcript: [],
        history: [],
        analysisHistory: [],
        proposals: [],
      });
    });
    const sidebar = document.querySelector<HTMLElement>('.companion-collapsible')!;
    expect(sidebar).toHaveClass('basil-collapsible-sidebar', 'basil-collapsible-sidebar--end', 'is-collapsed');
    expect(sidebar.style.getPropertyValue('--basil-sidebar-collapsed-width')).toBe('0px');
    expect(sidebar.style.getPropertyValue('--basil-sidebar-expanded-width')).toBe('340px');
    expect(sidebar.previousElementSibling).toHaveClass('meeting-main-pane');
    expect(sidebar.previousElementSibling?.firstElementChild).toHaveClass('meeting-main-column');
    expect(setCompanionPaneExtent).toHaveBeenLastCalledWith(0);
  });
});

describe('MeetingAssistantApp history sidebar animation', () => {
  it('keeps both history sidebar states mounted so collapsing and expanding animate', () => {
    capturedEventHandler = null;
    render(<MeetingAssistantApp />);
    const snapshot = (revision: number, isSidebarCollapsed: boolean): MeetingBridgeEvent => ({
      type: 'snapshot',
      revision,
      selectionGeneration: 0,
      protocolVersion: 4,
      ui: { ...minimalUI, isSidebarCollapsed },
      transcript: [],
      history: [],
      analysisHistory: [],
      proposals: [],
    });

    act(() => { capturedEventHandler!(snapshot(0, true)); });
    const sidebar = document.querySelector<HTMLElement>('.meeting-history-collapsible')!;
    expect(sidebar).toHaveClass('basil-collapsible-sidebar', 'is-collapsed');
    expect(screen.getByRole('button', { name: 'Show meeting history' })).toBeTruthy();
    expect(sidebar.querySelector('.basil-collapsible-sidebar__layer--expanded')).toHaveAttribute('inert');

    act(() => { capturedEventHandler!(snapshot(1, false)); });
    expect(document.querySelector('.meeting-history-collapsible')).toBe(sidebar);
    expect(sidebar).toHaveClass('is-expanded');
    expect(sidebar.querySelector('.basil-collapsible-sidebar__layer--collapsed')).toHaveAttribute('inert');
  });
});

describe('MeetingAssistantApp embedded presentation', () => {
  afterEach(() => {
    delete document.documentElement.dataset.meetingAssistantEmbedded;
  });

  it('omits the standalone window chrome when the embedded marker is present at mount', () => {
    document.documentElement.dataset.meetingAssistantEmbedded = 'true';
    render(<MeetingAssistantApp />);

    expect(screen.queryByTestId('window-chrome-props')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull();
    expect(document.querySelector('.basil-webkit-window-frame--embedded')).toBeTruthy();
    expect(document.querySelector('.meeting-assistant-surface--embedded')).toBeTruthy();
    expect(screen.queryByTestId('bubble-audio-level')).toBeNull();
  });

  it('keeps window controls and collapse enabled when the embedded marker is absent', () => {
    render(<MeetingAssistantApp />);

    expect(screen.getByTestId('window-chrome-props')).toHaveTextContent(
      JSON.stringify({ hideWindowControls: false, canCollapse: true }),
    );
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy();
    expect(document.querySelector('.basil-webkit-window-frame--embedded')).toBeNull();
    expect(screen.getByTestId('bubble-audio-level')).toBeTruthy();
  });
});

describe('MeetingAssistantApp start failure notice', () => {
  function connectWith(ui: MeetingBridgeEvent['ui']) {
    capturedEventHandler = null;
    render(<MeetingAssistantApp />);
    act(() => {
      capturedEventHandler!({
        type: 'snapshot',
        revision: 0,
        selectionGeneration: 0,
        protocolVersion: 4,
        ui,
        transcript: [],
        history: [],
        analysisHistory: [],
        proposals: [],
      });
    });
  }

  it('shows why Start failed as an alert, so a failed Start is never silent', () => {
    connectWith({ ...minimalUI, isRecording: false, startFailureMessage: 'Recording could not start while connecting the audio sources. Nothing was recorded, so you can try Start again.' });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Recording could not start while connecting the audio sources.');
    expect(alert).toHaveClass('meeting-audio-recovery-notice');
  });

  it('shows no alert when the last Start succeeded or was never tried', () => {
    connectWith({ ...minimalUI, startFailureMessage: null });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hides a stale failure once a recording is running', () => {
    connectWith({ ...minimalUI, isRecording: true, startFailureMessage: 'Recording could not start.' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
