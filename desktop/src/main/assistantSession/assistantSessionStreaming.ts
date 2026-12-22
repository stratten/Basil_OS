import {
  appendThinkToken,
  flushThinkStream,
  newThinkStream,
  parseAssistantSessionError,
  requestErrorMessage,
  resolvePastePlan,
  thinkStreamOutput,
  type AssistantOutputPasteMode,
  type ThinkStreamState,
} from './assistantSessionLogic';
import type { AssistantSessionModel } from './assistantSessionModel';

export type StreamOutcome = { kind: 'completed' } | { kind: 'failed' } | { kind: 'canceled' } | { kind: 'error'; message: string };

interface StreamChunk {
  stage?: unknown;
  progress?: { message?: unknown; stage_progress?: unknown } | null;
  transcription?: unknown;
  assistant_output_token?: unknown;
  iteration_count?: unknown;
  complete?: unknown;
  error?: unknown;
  paste_decision?: unknown;
}

function applyStreamOutput(model: AssistantSessionModel, state: ThinkStreamState, isFinal: boolean): void {
  const output = thinkStreamOutput(state, isFinal);
  model.assistantOutput = output.assistantOutput;
  model.thinkingContent = output.thinkingContent;
}

/**
 * `processStreamingResponse` and the refinement loop: progress, transcription, `<think>`-split tokens, and the closing `complete` line. `checkStatus` turns a failed HTTP status into a message as the main flow does; the refinement request never checked its status, so its error body simply ends without completing.
 */
export async function streamAssistantOutput(
  model: AssistantSessionModel,
  routePath: string,
  form: FormData,
  options: { checkStatus: boolean; idleTimeoutMs: number; incompleteMessage: string; tracksRequest: boolean },
): Promise<StreamOutcome> {
  const signal = model.newRequestSignal();
  const state = newThinkStream();
  model.pasteDecision = null;
  model.pasteOutcome = null;
  let finalTranscription = '';
  let completedSuccessfully = false;
  let serverFailed = false;
  try {
    const result = await model.deps.api.postStreamLines(
      routePath,
      form,
      (line) => {
        if (model.isCanceled) return false;
        if (!line) return true;
        let chunk: StreamChunk;
        try {
          chunk = JSON.parse(line) as StreamChunk;
        } catch {
          return true;
        }
        if (!chunk || typeof chunk !== 'object') return true;
        if (chunk.stage === 'transcribing') {
          model.transcriptionStatus = 'running';
          if (chunk.progress && typeof chunk.progress === 'object') {
            model.transcriptionProgressMessage = typeof chunk.progress.message === 'string' ? chunk.progress.message : null;
            model.transcriptionProgressFraction = typeof chunk.progress.stage_progress === 'number' ? chunk.progress.stage_progress : null;
          }
          model.changed();
          return true;
        }
        if (typeof chunk.transcription === 'string') {
          finalTranscription = chunk.transcription;
          model.transcriptionText = chunk.transcription;
          if (options.tracksRequest) model.currentRequest = chunk.transcription;
          model.transcriptionStatus = 'completed';
          model.transcriptionProgressMessage = null;
          model.transcriptionProgressFraction = null;
        }
        if (options.tracksRequest && typeof chunk.iteration_count === 'number') model.iterationCount = chunk.iteration_count;
        if (typeof chunk.assistant_output_token === 'string') {
          appendThinkToken(state, chunk.assistant_output_token, false);
          applyStreamOutput(model, state, false);
        }
        if (chunk.complete === true) {
          flushThinkStream(state);
          applyStreamOutput(model, state, true);
          if (typeof chunk.error === 'string' && chunk.error) {
            model.assistantSessionStatus = 'failed';
            model.errorMessage = chunk.error;
            serverFailed = true;
          } else {
            model.pasteDecision = typeof chunk.paste_decision === 'string' ? chunk.paste_decision : null;
            model.assistantSessionStatus = 'completed';
            completedSuccessfully = true;
          }
          model.deps.historyChanged();
          model.changed();
          return false;
        }
        model.changed();
        return true;
      },
      { signal, idleTimeoutMs: options.idleTimeoutMs },
    );
    if (result.aborted || model.isCanceled) return { kind: 'canceled' };
    if (options.checkStatus && (result.status < 200 || result.status > 299)) {
      return { kind: 'error', message: parseAssistantSessionError(result.errorLine ?? `HTTP ${result.status}`, result.status) };
    }
  } catch (error) {
    if (model.isCanceled) return { kind: 'canceled' };
    return { kind: 'error', message: requestErrorMessage(error) };
  } finally {
    model.releaseRequestSignal(signal);
  }
  if (finalTranscription) {
    model.transcriptionText = finalTranscription;
    if (options.tracksRequest) model.currentRequest = finalTranscription;
  }
  if (serverFailed || model.assistantSessionStatus === 'failed') return { kind: 'failed' };
  if (!completedSuccessfully) {
    model.assistantSessionStatus = 'failed';
    model.errorMessage = options.incompleteMessage;
    model.deps.historyChanged();
    model.changed();
    return { kind: 'failed' };
  }
  return { kind: 'completed' };
}

