import { isAnalysisMode } from './meetingAnalysisResult';
import type { MeetingAnalysisController } from './meetingAnalysis';
import type { MeetingHistoryController } from './meetingHistory';
import type { MeetingProposalStore } from './meetingProposals';
import type { MeetingPublisher } from './meetingPublisher';
import type { MeetingSearchFilters, MeetingSession, SystemAudioCaptureMode } from './meetingSession';

type JsonRecord = Record<string, unknown>;

/** `LiveTranscriptionViewModel.liveEngineChoices`. */
export const LIVE_ENGINE_CHOICES = ['local', 'deepgram', 'assemblyai', 'basil_account'];
const SYSTEM_AUDIO_CAPTURE_MODES: SystemAudioCaptureMode[] = ['none', 'selectedProcess', 'globalOutput'];
const MAX_FOCUS_ITEM_ID_LENGTH = 128;
const MAX_INSTRUCTION_CHARACTERS = 2_000;
const MAX_CONTEXT_CHARACTERS = 4_000;
const COMPANION_FALLBACK_CONTEXT = 'Opened from a Notetaker Companion suggestion.';

/** The capture and transcript-processing half of the view model. */
export interface MeetingRecordingActions {
  startRecording(): void;
  stopRecording(): void;
  pauseCapture(): void;
  resumeCapture(): Promise<void>;
  dismissAutoEnd(): void;
  cancelActiveRecording(): Promise<void>;
  setSessionLiveTranscriptionEnabled(enabled: boolean): void;
  setSessionLiveEngineOverride(engine: string | null): void;
  setSelectedAudioProcess(process: JsonRecord): void;
  startPostProcessing(operation: string, startedAutomatically: boolean): Promise<void>;
}

export interface MeetingFocusRequest {
  target: 'transcript' | 'companion';
  itemId: string;
  startSeconds: number | null;
  endSeconds: number | null;
}

export interface MeetingIntentContext {
  session: MeetingSession;
  publisher: MeetingPublisher;
  history: MeetingHistoryController;
  analysis: MeetingAnalysisController;
  recording: MeetingRecordingActions;
  proposals(): MeetingProposalStore | null;
  currentAnalysisFilename(): string | null;
  currentAnalysisCustomInstructions(): string | null;
  copyText(text: string, rich: boolean): void;
  showCompanionWindow(): void;
  deliverFocusRequest(request: MeetingFocusRequest): void;
  openCompanionAssistantSession(instruction: string, contextText: string): void;
  openAppSettings(): void;
  openTodo(todoId: string): void;
  openAgentTask(agentTaskId: string): void;
}

type Optional<T> = { kind: 'absent' } | { kind: 'value'; value: T } | { kind: 'invalid' };

function optionalString(key: string, payload: JsonRecord): Optional<string> {
  if (!(key in payload)) return { kind: 'absent' };
  return typeof payload[key] === 'string' ? { kind: 'value', value: payload[key] as string } : { kind: 'invalid' };
}

function optionalBool(key: string, payload: JsonRecord): Optional<boolean> {
  if (!(key in payload)) return { kind: 'absent' };
  return typeof payload[key] === 'boolean' ? { kind: 'value', value: payload[key] as boolean } : { kind: 'invalid' };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Strict `yyyy-MM-dd` in the Gregorian calendar, as the non-lenient Swift formatter parses it. */
function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function optionalIsoDate(key: string, payload: JsonRecord): { ok: true; value: string | null } | { ok: false } {
  if (!(key in payload) || payload[key] === null) return { ok: true, value: null };
  const value = payload[key];
  if (typeof value !== 'string') return { ok: false };
  if (value !== '' && !isIsoDate(value)) return { ok: false };
  return { ok: true, value: value === '' ? null : value };
}

const TERM_MODES = ['and', 'or'];
const PROCESSING_FILTERS = ['any', 'complete', 'incomplete'];
const ANALYSIS_FILTERS = ['any', 'has_analysis', 'no_analysis'];

export function meetingHistorySearchFilters(payload: JsonRecord): MeetingSearchFilters | null {
  const keys = ['queryMode', 'name', 'nameMode', 'purpose', 'purposeMode', 'participants', 'participantsMode', 'transcript', 'transcriptMode', 'source', 'sourceMode', 'processing', 'analysis'];
  const values: Record<string, string> = {};
  for (const key of keys) {
    if (typeof payload[key] !== 'string') return null;
    values[key] = payload[key] as string;
  }
  const modes = ['queryMode', 'nameMode', 'purposeMode', 'participantsMode', 'transcriptMode', 'sourceMode'];
  if (!modes.every((key) => TERM_MODES.includes(values[key]))) return null;
  if (!PROCESSING_FILTERS.includes(values.processing) || !ANALYSIS_FILTERS.includes(values.analysis)) return null;
  const start = optionalIsoDate('startDate', payload);
  const end = optionalIsoDate('endDate', payload);
  if (!start.ok || !end.ok) return null;
  if (start.value !== null && end.value !== null && start.value > end.value) return null;
  return {
    queryMode: values.queryMode as 'and' | 'or',
    name: values.name,
    nameMode: values.nameMode as 'and' | 'or',
    purpose: values.purpose,
    purposeMode: values.purposeMode as 'and' | 'or',
    participants: values.participants,
    participantsMode: values.participantsMode as 'and' | 'or',
    transcript: values.transcript,
    transcriptMode: values.transcriptMode as 'and' | 'or',
    source: values.source,
    sourceMode: values.sourceMode as 'and' | 'or',
    startDate: start.value,
    endDate: end.value,
    processing: values.processing as MeetingSearchFilters['processing'],
    analysis: values.analysis as MeetingSearchFilters['analysis'],
  };
}

/** `MeetingFocusRequest(target:payload:)`. */
export function meetingFocusRequest(target: 'transcript' | 'companion', payload: JsonRecord): MeetingFocusRequest | null {
  const itemId = payload.itemId;
  if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > MAX_FOCUS_ITEM_ID_LENGTH) return null;
  if (target === 'companion') return { target, itemId, startSeconds: null, endSeconds: null };
  const start = payload.startSeconds;
  const end = payload.endSeconds;
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || end < start) return null;
  return { target, itemId, startSeconds: start, endSeconds: end };
}

