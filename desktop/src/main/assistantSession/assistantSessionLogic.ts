/** Pure pieces of Dill (`AssistantSessionViewModel` and its window controller) that the model and window build on. */

export type AssistantSessionStatus = 'idle' | 'running' | 'completed' | 'failed';
export type AssistantSessionInputMode = 'speak' | 'type';
export type AssistantOutputPasteMode = 'always' | 'auto' | 'never';
export type AssistantSessionPasteOutcome = 'pasted' | 'shown' | 'switchedApps' | 'targetUnavailable';
export type AssistantSessionPastePlan =
  | { kind: 'skip'; outcome: AssistantSessionPasteOutcome | null }
  | { kind: 'pasteNow' }
  | { kind: 'reactivateThenPaste' };

export interface Size {
  width: number;
  height: number;
}

/** `TextSelectionResult`, as `text.detectSelection` reports it. */
export interface TextSelection {
  hasSelection: boolean;
  selectedText: string;
  containingText: string;
  applicationName: string;
  confidence: number;
}

export const EMPTY_SELECTION: TextSelection = { hasSelection: false, selectedText: '', containingText: '', applicationName: 'Unknown', confidence: 0 };

export function parseTextSelection(raw: unknown): TextSelection {
  if (!raw || typeof raw !== 'object') return EMPTY_SELECTION;
  const record = raw as Record<string, unknown>;
  if (record.hasSelection !== true || typeof record.selectedText !== 'string') return EMPTY_SELECTION;
  return {
    hasSelection: true,
    selectedText: record.selectedText,
    containingText: typeof record.containingText === 'string' ? record.containingText : '',
    applicationName: typeof record.applicationName === 'string' ? record.applicationName : 'Unknown',
    confidence: typeof record.confidence === 'number' ? record.confidence : 0,
  };
}

export interface ModelInfo {
  id: string;
  displayName: string;
  isApiModel: boolean;
}

export interface CompletionSettings {
  pasteMode: AssistantOutputPasteMode;
  closeOnInsert: boolean;
}

/** `JSONDecoder`'s message for a line that is not a valid start chunk. */
export const UNREADABLE_DATA_MESSAGE = 'The data couldn’t be read because it isn’t in the correct format.';

/** `URLError.localizedDescription` for the failures a loopback request can hit. */
export function requestErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return 'Could not connect to the server.';
  return message;
}

export interface Frame extends Size {
  x: number;
  y: number;
}

/** `StreamingState`. */
export interface ThinkStreamState {
  content: string;
  thinking: string;
  buffer: string;
  isInsideThinking: boolean;
}

const THINK_START = '<think>';
const THINK_END = '</think>';

export function newThinkStream(): ThinkStreamState {
  return { content: '', thinking: '', buffer: '', isInsideThinking: false };
}

/** Moves all but the last `keep` characters of the buffer into `content` or `thinking`, counting whole code points so an emoji is never split. */
function flushAllBut(state: ThinkStreamState, keep: number): void {
  const characters = Array.from(state.buffer);
  const count = Math.max(0, characters.length - keep);
  if (count === 0) return;
  const segment = characters.slice(0, count).join('');
  if (state.isInsideThinking) state.thinking += segment;
  else state.content += segment;
  state.buffer = characters.slice(count).join('');
}

/** `processStreamingToken`: splits `<think>` blocks out of the answer while holding back a possible partial tag at the end of the buffer. */
export function appendThinkToken(state: ThinkStreamState, token: string, isFinal: boolean): void {
  state.buffer += token;
  while (state.buffer.length > 0) {
    const tag = state.isInsideThinking ? THINK_END : THINK_START;
    const index = state.buffer.indexOf(tag);
    if (index < 0) {
      flushAllBut(state, tag.length - 1);
      break;
    }
    const segment = state.buffer.slice(0, index);
    if (state.isInsideThinking) state.thinking += segment;
    else state.content += segment;
    state.buffer = state.buffer.slice(index + tag.length);
    state.isInsideThinking = !state.isInsideThinking;
  }
  if (isFinal) flushThinkStream(state);
}