/** `performCompletionPaste`: applies the paste mode and the source-app safeguard, records the outcome, and reports whether anything was pasted. */
export async function runCompletionPaste(model: AssistantSessionModel, mode: AssistantOutputPasteMode): Promise<boolean> {
  const { deps } = model;
  const storedSource = model.pasteSourceProcessId;
  const source = storedSource !== null && deps.isProcessRunning(storedSource) ? storedSource : null;
  model.pasteTargetApplicationName = model.pasteSourceApplicationName;
  const plan = resolvePastePlan({
    mode,
    decision: model.pasteDecision,
    hasOutput: model.assistantOutput.length > 0,
    sourceProcessIdentifier: source,
    frontmostProcessIdentifier: await deps.frontmostProcessId().catch(() => null),
    basilProcessIdentifier: deps.basilProcessId,
  });
  if (plan.kind === 'skip') {
    model.pasteOutcome = plan.outcome;
    model.changed();
    return false;
  }
  if (plan.kind === 'reactivateThenPaste' && (source === null || !(await deps.activateAndAwaitFrontmost(source).catch(() => false)))) {
    model.pasteOutcome = 'targetUnavailable';
    model.changed();
    return false;
  }
  await deps.pasteOutput(model.assistantOutput);
  model.pasteOutcome = 'pasted';
  model.changed();
  return true;
}

/** `startAssistantSessionFlowFromSetup`: a typed run against supplied context, with no screenshot or OCR. */
export async function startAssistantSessionFlowFromSetup(model: AssistantSessionModel, instruction: string, contextText: string, modelId: string | null): Promise<void> {
  Object.assign(model, {
    isCanceled: false, ocrText: contextText, ocrStatus: 'completed', transcriptionStatus: 'completed', inputMode: 'type', typedInstruction: instruction,
    typedInputSubmissionRequested: true, inputCommitted: true, selectedModelId: modelId, errorMessage: null, combinedResult: '', assistantOutput: '',
    thinkingContent: null,
  });
  model.changed();
  let sessionId: string;
  try {
    sessionId = await startSessionFromText(model, contextText);
  } catch (error) {
    model.assistantSessionStatus = 'failed';
    model.errorMessage = `Failed to start session: ${requestErrorMessage(error)}`;
    model.changed();
    return;
  }
  model.sessionId = sessionId;
  model.assistantSessionStatus = 'running';
  model.changed();
  const form = new FormData();
  const trimmed = instruction.trim();
  if (trimmed) form.append('instruction_text', trimmed);
  if (modelId) form.append('model_id', modelId);
  const outcome = await streamAssistantOutput(model, `/assistant-sessions/${encodeURIComponent(sessionId)}/process-input`, form, {
    checkStatus: true,
    idleTimeoutMs: 600_000,
    incompleteMessage: 'The response ended before completion.',
    tracksRequest: false,
  });
  if (outcome.kind === 'error' && !model.isCanceled) {
    model.assistantSessionStatus = 'failed';
    model.errorMessage = outcome.message;
    model.changed();
  } else if (outcome.kind === 'completed') {
    void model.handleAutoActions();
  }
}

async function startSessionFromText(model: AssistantSessionModel, contextText: string): Promise<string> {
  const signal = model.newRequestSignal();
  let sessionId: string | null = null;
  let failure: Error | null = null;
  try {
    const result = await model.deps.api.postStreamLines(
      '/assistant-sessions/start_from_text',
      { context_text: contextText },
      (line) => {
        const trimmed = line.trim();
        if (!trimmed) return true;
        try {
          const chunk = JSON.parse(trimmed) as { session_id?: unknown; error?: unknown };
          if (typeof chunk.error === 'string' && chunk.error) failure = new Error(chunk.error);
          else if (typeof chunk.session_id === 'string') sessionId = chunk.session_id;
          else failure = new Error('The data couldn’t be read because it is missing.');
        } catch {
          failure = new Error('The data couldn’t be read because it isn’t in the correct format.');
        }
        return false;
      },
      { signal, idleTimeoutMs: 60_000 },
    );
    if (result.status !== 0 && (result.status < 200 || result.status > 299)) throw new Error(`start_from_text returned HTTP ${result.status}`);
  } finally {
    model.releaseRequestSignal(signal);
  }
  if (failure) throw failure;
  if (sessionId === null) throw new Error('start_from_text closed before returning a session id');
  return sessionId;
}