/** `CompanionAssistantSessionRequest(payload:)`. */
export function companionAssistantSessionRequest(payload: JsonRecord): { instruction: string; contextText: string } | null {
  if (typeof payload.instruction !== 'string') return null;
  const instruction = payload.instruction.trim();
  if (instruction === '' || [...instruction].length > MAX_INSTRUCTION_CHARACTERS) return null;
  const rawContext = typeof payload.contextText === 'string' ? payload.contextText.trim() : '';
  const contextText = rawContext === '' ? COMPANION_FALLBACK_CONTEXT : [...rawContext].slice(0, MAX_CONTEXT_CHARACTERS).join('');
  return { instruction, contextText };
}

function int32Value(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? value : null;
}

/** Port of `MeetingSessionCoordinator.handleWebIntent`: every intent is validated against current state, and a malformed or stale one publishes a validation error instead of acting. */
export function handleMeetingIntent(ctx: MeetingIntentContext, type: string, payload: JsonRecord): void {
  const { session, publisher, history, analysis, recording } = ctx;
  if (session.isDisposed) return;
  const vm = session.vm;
  const fail = (code: string, message: string) => publisher.publishValidationError(code, message);
  switch (type) {
    case 'toggleRecording':
      if (vm.isRecording) {
        recording.stopRecording();
      } else {
        if (vm.isViewingPastMeeting) return fail('recording_unavailable', 'Resume the selected meeting or start a new meeting first.');
        recording.startRecording();
      }
      return;
    case 'startNewMeeting':
      if (vm.isRecording) return fail('recording_active', 'End the active meeting before starting a new one.');
      publisher.advanceSelectionGeneration();
      void history.startNewMeeting();
      return;
    case 'resumeMeeting':
      if (!vm.isViewingPastMeeting || vm.isRecording) return fail('resume_unavailable', 'That meeting cannot be resumed right now.');
      void history.resumeSelectedMeeting();
      return;
    case 'pauseRecording':
      if (!vm.isRecording || vm.isCapturePaused || vm.connectionState !== 'recording') return fail('pause_unavailable', 'Recording can be paused once capture is running.');
      recording.pauseCapture();
      return;
    case 'resumeRecording':
      if (!vm.isRecording || !vm.isCapturePaused) return fail('resume_recording_unavailable', 'There is no paused recording to resume.');
      void recording.resumeCapture();
      return;
    case 'dismissAutoEnd':
      if (!vm.isRecording || vm.autoEndCountdown === null) return fail('auto_end_unavailable', 'There is no automatic end to cancel.');
      recording.dismissAutoEnd();
      return;
    case 'cancelRecording':
      if (!vm.isRecording) return fail('cancel_unavailable', 'There is no active recording to cancel.');
      publisher.advanceSelectionGeneration();
      void recording.cancelActiveRecording();
      return;
    case 'setLiveTranscription':
      if (typeof payload.enabled !== 'boolean') return fail('invalid_live_transcription', 'The live transcription setting was malformed.');
      recording.setSessionLiveTranscriptionEnabled(payload.enabled);
      return;
    case 'setLiveEngine': {
      const engine = payload.engine;
      if (!(engine === null || engine === undefined || (typeof engine === 'string' && LIVE_ENGINE_CHOICES.includes(engine)))) return fail('invalid_live_engine', 'The live transcription engine was not recognized.');
      recording.setSessionLiveEngineOverride(typeof engine === 'string' ? engine : null);
      return;
    }
    case 'selectMeeting': {
      const meetingId = payload.meetingId;
      if (typeof meetingId !== 'string' || !vm.meetings.some((meeting) => meeting.id === meetingId)) return fail('stale_meeting', 'That meeting is no longer available.');
      void history.selectMeeting(meetingId);
      return;
    }
    case 'deleteMeeting': {
      const meetingId = payload.meetingId;
      if (typeof meetingId !== 'string' || !vm.meetings.some((meeting) => meeting.id === meetingId)) return fail('stale_meeting', 'That meeting is no longer available.');
      if (vm.isAnalyzing && vm.activeAnalysisMeetingId === meetingId) return fail('analysis_active', 'That meeting cannot be deleted while its analysis is in progress.');
      void history.deleteMeeting(meetingId);
      return;
    }
    case 'setSidebarCollapsed':
      if (typeof payload.collapsed !== 'boolean') return fail('invalid_sidebar_state', 'The sidebar state was malformed.');
      history.setSidebarCollapsed(payload.collapsed);
      return;
    case 'setMeetingSearch':
      if (typeof payload.text !== 'string') return fail('invalid_search', 'The meeting search text was malformed.');
      vm.meetingHistoryRequestGeneration += 1;
      vm.meetingSearchText = payload.text;
      history.triggerMeetingSearch();
      return;
    case 'setMeetingSearchFilters': {
      const filters = meetingHistorySearchFilters(payload);
      if (!filters) return fail('invalid_search_filters', 'The meeting search filters were malformed.');
      vm.meetingHistoryRequestGeneration += 1;
      vm.meetingSearchFilters = filters;
      history.triggerMeetingSearch();
      return;
    }
    case 'loadMoreMeetings':
      void history.loadMoreMeetingHistory();
      return;
    case 'updateMetadata': {
      const name = optionalString('name', payload);
      const purpose = optionalString('purpose', payload);
      const participants = optionalString('participants', payload);
      if (name.kind === 'invalid' || purpose.kind === 'invalid' || participants.kind === 'invalid') return fail('invalid_metadata', 'Meeting metadata was malformed.');
      if (name.kind === 'value') vm.meetingName = name.value;
      if (purpose.kind === 'value') vm.meetingPurpose = purpose.value;
      if (participants.kind === 'value') vm.meetingParticipants = participants.value;
      history.scheduleMeetingMetadataSave();
      return;
    }
    case 'setAudioSource':
      handleSetAudioSource(ctx, payload, fail);
      return;
    case 'setPostProcessingModel': {
      const model = payload.model;
      if (vm.isPostProcessing || typeof model !== 'string' || !vm.availableModels.includes(model)) return fail('invalid_post_processing_model', 'That transcript model is not available.');
      vm.postProcessingModel = model;
      return;
    }
    case 'startPostProcessing': {
      const operation = payload.operation;
      if (vm.isRecording || !vm.hasRecordedAudio || vm.isPostProcessing || typeof operation !== 'string' || !['transcribe', 'diarize'].includes(operation)) return fail('post_processing_unavailable', 'Transcript processing cannot start in the current state.');
      void recording.startPostProcessing(operation, false);
      return;
    }
    case 'setAutomation':
      handleSetAutomation(ctx, payload, fail);
      return;
    case 'setAnalysisConfiguration':
      handleSetAnalysisConfiguration(ctx, payload, fail);
      return;
    case 'startAnalysis':
      if (vm.isRecording || !vm.hasTranscription || vm.isAnalyzing || vm.selectedAnalysisModes.length === 0 || vm.selectedAnalysisModelId === null) return fail('analysis_unavailable', 'Analysis cannot start with the current selection.');
      void analysis.startMeetingAnalysis();
      return;
    case 'viewAnalysis': {
      const filename = payload.filename;
      if (typeof filename !== 'string' || filename === '') return;
      const meetingId = analysis.analysisViewTargetMeetingId(filename, typeof payload.meetingId === 'string' ? payload.meetingId : null);
      if (meetingId === null) return fail('analysis_not_found', 'That analysis is no longer available.');
      void analysis.viewAnalysis(meetingId, filename);
      return;
    }
    case 'deleteAnalysis': {
      const filename = payload.filename;
      const meetingId = vm.selectedMeetingId ?? vm.activeAnalysisMeetingId;
      if (typeof filename !== 'string' || filename === '' || !vm.analysisHistory.some((entry) => entry.filename === filename) || meetingId === null) return;
      void analysis.deleteAnalysis(meetingId, filename);
      return;
    }
    case 'retryAnalysisModes': {
      const filename = payload.filename;
      const modes = payload.modes;
      if (typeof filename !== 'string' || filename === '' || !isStringArray(modes) || modes.length === 0) return;
      const currentFilename = ctx.currentAnalysisFilename();
      if (currentFilename !== null && currentFilename !== filename) return fail('stale_analysis', 'That analysis result is no longer active.');
      if (!modes.every(isAnalysisMode)) return fail('invalid_retry_modes', 'One or more retry modes are unsupported.');
      analysis.retryFailedAnalysisModes(modes, ctx.currentAnalysisCustomInstructions());
      return;
    }
    case 'copyText':
      if (typeof payload.text !== 'string') return;
      ctx.copyText(payload.text, payload.rich === true);
      return;
    case 'updateProposal': {
      const proposalId = payload.proposalId;
      if (typeof proposalId !== 'string') return;
      const store = ctx.proposals();
      if (typeof payload.draftPrompt === 'string') store?.updateDraft(proposalId, payload.draftPrompt);
      if (typeof payload.isEditingDraft === 'boolean') store?.setEditing(proposalId, payload.isEditingDraft);
      return;
    }
    case 'promoteProposalToTodo':
      if (typeof payload.proposalId === 'string' && payload.proposalId !== '') void ctx.proposals()?.submit(payload.proposalId);
      return;
    case 'startProposalNow':
      if (typeof payload.proposalId === 'string' && payload.proposalId !== '') void ctx.proposals()?.startNow(payload.proposalId);
      return;
    case 'openProposalTodo':
      if (typeof payload.todoId === 'string' && payload.todoId !== '') ctx.openTodo(payload.todoId);
      return;
    case 'openProposalAgentTask':
      if (typeof payload.agentTaskId === 'string' && payload.agentTaskId !== '') ctx.openAgentTask(payload.agentTaskId);
      return;
    case 'promoteAllProposalsToTodos':
      void ctx.proposals()?.submitAllEligible();
      return;
    case 'combineProposals':
      if (Array.isArray(payload.proposalIds) && payload.proposalIds.every((id) => typeof id === 'string')) {
        void ctx.proposals()?.combine(payload.proposalIds as string[], typeof payload.title === 'string' ? payload.title : null);
      }
      return;
    case 'splitProposal':
      if (typeof payload.proposalId === 'string' && payload.proposalId !== '') void ctx.proposals()?.split(payload.proposalId);
      return;
    case 'dismissProposal':
      if (typeof payload.proposalId === 'string') ctx.proposals()?.dismiss(payload.proposalId);
      return;
    case 'restoreProposal':
      if (typeof payload.proposalId === 'string') ctx.proposals()?.restore(payload.proposalId);
      return;
    case 'openCompanionWindow':
      ctx.showCompanionWindow();
      return;
    case 'focusTranscript':
    case 'focusCompanionItem': {
      const request = meetingFocusRequest(type === 'focusTranscript' ? 'transcript' : 'companion', payload);
      if (!request) return fail('focus_request_invalid', 'That link could not be followed.');
      ctx.deliverFocusRequest(request);
      return;
    }
    case 'openCompanionAssistantSession': {
      const request = companionAssistantSessionRequest(payload);
      if (!request) return fail('companion_assistant_session_invalid', 'That follow-up could not be opened.');
      ctx.openCompanionAssistantSession(request.instruction, request.contextText);
      return;
    }
    case 'openAppSettings':
      ctx.openAppSettings();
      return;
    default:
      return;
  }
}

