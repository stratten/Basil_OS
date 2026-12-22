import { currentThermalState } from '../nativeHelper/systemThermalState';
import type { MeetingSession } from './meetingSession';
import { transcriptLineDto, type TranscriptLineDto } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

/** `meetingBridgeProtocolVersion`. */
export const MEETING_PROTOCOL_VERSION = 4;
/** `MeetingBridgePublisher.focusRequestReplaySeconds`. */
const FOCUS_REQUEST_REPLAY_MS = 5_000;
const SILENT_MICROPHONE_MESSAGE = 'Your microphone is only delivering silence. Another app, such as a call, may be using it.';

export interface MeetingPresentationSink {
  event(windowId: string, event: JsonRecord): void;
  meter(windowId: string, payload: { microphoneAudioLevel: number; systemAudioLevel: number }): void;
}

export interface MeetingPublisherEnvironment {
  getTheme(): unknown;
  getFonts(): unknown;
  getPort(): number;
  isCompanionWindowOpen(): boolean;
  /** Proposal DTOs from the bound proposal store, or none. */
  buildProposals(): JsonRecord[];
}

/** `PostProcessingProgressMath.progressLabel`. */
export function postProcessingProgressLabel(message: string, sourceIndex: number, sourceTotal: number): string {
  if (!message.startsWith('Re-transcribing')) return message;
  return sourceTotal > 1 ? `Re-transcribing — source ${sourceIndex} of ${sourceTotal}` : 'Re-transcribing';
}

/** `TranscriptPatchDTO.make`. */
export function makeTranscriptPatch(previous: TranscriptLineDto[], current: TranscriptLineDto[]): { orderedIDs: string[]; upserts: TranscriptLineDto[]; removedIDs: string[] } {
  const previousById = new Map(previous.map((line) => [line.id, JSON.stringify(line)]));
  const currentIds = new Set(current.map((line) => line.id));
  const upserts = current.filter((line) => previousById.get(line.id) !== JSON.stringify(line));
  const removedIDs = previous.map((line) => line.id).filter((id) => !currentIds.has(id));
  const orderedIDs = current.map((line) => line.id);
  const sameOrder = previous.length === orderedIDs.length && previous.every((line, index) => line.id === orderedIDs[index]);
  if (sameOrder && upserts.length === 0 && removedIDs.length === 0) return { orderedIDs: [], upserts: [], removedIDs: [] };
  return { orderedIDs, upserts, removedIDs };
}

export function isEmptyTranscriptPatch(patch: { orderedIDs: string[]; upserts: unknown[]; removedIDs: string[] }): boolean {
  return patch.orderedIDs.length === 0 && patch.upserts.length === 0 && patch.removedIDs.length === 0;
}

function reasoningModelDto(model: { id: string; name: string; displayName: string; provider: string; isApiModel: boolean }): JsonRecord {
  return {
    id: model.id,
    name: model.name,
    displayName: model.displayName,
    provider: model.provider,
    isApiModel: model.isApiModel,
    category: model.isApiModel && model.provider.toLowerCase() === 'custom' ? 'custom' : model.isApiModel ? 'api' : 'local',
  };
}

/**
 * Port of `MeetingBridgePublisher`: one revision counter per attached presentation, a full snapshot at revision 0 after each `reactReady`, and coalesced deltas for every later change. Meter levels travel on their own unrevisioned channel.
 */
export class MeetingPublisher {
  private readonly revisions = new Map<string, number>();
  selectionGeneration = 0;
  private lastSelectedMeetingId: string | null = null;
  private focusRequestNonce = 0;
  private lastFocusRequest: { request: JsonRecord; issuedAt: number } | null = null;
  private lastUi: JsonRecord | null = null;
  private lastUiKey: string | null = null;
  private lastTranscript: TranscriptLineDto[] = [];
  private lastHistoryKey = '[]';
  private lastAnalysisHistoryKey = '[]';
  private lastAnalysisResult: JsonRecord | null = null;
  private lastProposals: JsonRecord[] = [];
  private reconcileScheduled = false;
  private transcriptScheduled = false;

  constructor(
    private readonly session: MeetingSession,
    private readonly sink: MeetingPresentationSink,
    private readonly env: MeetingPublisherEnvironment,
  ) {}

  attach(windowId: string): void {
    this.revisions.set(windowId, 0);
  }

  detach(windowId: string): void {
    this.revisions.delete(windowId);
  }

  get presentationIds(): string[] {
    return [...this.revisions.keys()];
  }

