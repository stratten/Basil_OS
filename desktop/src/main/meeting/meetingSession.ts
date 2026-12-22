import type { AudioSource, TranscriptionLine } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

export type ConnectionState = 'ready' | 'recording' | 'error' | 'connecting';
export type TranscriptionState = 'loadingModels' | 'idle' | 'listening' | 'transcribing';
export type SystemAudioCaptureMode = 'none' | 'selectedProcess' | 'globalOutput';
export type MicrophoneRecoveryState = { kind: 'idle' } | { kind: 'reconnecting' } | { kind: 'failed'; message: string };

export interface MeetingSearchFilters {
  queryMode: 'and' | 'or';
  name: string;
  nameMode: 'and' | 'or';
  purpose: string;
  purposeMode: 'and' | 'or';
  participants: string;
  participantsMode: 'and' | 'or';
  transcript: string;
  transcriptMode: 'and' | 'or';
  source: string;
  sourceMode: 'and' | 'or';
  startDate: string | null;
  endDate: string | null;
  processing: 'any' | 'complete' | 'incomplete';
  analysis: 'any' | 'has_analysis' | 'no_analysis';
}

export function clearedMeetingSearchFilters(): MeetingSearchFilters {
  return {
    queryMode: 'and',
    name: '',
    nameMode: 'and',
    purpose: '',
    purposeMode: 'and',
    participants: '',
    participantsMode: 'and',
    transcript: '',
    transcriptMode: 'and',
    source: '',
    sourceMode: 'and',
    startDate: null,
    endDate: null,
    processing: 'any',
    analysis: 'any',
  };
}

/** `MeetingHistorySearchFilters.isActive`. */
export function searchFiltersAreActive(filters: MeetingSearchFilters): boolean {
  return (
    [filters.name, filters.purpose, filters.participants, filters.transcript, filters.source].some((value) => value.trim() !== '') ||
    filters.startDate !== null ||
    filters.endDate !== null ||
    filters.processing !== 'any' ||
    filters.analysis !== 'any'
  );
}

/** `ReasoningModelInfoVM`. */
export interface AnalysisModelInfo {
  id: string;
  name: string;
  displayName: string;
  provider: string;
  isApiModel: boolean;
}

/** `TranscriptionModelOption`. */
export interface TranscriptionModelChoice {
  id: string;
  displayName: string;
  provider: string | null;
  isApiModel: boolean;
}

export interface WindowRetranscriptionStatus {
  id: string;
  source: AudioSource;
  start: number;
  end: number;
  phase: 'running' | 'applying' | 'completed' | 'failed';
  message: string | null;
}

export interface AutoEndCountdown {
  deadlineEpochMs: number;
  totalSeconds: number;
}