function handleSetAudioSource(ctx: MeetingIntentContext, payload: JsonRecord, fail: (code: string, message: string) => void): void {
  const vm = ctx.session.vm;
  if (vm.isRecording || vm.isViewingPastMeeting) return fail('audio_source_locked', 'Audio sources cannot be changed while recording or viewing a past meeting.');
  let requestedMicrophone: boolean | null = null;
  if ('enableMicrophone' in payload) {
    if (typeof payload.enableMicrophone !== 'boolean') return fail('invalid_audio_source', 'The microphone selection was malformed.');
    requestedMicrophone = payload.enableMicrophone;
  }
  let requestedMode: SystemAudioCaptureMode | null = null;
  if ('captureMode' in payload) {
    const mode = payload.captureMode;
    if (typeof mode !== 'string' || !SYSTEM_AUDIO_CAPTURE_MODES.includes(mode as SystemAudioCaptureMode)) return fail('invalid_audio_mode', 'That audio capture mode is not supported.');
    requestedMode = mode as SystemAudioCaptureMode;
  }
  let requestedProcess: JsonRecord | null = null;
  if ('processId' in payload) {
    const processId = int32Value(payload.processId);
    if (processId === null) return fail('invalid_process', 'That app selection was malformed.');
    const all = vm.availableAudioProcesses.flatMap((group) => (Array.isArray(group.processes) ? (group.processes as JsonRecord[]) : []));
    const match = all.find((process) => process.id === processId && process.audioActive === true);
    if (!match) return fail('stale_process', 'That app is no longer available.');
    requestedProcess = match;
  }
  if (requestedMicrophone !== null) vm.enableMicrophone = requestedMicrophone;
  if (requestedMode !== null) vm.systemAudioCaptureMode = requestedMode;
  if (requestedProcess !== null) ctx.recording.setSelectedAudioProcess(requestedProcess);
}