export function enterRefinementMode(model: AssistantSessionModel): void {
  if (model.assistantSessionStatus !== 'completed') return;
  model.isRefinementMode = true;
  model.showRefinementIndicator = true;
  if (!model.initialRequest) model.initialRequest = model.transcriptionText;
  model.transcriptionStatus = 'idle';
  model.assistantSessionStatus = 'idle';
  model.errorMessage = null;
  model.changed();
}

export async function startRefinementRecording(model: AssistantSessionModel): Promise<void> {
  if (!model.isRefinementMode) return;
  model.transcriptionStatus = 'running';
  model.changed();
  try {
    await model.startRecording();
  } catch (error) {
    if (model.transcriptionStatus !== 'running') return;
    model.handleError(`Failed to start refinement recording: ${requestErrorMessage(error)}`);
  }
}

/** Typing replaces an in-progress spoken refinement, whose audio is thrown away. */
export function discardRefinementRecordingForTypedInput(model: AssistantSessionModel): void {
  if (!model.isRefinementMode || !(model.isRecording || model.transcriptionStatus === 'running')) return;
  model.transcriptionStatus = 'idle';
  model.stopAudio(false);
  model.changed();
}

export async function processRefinementAudio(model: AssistantSessionModel): Promise<void> {
  if (model.sessionId === null || model.recordedAudio() === null) {
    model.handleError('No audio data available for refinement');
    return;
  }
  model.transcriptionStatus = 'completed';
  model.assistantSessionStatus = 'running';
  model.changed();
  await refineDirectly(model, null);
}

export async function processRefinementText(model: AssistantSessionModel, instructionText: string): Promise<void> {
  const trimmed = instructionText.trim();
  if (!trimmed) {
    model.handleError('Refinement requires a non-empty instruction');
    return;
  }
  if (model.sessionId === null) {
    model.handleError('No session available for refinement');
    return;
  }
  model.transcriptionStatus = 'completed';
  model.assistantSessionStatus = 'running';
  model.changed();
  await refineDirectly(model, trimmed);
}

/** `processRefinementStreamDirectly`: the refine route, then the same paste as a first answer without the close. */
async function refineDirectly(model: AssistantSessionModel, instructionText: string | null): Promise<void> {
  const sessionId = model.sessionId;
  if (sessionId === null) {
    model.handleError('No session ID available for refinement streaming');
    return;
  }
  const audio = model.recordedAudio();
  if (instructionText === null && (!audio || audio.length === 0)) {
    model.handleError('No instruction or audio data available for refinement streaming');
    return;
  }
  const form = new FormData();
  if (instructionText !== null) form.append('instruction_text', instructionText);
  else if (audio) form.append('audio_file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'refinement_audio.wav');
  if (model.selectedModelId) form.append('model_id', model.selectedModelId);
  const outcome = await streamAssistantOutput(model, `/assistant-sessions/${encodeURIComponent(sessionId)}/refine`, form, {
    checkStatus: false,
    idleTimeoutMs: 60_000,
    incompleteMessage: 'The refinement ended before completion.',
    tracksRequest: true,
  });
  if (outcome.kind === 'error') {
    model.handleError(`Failed to process refinement stream: ${outcome.message}`);
    return;
  }
  if (outcome.kind !== 'completed') return;
  const settings = await model.loadCompletionSettings();
  if (settings) await runCompletionPaste(model, settings.pasteMode);
}

/** `saveAsSample(explicitContent:)`: sends the explicit text, else the edit in progress, else the answer. */
export function saveAsSample(model: AssistantSessionModel, explicitContent: string | null): void {
  const sessionId = model.sessionId;
  if (sessionId === null || model.sampleSaved) return;
  model.savingSample = true;
  model.changed();
  const content = explicitContent ? explicitContent : model.isEditMode && model.editableContent ? model.editableContent : model.assistantOutput || null;
  void model.deps.api
    .postJson<{ status?: unknown }>(`/assistant-sessions/${encodeURIComponent(sessionId)}/save-sample`, content === null ? undefined : { content })
    .then((response) => {
      if (response?.status === 'saved') model.sampleSaved = true;
    })
    .catch(() => undefined)
    .finally(() => {
      model.savingSample = false;
      model.changed();
    });
}

/** `cancelOperation`: stops everything, frees the backend session, and closes the widget. */
export function cancelOperation(model: AssistantSessionModel): void {
  model.isCanceled = true;
  model.abortRequests();
  if (model.isRecording || model.deps.microphone.isStarting) model.stopAudio(false);
  const sessionId = model.sessionId;
  if (sessionId) void model.deps.api.deleteJson(`/assistant-sessions/${encodeURIComponent(sessionId)}`, 5_000).catch(() => undefined);
  Object.assign(model, {
    ocrStatus: 'failed', transcriptionStatus: 'failed', assistantSessionStatus: 'failed', errorMessage: 'Operation canceled by user', transcriptionText: '',
    assistantOutput: '', thinkingContent: null, ocrText: null, sessionId: null,
  });
  model.changed();
  model.onCloseRequest();
}