/** "Meeting yyyy-MM-dd HH:mm" in local time, the default name every new meeting gets. */
export function defaultMeetingName(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `Meeting ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Every published and internal property of `LiveTranscriptionViewModel` the Notetaker host uses, with the same initial values. */
export function initialMeetingSessionState(isSidebarCollapsed: boolean) {
  return {
    isRecording: false,
    statusMessage: 'Ready to start transcription',
    startFailureMessage: null as string | null,
    transcriptionLines: [] as TranscriptionLine[],
    microphoneTranscript: [] as TranscriptionLine[],
    systemAudioTranscript: [] as TranscriptionLine[],
    recordingTimeString: '00:00',
    microphoneAudioLevel: 0,
    systemAudioLevel: 0,
    connectionState: 'ready' as ConnectionState,
    meetingName: defaultMeetingName(),
    meetingPurpose: '',
    meetingParticipants: '',
    isSystemAudioAvailable: false,
    availableAudioProcesses: [] as JsonRecord[],
    enableMicrophone: true,
    systemAudioCaptureMode: 'globalOutput' as SystemAudioCaptureMode,
    selectedAudioProcessId: null as number | null,
    isCapturePaused: false,
    sessionLiveTranscriptionEnabled: true,
    sessionLiveEngineOverride: null as string | null,
    liveTranscriptionSelectionTouched: false,
    liveTranscriptionWasDisabledThisPart: false,
    transcriptionState: 'loadingModels' as TranscriptionState,
    accumulatedDuration: 0,
    lastTriggerReason: null as string | null,
    availableModels: [] as string[],
    transcriptionModelOptions: [] as TranscriptionModelChoice[],
    selectedModel: '',
    isLoadingModels: false,
    microphoneMeetingId: null as string | null,
    systemAudioMeetingId: null as string | null,
    sessionId: null as string | null,
    autoStartedBundleId: null as string | null,
    autoEndCountdown: null as AutoEndCountdown | null,
    isAutoEndDismissed: false,
    isAwaitingAutoEndSource: false,
    recordingMode: 'fresh' as 'fresh' | 'resume',
    resumeTimelineOffsetSeconds: 0,
    recordingPartIndex: 0,
    resumedFromMeetingId: null as string | null,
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
    activePostProcessingMeetingId: null as string | null,
    postProcessingAggregateProgress: 0,
    postProcessingStartedAutomatically: false,
    sessionAutoRetranscribeOnStop: false,
    sessionAutoAnalyzeOnComplete: false,
    sessionAutoAnalyzeModes: [] as string[],
    sessionAutoAnalyzeCustomInstructions: '',
    sessionAutoAnalyzeTiming: 'after',
    sessionAutoRetranscribeDuringRecording: false,
    sessionRetranscribeWindowSeconds: 600,
    sessionAutomationSeeded: false,
    windowRetranscriptionStatus: null as WindowRetranscriptionStatus | null,
    isApplyingWindowedRetranscription: false,
    isAnalysisSectionExpanded: false,
    selectedAnalysisModes: [] as string[],
    analysisCustomInstructions: '',
    selectedAnalysisModelId: null as string | null,
    localAnalysisModels: [] as AnalysisModelInfo[],
    apiAnalysisModels: [] as AnalysisModelInfo[],
    useApiModelsForAnalysis: false,
    isLoadingAnalysisModels: false,
    isAnalyzing: false,
    analysisProgress: 0,
    analysisMessage: '',
    currentAnalysisMode: null as string | null,
    analysisJustCompleted: false,
    analysisStartedAutomatically: false,
    activeAnalysisMeetingId: null as string | null,
    analysisHistory: [] as JsonRecord[],
    isLoadingAnalysisHistory: false,
    isLoadingAnalysisResult: false,
    analysisResultRequestedFilename: null as string | null,
    analysisResultRequestedMeetingId: null as string | null,
    analysisResultLoadError: null as string | null,
    isSidebarCollapsed,
    meetings: [] as JsonRecord[],
    selectedMeetingId: null as string | null,
    isLoadingMeetings: false,
    isLoadingMoreMeetings: false,
    hasMoreMeetings: false,
    meetingHistoryLoadMoreError: null as string | null,
    isViewingPastMeeting: false,
    meetingSearchText: '',
    meetingSearchFilters: clearedMeetingSearchFilters(),
    meetingHistoryRequestGeneration: 0,
    microphoneInputRecoveryState: { kind: 'idle' } as MicrophoneRecoveryState,
    isMicrophoneSilent: false,
  };
}

export type MeetingSessionState = ReturnType<typeof initialMeetingSessionState>;

/** Fields whose assignment is not a published change: internal bookkeeping and the meter levels, which travel on their own channel. */
const UNPUBLISHED_FIELDS = new Set<string>([
  'liveTranscriptionSelectionTouched',
  'liveTranscriptionWasDisabledThisPart',
  'sessionId',
  'autoStartedBundleId',
  'isAutoEndDismissed',
  'isAwaitingAutoEndSource',
  'recordingMode',
  'resumeTimelineOffsetSeconds',
  'recordingPartIndex',
  'resumedFromMeetingId',
  'sessionAutomationSeeded',
  'sessionRetranscribeWindowSeconds',
  'analysisResultRequestedMeetingId',
  'meetingHistoryRequestGeneration',
]);

export interface MeetingSessionObserver {
  /** Any published field changed; the observer coalesces these into one reconcile per turn. */
  changed(): void;
  transcriptChanged(): void;
  meterChanged(): void;
}

/**
 * The single live Notetaker session (`LiveTranscriptionViewModel`) shared by every presentation. `vm` is a proxy over the state: assigning any published field notifies the observer, the way `@Published` drives `objectWillChange`. Arrays and objects must be replaced, not mutated in place, for a change to be seen.
 */
export class MeetingSession {
  readonly vm: MeetingSessionState;
  private disposed = false;

  constructor(isSidebarCollapsed: boolean, private readonly observer: MeetingSessionObserver) {
    const target = initialMeetingSessionState(isSidebarCollapsed);
    this.vm = new Proxy(target, {
      set: (obj, key, value) => {
        const record = obj as unknown as Record<string | symbol, unknown>;
        if (record[key] === value) return true;
        record[key] = value;
        if (this.disposed || typeof key !== 'string' || UNPUBLISHED_FIELDS.has(key)) return true;
        if (key === 'microphoneAudioLevel' || key === 'systemAudioLevel') {
          this.observer.meterChanged();
        } else {
          if (key === 'transcriptionLines') this.observer.transcriptChanged();
          this.observer.changed();
        }
        return true;
      },
    });
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    this.disposed = true;
  }

  /** `currentMeetingId`. */
  get currentMeetingId(): string | null {
    return this.vm.microphoneMeetingId ?? this.vm.systemAudioMeetingId;
  }

  /** `isViewingActiveAnalysisMeeting`. */
  get isViewingActiveAnalysisMeeting(): boolean {
    return this.vm.activeAnalysisMeetingId === (this.vm.selectedMeetingId ?? this.currentMeetingId);
  }
}