  get currentAnalysisResult(): JsonRecord | null {
    return this.lastAnalysisResult;
  }

  sendSnapshot(windowId: string): void {
    if (!this.revisions.has(windowId)) return;
    this.synchronizeSelectionGeneration();
    const ui = this.buildUi();
    this.lastUi = ui;
    this.lastUiKey = this.uiKey(ui);
    this.lastTranscript = this.buildTranscript();
    const history = this.session.vm.meetings;
    this.lastHistoryKey = JSON.stringify(history);
    const analysisHistory = this.session.vm.analysisHistory;
    this.lastAnalysisHistoryKey = JSON.stringify(analysisHistory);
    this.lastProposals = this.env.buildProposals();
    this.revisions.set(windowId, 0);
    this.sink.event(windowId, {
      type: 'snapshot',
      revision: 0,
      selectionGeneration: this.selectionGeneration,
      protocolVersion: MEETING_PROTOCOL_VERSION,
      ui,
      transcript: this.lastTranscript,
      history,
      analysisHistory,
      analysisResult: this.lastAnalysisResult,
      proposals: this.lastProposals,
      theme: this.env.getTheme(),
      fonts: this.env.getFonts(),
    });
    this.sink.meter(windowId, {
      microphoneAudioLevel: this.session.vm.microphoneAudioLevel,
      systemAudioLevel: this.session.vm.systemAudioLevel,
    });
    this.replayRecentFocusRequest(windowId, Date.now());
  }

  /** Called for every published change; coalesces into one reconcile per event-loop turn, like the publisher's `objectWillChange` sink. */
  scheduleReconcile(): void {
    if (this.reconcileScheduled) return;
    this.reconcileScheduled = true;
    setImmediate(() => {
      this.reconcileScheduled = false;
      if (!this.session.isDisposed) this.reconcile();
    });
  }

  scheduleTranscriptPatch(): void {
    if (this.transcriptScheduled) return;
    this.transcriptScheduled = true;
    queueMicrotask(() => {
      this.transcriptScheduled = false;
      if (!this.session.isDisposed) this.emitTranscriptPatch();
    });
  }

  publishMeter(): void {
    const payload = { microphoneAudioLevel: this.session.vm.microphoneAudioLevel, systemAudioLevel: this.session.vm.systemAudioLevel };
    for (const windowId of this.revisions.keys()) this.sink.meter(windowId, payload);
  }

  publishValidationError(code: string, message: string): void {
    this.broadcast('validationError', { validationErrorCode: code, validationErrorMessage: message });
  }

  publishThemeChanged(): void {
    this.broadcast('themeChanged', { theme: this.env.getTheme(), fonts: this.env.getFonts() });
  }

  publishAnalysisResult(result: JsonRecord): void {
    this.lastAnalysisResult = result;
    this.lastProposals = this.env.buildProposals();
    this.broadcast('analysisResultDelta', { analysisResult: result });
    this.broadcast('proposalsDelta', { proposals: this.lastProposals });
  }

  /** Re-derives proposals from the bound store and sends them only when they changed. */
  emitProposalsDelta(): void {
    const next = this.env.buildProposals();
    if (JSON.stringify(next) === JSON.stringify(this.lastProposals)) return;
    this.lastProposals = next;
    this.broadcast('proposalsDelta', { proposals: next });
  }

  publishFocusRequest(request: { target: string; itemId: string; startSeconds: number | null; endSeconds: number | null }, now = Date.now()): number {
    this.focusRequestNonce += 1;
    const dto: JsonRecord = { target: request.target, itemId: request.itemId, startSeconds: request.startSeconds, endSeconds: request.endSeconds, nonce: this.focusRequestNonce };
    this.lastFocusRequest = { request: dto, issuedAt: now };
    this.broadcast('focusRequest', { focusRequest: dto });
    return this.focusRequestNonce;
  }

  advanceSelectionGeneration(): void {
    this.selectionGeneration += 1;
    this.lastSelectedMeetingId = this.session.vm.selectedMeetingId;
  }

  private replayRecentFocusRequest(windowId: string, now: number): void {
    const last = this.lastFocusRequest;
    if (!last || now - last.issuedAt > FOCUS_REQUEST_REPLAY_MS || !this.revisions.has(windowId)) return;
    const next = (this.revisions.get(windowId) ?? 0) + 1;
    this.revisions.set(windowId, next);
    this.sink.event(windowId, {
      type: 'focusRequest',
      revision: next,
      selectionGeneration: this.selectionGeneration,
      protocolVersion: MEETING_PROTOCOL_VERSION,
      focusRequest: last.request,
    });
  }