/** `flushStreamingBuffer`: whatever is left belongs to the block the stream is in. */
export function flushThinkStream(state: ThinkStreamState): void {
  flushAllBut(state, 0);
}

/** `updateUIFromStreamingState`: the final update trims both parts, and empty thinking is reported as none. */
export function thinkStreamOutput(state: ThinkStreamState, isFinal: boolean): { assistantOutput: string; thinkingContent: string | null } {
  const content = isFinal ? state.content.trim() : state.content;
  const thinking = isFinal ? state.thinking.trim() : state.thinking;
  return { assistantOutput: content, thinkingContent: thinking ? thinking : null };
}

const THRESHOLD_MESSAGE = 'Your Basil Cloud usage threshold was reached. Please review your billing settings to continue.';
const PAYMENT_MESSAGE = 'Basil Cloud needs a payment method before it can continue. Please add one in settings.';
const AUTH_MESSAGE = 'Authentication failed. Please log out and log back in.';

/** `parseErrorMessage`: the first line of a failed stream, as text the widget can show. It reads the server's error string, not anything the person typed. */
export function parseAssistantSessionError(rawError: string, statusCode: number): string {
  let serverError: string | null = null;
  try {
    const parsed = JSON.parse(rawError) as { error?: unknown };
    if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') serverError = parsed.error;
  } catch {
    serverError = null;
  }
  if (serverError !== null) {
    const lowered = serverError.toLowerCase();
    if (lowered.includes('invalid') && lowered.includes('token')) return AUTH_MESSAGE;
    if (lowered.includes('expired') && lowered.includes('token')) return 'Your session has expired. Please log out and log back in.';
    if (lowered.includes('threshold')) return THRESHOLD_MESSAGE;
    if (lowered.includes('payment')) return PAYMENT_MESSAGE;
    if (lowered.includes('subscription')) return 'Subscription inactive. Please check your subscription status.';
    return serverError;
  }
  if (statusCode === 401) return AUTH_MESSAGE;
  if (statusCode === 402) return rawError.toLowerCase().includes('threshold') ? THRESHOLD_MESSAGE : PAYMENT_MESSAGE;
  if (statusCode === 403) return 'Access forbidden. Your subscription may be inactive.';
  if (statusCode === 404) return 'Service not found. Please try again.';
  if (statusCode >= 500 && statusCode <= 599) return 'Server error. Please try again in a moment.';
  return `Request failed with status ${statusCode}. Please try again.`;
}

/** `resolveAssistantSessionPastePlan`: output only goes to the app that was frontmost when the hotkey fired; Basil being frontmost means the person clicked the widget, so that app is re-activated first. */
export function resolvePastePlan(input: {
  mode: AssistantOutputPasteMode;
  decision: string | null;
  hasOutput: boolean;
  sourceProcessIdentifier: number | null;
  frontmostProcessIdentifier: number | null;
  basilProcessIdentifier: number;
}): AssistantSessionPastePlan {
  if (!input.hasOutput || input.mode === 'never') return { kind: 'skip', outcome: null };
  if (input.mode === 'auto' && input.decision !== 'insert') return { kind: 'skip', outcome: 'shown' };
  if (input.sourceProcessIdentifier === null) return { kind: 'skip', outcome: 'targetUnavailable' };
  if (input.frontmostProcessIdentifier === input.sourceProcessIdentifier) return { kind: 'pasteNow' };
  if (input.frontmostProcessIdentifier === input.basilProcessIdentifier) return { kind: 'reactivateThenPaste' };
  return { kind: 'skip', outcome: 'switchedApps' };
}

/** The two `ReasoningSettingsModel` fields Dill reads after a response. Swift's strict decode fails the whole read when either is missing. */
export function parseCompletionSettings(raw: unknown): CompletionSettings | null {
  const settings = raw && typeof raw === 'object' ? (raw as { settings?: unknown }).settings : null;
  if (!settings || typeof settings !== 'object') return null;
  const record = settings as Record<string, unknown>;
  const mode = record.assistant_output_paste_mode;
  const close = record.close_assistant_session_on_insert;
  if ((mode !== 'always' && mode !== 'auto' && mode !== 'never') || typeof close !== 'boolean') return null;
  return { pasteMode: mode, closeOnInsert: close };
}