function handleSetAutomation(ctx: MeetingIntentContext, payload: JsonRecord, fail: (code: string, message: string) => void): void {
  const vm = ctx.session.vm;
  const onStop = optionalBool('autoRetranscribeOnStop', payload);
  const during = optionalBool('autoRetranscribeDuringRecording', payload);
  const autoAnalyze = optionalBool('autoAnalyzeOnComplete', payload);
  const instructions = optionalString('autoAnalyzeCustomInstructions', payload);
  if (onStop.kind === 'invalid' || during.kind === 'invalid' || autoAnalyze.kind === 'invalid' || instructions.kind === 'invalid') return fail('invalid_automation', 'The automation configuration was malformed.');
  let modes: string[] | null = null;
  if ('autoAnalyzeModes' in payload) {
    const raw = payload.autoAnalyzeModes;
    if (!isStringArray(raw) || !raw.every((mode) => isAnalysisMode(mode) && mode !== 'custom')) return fail('invalid_automation_mode', 'One or more automatic analysis modes are unsupported.');
    modes = raw;
  }
  let timing: string | null = null;
  if ('autoAnalyzeTiming' in payload) {
    const raw = payload.autoAnalyzeTiming;
    if (typeof raw !== 'string' || !['before', 'after'].includes(raw)) return fail('invalid_analysis_timing', 'Automatic analysis timing must be before or after re-transcription.');
    timing = raw;
  }
  if (onStop.kind === 'value') vm.sessionAutoRetranscribeOnStop = onStop.value;
  if (during.kind === 'value') vm.sessionAutoRetranscribeDuringRecording = during.value;
  if (autoAnalyze.kind === 'value') vm.sessionAutoAnalyzeOnComplete = autoAnalyze.value;
  if (modes !== null) vm.sessionAutoAnalyzeModes = modes;
  if (instructions.kind === 'value') vm.sessionAutoAnalyzeCustomInstructions = instructions.value;
  if (timing !== null) vm.sessionAutoAnalyzeTiming = timing as 'before' | 'after';
}