  private synchronizeSelectionGeneration(): void {
    if (this.session.vm.selectedMeetingId !== this.lastSelectedMeetingId) {
      this.lastSelectedMeetingId = this.session.vm.selectedMeetingId;
      this.selectionGeneration += 1;
    }
  }

  private emitTranscriptPatch(): void {
    this.synchronizeSelectionGeneration();
    const next = this.buildTranscript();
    const patch = makeTranscriptPatch(this.lastTranscript, next);
    if (isEmptyTranscriptPatch(patch)) return;
    this.lastTranscript = next;
    this.broadcast('transcriptDelta', { transcriptPatch: patch });
  }

  reconcile(): void {
    this.synchronizeSelectionGeneration();
    const ui = this.buildUi();
    const key = this.uiKey(ui);
    if (key !== this.lastUiKey) {
      this.lastUi = ui;
      this.lastUiKey = key;
      this.broadcast('sessionDelta', { ui });
    }
    const history = this.session.vm.meetings;
    const historyKey = JSON.stringify(history);
    if (historyKey !== this.lastHistoryKey) {
      this.lastHistoryKey = historyKey;
      this.broadcast('historyDelta', { history });
    }
    const analysisHistory = this.session.vm.analysisHistory;
    const analysisHistoryKey = JSON.stringify(analysisHistory);
    if (analysisHistoryKey !== this.lastAnalysisHistoryKey) {
      this.lastAnalysisHistoryKey = analysisHistoryKey;
      this.broadcast('analysisHistoryDelta', { analysisHistory });
    }
  }

  private broadcast(type: string, fields: JsonRecord): void {
    for (const windowId of [...this.revisions.keys()]) {
      const next = (this.revisions.get(windowId) ?? 0) + 1;
      this.revisions.set(windowId, next);
      this.sink.event(windowId, { type, revision: next, selectionGeneration: this.selectionGeneration, protocolVersion: MEETING_PROTOCOL_VERSION, ...fields });
    }
  }

  private uiKey(ui: JsonRecord): string {
    return JSON.stringify({ ...ui, microphoneAudioLevel: 0, systemAudioLevel: 0 });
  }

  private buildTranscript(): TranscriptLineDto[] {
    return this.session.vm.transcriptionLines.map(transcriptLineDto);
  }