/** `idealWindowSizeForCurrentModality`. */
export function modalityWindowSize(inputMode: AssistantSessionInputMode, inputCommitted: boolean): Size {
  return inputMode === 'type' && !inputCommitted ? { width: 550, height: 420 } : { width: 260, height: 120 };
}

export const COLLAPSED_RESULT_SIZE: Size = { width: 260, height: 87 };
export const RESET_WIDGET_SIZE: Size = { width: 450, height: 220 };
export const DEFAULT_WIDGET_SIZE: Size = { width: 300, height: 138 };

/** `updateIdealSizes(shouldPersist: true)`: about 60 characters a line, 3 to 35 lines, inside a 520-wide window between 250 and 900 tall. */
export function persistedResultSize(assistantOutput: string): { textHeight: number; window: Size } {
  const estimatedLines = Math.max(3, Math.min(35, Math.floor(Array.from(assistantOutput).length / 60)));
  const textHeight = Math.min(700, Math.max(120, 80 + estimatedLines * 20));
  return { textHeight, window: { width: 520, height: Math.min(900, Math.max(250, textHeight + 150)) } };
}

const SCREEN_MARGIN = 20;

/** `presentWindow`: the widget opens 20 points in from the top-right corner of the visible screen. */
export function topRightFrame(size: Size, workArea: Frame): Frame {
  return {
    x: Math.round(workArea.x + workArea.width - size.width - SCREEN_MARGIN),
    y: Math.round(workArea.y + SCREEN_MARGIN),
    width: Math.round(size.width),
    height: Math.round(size.height),
  };
}

/** `resizeWindow(to:)`: keeps the top-right corner still, fits the size inside the screen less 20-point margins, and returns null when nothing would change. */
export function anchoredResizeFrame(current: Frame, requested: Size, workArea: Frame | null): Frame | null {
  const width = Math.min(requested.width, Math.max(1, (workArea?.width ?? requested.width) - SCREEN_MARGIN * 2));
  const height = Math.min(requested.height, Math.max(1, (workArea?.height ?? requested.height) - SCREEN_MARGIN * 2));
  if (Math.abs(current.width - width) <= 0.5 && Math.abs(current.height - height) <= 0.5) return null;
  let x = current.x + current.width - width;
  let y = current.y;
  if (workArea) {
    x = Math.min(Math.max(x, workArea.x + SCREEN_MARGIN), workArea.x + workArea.width - width - SCREEN_MARGIN);
    y = Math.min(Math.max(y, workArea.y + SCREEN_MARGIN), workArea.y + workArea.height - height - SCREEN_MARGIN);
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** The resize target Swift remembers in `lastAutomaticResizeTarget`, so a repeat request for the same size is ignored. */
export function clampedResizeTarget(requested: Size, workArea: Frame | null): Size {
  return {
    width: Math.min(requested.width, Math.max(1, (workArea?.width ?? requested.width) - SCREEN_MARGIN * 2)),
    height: Math.min(requested.height, Math.max(1, (workArea?.height ?? requested.height) - SCREEN_MARGIN * 2)),
  };
}

export function sameSize(a: Size | null, b: Size): boolean {
  return a !== null && Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5;
}

export type BubbleMode = 'audioResponsive' | 'processing' | 'ambient';

export function bubbleMode(isRecording: boolean, isProcessing: boolean): BubbleMode {
  if (isRecording) return 'audioResponsive';
  return isProcessing ? 'processing' : 'ambient';
}

/** The snapshot's change signature: `audioLevel` travels in meter events, so it never counts as a change. */
export function snapshotSignature(payload: Record<string, unknown>): string {
  const { audioLevel: _audioLevel, ...rest } = payload;
  return JSON.stringify(sortKeys(rest));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}