function handleSetAnalysisConfiguration(ctx: MeetingIntentContext, payload: JsonRecord, fail: (code: string, message: string) => void): void {
  const vm = ctx.session.vm;
  let modes: string[] | null = null;
  if ('modes' in payload) {
    const raw = payload.modes;
    if (!isStringArray(raw) || !raw.every(isAnalysisMode)) return fail('invalid_analysis_mode', 'One or more analysis modes are unsupported.');
    modes = [...new Set(raw)];
  }
  const instructions = optionalString('customInstructions', payload);
  const expanded = optionalBool('isExpanded', payload);
  if (instructions.kind === 'invalid' || expanded.kind === 'invalid') return fail('invalid_analysis_configuration', 'The analysis configuration was malformed.');
  let modelId: string | null = null;
  if ('modelId' in payload) {
    const raw = payload.modelId;
    const available = [...vm.localAnalysisModels, ...vm.apiAnalysisModels].map((model) => model.id);
    if (typeof raw !== 'string' || !available.includes(raw)) return fail('invalid_analysis_model', 'That analysis model is no longer available.');
    modelId = raw;
  }
  if (modes !== null) vm.selectedAnalysisModes = modes;
  if (instructions.kind === 'value') vm.analysisCustomInstructions = instructions.value;
  if (modelId !== null) vm.selectedAnalysisModelId = modelId;
  if (expanded.kind === 'value') vm.isAnalysisSectionExpanded = expanded.value;
}