  /** `buildUIState()`. */
  buildUi(): JsonRecord {
    const vm = this.session.vm;
    const recovery = vm.microphoneInputRecoveryState;
    return {
      isRecording: vm.isRecording,
      statusMessage: vm.statusMessage,
      recordingTimeString: vm.recordingTimeString,
      connectionState: vm.connectionState,
      meetingName: vm.meetingName,
      meetingPurpose: vm.meetingPurpose,
      meetingParticipants: vm.meetingParticipants,
      isSystemAudioAvailable: vm.isSystemAudioAvailable,
      availableAudioProcesses: vm.availableAudioProcesses,
      enableMicrophone: vm.enableMicrophone,
      systemAudioCaptureMode: vm.systemAudioCaptureMode,
      selectedAudioProcessId: vm.selectedAudioProcessId,
      transcriptionState: vm.transcriptionState,
      accumulatedDuration: vm.accumulatedDuration,
      lastTriggerReason: vm.lastTriggerReason,
      availableModels: vm.transcriptionModelOptions.map((model) => ({
        id: model.id,
        name: model.displayName,
        displayName: model.displayName,
        provider: model.provider,
        category: model.isApiModel && model.provider?.toLowerCase() === 'custom' ? 'custom' : model.isApiModel ? 'api' : 'local',
      })),
      selectedModel: vm.selectedModel,
      isLoadingModels: vm.isLoadingModels,
      hasRecordedAudio: vm.hasRecordedAudio,
      hasTranscription: vm.hasTranscription,
      isPostProcessing: vm.isPostProcessing,
      postProcessingModel: vm.postProcessingModel,
      postProcessingProgress: vm.postProcessingProgress,
      postProcessingStage: vm.postProcessingStage,
      postProcessingMessage: postProcessingProgressLabel(vm.postProcessingMessage, vm.postProcessingSourceIndex, vm.postProcessingSourceTotal),
      postProcessingCurrentTime: vm.postProcessingCurrentTime,
      postProcessingTotalTime: vm.postProcessingTotalTime,
      postProcessingETA: vm.postProcessingETA,
      postProcessingSourceIndex: vm.postProcessingSourceIndex,
      postProcessingSourceTotal: vm.postProcessingSourceTotal,
      postProcessingAggregateProgress: vm.postProcessingAggregateProgress,
      postProcessingStartedAutomatically: vm.postProcessingStartedAutomatically,
      activePostProcessingMeetingId: vm.activePostProcessingMeetingId,
      sessionAutoRetranscribeOnStop: vm.sessionAutoRetranscribeOnStop,
      sessionAutoRetranscribeDuringRecording: vm.sessionAutoRetranscribeDuringRecording,
      sessionAutoAnalyzeOnComplete: vm.sessionAutoAnalyzeOnComplete,
      sessionAutoAnalyzeModes: vm.sessionAutoAnalyzeModes,
      sessionAutoAnalyzeCustomInstructions: vm.sessionAutoAnalyzeCustomInstructions,
      sessionAutoAnalyzeTiming: vm.sessionAutoAnalyzeTiming,
      windowRetranscriptionStatus: vm.windowRetranscriptionStatus,
      isApplyingWindowedRetranscription: vm.isApplyingWindowedRetranscription,
      isAnalysisSectionExpanded: vm.isAnalysisSectionExpanded,
      selectedAnalysisModes: [...vm.selectedAnalysisModes].sort(),
      analysisCustomInstructions: vm.analysisCustomInstructions,
      selectedAnalysisModelId: vm.selectedAnalysisModelId,
      localAnalysisModels: vm.localAnalysisModels.map(reasoningModelDto),
      apiAnalysisModels: vm.apiAnalysisModels.map(reasoningModelDto),
      useApiModelsForAnalysis: vm.useApiModelsForAnalysis,
      isLoadingAnalysisModels: vm.isLoadingAnalysisModels,
      isAnalyzing: vm.isAnalyzing,
      analysisProgress: vm.analysisProgress,
      analysisMessage: vm.analysisMessage,
      currentAnalysisMode: vm.currentAnalysisMode,
      analysisJustCompleted: vm.analysisJustCompleted,
      analysisStartedAutomatically: vm.analysisStartedAutomatically,
      activeAnalysisMeetingId: vm.activeAnalysisMeetingId,
      isLoadingAnalysisHistory: vm.isLoadingAnalysisHistory,
      isLoadingAnalysisResult: vm.isLoadingAnalysisResult,
      analysisResultRequestedFilename: vm.analysisResultRequestedFilename,
      analysisResultLoadError: vm.analysisResultLoadError,
      isSidebarCollapsed: vm.isSidebarCollapsed,
      isLoadingMeetings: vm.isLoadingMeetings,
      isLoadingMoreMeetings: vm.isLoadingMoreMeetings,
      hasMoreMeetings: vm.hasMoreMeetings,
      meetingHistoryLoadMoreError: vm.meetingHistoryLoadMoreError,
      selectedMeetingId: vm.selectedMeetingId,
      displayedMeetingWorkOwnerId: vm.selectedMeetingId ?? this.session.currentMeetingId,
      isViewingPastMeeting: vm.isViewingPastMeeting,
      meetingSearchText: vm.meetingSearchText,
      meetingSearchFilters: vm.meetingSearchFilters,
      microphoneAudioLevel: vm.microphoneAudioLevel,
      systemAudioLevel: vm.systemAudioLevel,
      microphoneInputRecoveryState: recovery.kind === 'idle' ? (vm.isMicrophoneSilent ? 'silent' : 'idle') : recovery.kind,
      microphoneInputRecoveryMessage: recovery.kind === 'failed' ? recovery.message : recovery.kind === 'idle' && vm.isMicrophoneSilent ? SILENT_MICROPHONE_MESSAGE : null,
      isCapturePaused: vm.isCapturePaused,
      isLiveTranscriptionEnabled: vm.sessionLiveTranscriptionEnabled,
      liveEngineOverride: vm.sessionLiveEngineOverride,
      companionApiPort: this.env.getPort(),
      recordingMeetingId: vm.isRecording ? this.session.currentMeetingId : null,
      thermalState: currentThermalState(),
      isCompanionWindowOpen: this.env.isCompanionWindowOpen(),
      autoEndCountdown: vm.autoEndCountdown,
      startFailureMessage: vm.startFailureMessage,
    };
  }
}
