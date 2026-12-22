import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ screen: {} }));

import { historyWindowOrigin, parseRehydrateResponse } from './assistantOutputHistoryHost';
import { parseDefaultInputMode, parsePushToTalk, parseUseRegionSelection } from './assistantSessionHotkey';
import {
  anchoredResizeFrame,
  appendThinkToken,
  bubbleMode,
  clampedResizeTarget,
  modalityWindowSize,
  newThinkStream,
  parseAssistantSessionError,
  parseCompletionSettings,
  parseTextSelection,
  persistedResultSize,
  requestErrorMessage,
  resolvePastePlan,
  snapshotSignature,
  thinkStreamOutput,
  topRightFrame,
} from './assistantSessionLogic';

const workArea = { x: 0, y: 25, width: 1440, height: 875 };

describe('think stream', () => {
  it('splits a think block whose tags arrive across tokens', () => {
    const state = newThinkStream();
    for (const token of ['<thi', 'nk>plan', ' it</th', 'ink>  Answer', ' here  ']) appendThinkToken(state, token, false);
    appendThinkToken(state, '', true);
    expect(thinkStreamOutput(state, true)).toEqual({ assistantOutput: 'Answer here', thinkingContent: 'plan it' });
  });

  it('holds back a possible partial tag until more arrives', () => {
    const state = newThinkStream();
    appendThinkToken(state, 'Hello <th', false);
    expect(thinkStreamOutput(state, false).assistantOutput).toBe('Hel');
    appendThinkToken(state, 'ere', true);
    expect(thinkStreamOutput(state, true)).toEqual({ assistantOutput: 'Hello <there', thinkingContent: null });
  });

  it('never splits an emoji when holding back', () => {
    const state = newThinkStream();
    appendThinkToken(state, 'ab😀😀😀😀😀😀', false);
    expect(Array.from(state.buffer)).toHaveLength(6);
    expect(state.content).toBe('ab');
  });

  it('keeps an unterminated think block as thinking', () => {
    const state = newThinkStream();
    appendThinkToken(state, '<think>still going', true);
    expect(thinkStreamOutput(state, true)).toEqual({ assistantOutput: '', thinkingContent: 'still going' });
  });
});

describe('parseAssistantSessionError', () => {
  it('maps server error strings', () => {
    expect(parseAssistantSessionError('{"error":"Invalid token"}', 400)).toBe('Authentication failed. Please log out and log back in.');
    expect(parseAssistantSessionError('{"error":"Token expired"}', 400)).toBe('Your session has expired. Please log out and log back in.');
    expect(parseAssistantSessionError('{"error":"Usage threshold reached"}', 402)).toMatch(/usage threshold/);
    expect(parseAssistantSessionError('{"error":"Model unavailable"}', 500)).toBe('Model unavailable');
  });

  it('falls back to the status code for an unreadable body', () => {
    expect(parseAssistantSessionError('', 401)).toBe('Authentication failed. Please log out and log back in.');
    expect(parseAssistantSessionError('threshold hit', 402)).toMatch(/usage threshold/);
    expect(parseAssistantSessionError('', 402)).toMatch(/payment method/);
    expect(parseAssistantSessionError('', 403)).toBe('Access forbidden. Your subscription may be inactive.');
    expect(parseAssistantSessionError('', 404)).toBe('Service not found. Please try again.');
    expect(parseAssistantSessionError('<html>', 503)).toBe('Server error. Please try again in a moment.');
    expect(parseAssistantSessionError('', 418)).toBe('Request failed with status 418. Please try again.');
  });
});

describe('requestErrorMessage', () => {
  it('names a refused loopback connection', () => {
    expect(requestErrorMessage(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))).toBe('Could not connect to the server.');
    expect(requestErrorMessage(new Error('The request timed out.'))).toBe('The request timed out.');
  });
});

describe('resolvePastePlan', () => {
  const base = { mode: 'always' as const, decision: null, hasOutput: true, sourceProcessIdentifier: 10, frontmostProcessIdentifier: 10, basilProcessIdentifier: 99 };
  it('follows the Swift decision table', () => {
    expect(resolvePastePlan({ ...base, hasOutput: false })).toEqual({ kind: 'skip', outcome: null });
    expect(resolvePastePlan({ ...base, mode: 'never' })).toEqual({ kind: 'skip', outcome: null });
    expect(resolvePastePlan({ ...base, mode: 'auto', decision: 'show' })).toEqual({ kind: 'skip', outcome: 'shown' });
    expect(resolvePastePlan({ ...base, mode: 'auto', decision: 'insert' })).toEqual({ kind: 'pasteNow' });
    expect(resolvePastePlan({ ...base, sourceProcessIdentifier: null })).toEqual({ kind: 'skip', outcome: 'targetUnavailable' });
    expect(resolvePastePlan({ ...base, frontmostProcessIdentifier: 99 })).toEqual({ kind: 'reactivateThenPaste' });
    expect(resolvePastePlan({ ...base, frontmostProcessIdentifier: 42 })).toEqual({ kind: 'skip', outcome: 'switchedApps' });
  });
});

describe('settings parsing', () => {
  it('reads completion settings strictly', () => {
    expect(parseCompletionSettings({ settings: { assistant_output_paste_mode: 'auto', close_assistant_session_on_insert: true } })).toEqual({ pasteMode: 'auto', closeOnInsert: true });
    expect(parseCompletionSettings({ settings: { assistant_output_paste_mode: 'auto' } })).toBeNull();
    expect(parseCompletionSettings({ settings: { assistant_output_paste_mode: 'sometimes', close_assistant_session_on_insert: false } })).toBeNull();
    expect(parseCompletionSettings(null)).toBeNull();
  });

  it('reads the hotkey settings', () => {
    expect(parseUseRegionSelection({ settings: { use_region_selection: true } })).toBe(true);
    expect(parseUseRegionSelection({})).toBe(false);
    expect(parseDefaultInputMode({ settings: { default_input_modality: 'Type' } })).toBe('type');
    expect(parseDefaultInputMode({ settings: { default_input_modality: 'voice' } })).toBe('speak');
    expect(parseDefaultInputMode({ settings: {} })).toBeNull();
    expect(parsePushToTalk({ preferences: { assistant_session: { enable_push_to_talk: true, push_to_talk_threshold_ms: 400 } } })).toEqual({ enabled: true, thresholdMs: 400 });
    expect(parsePushToTalk({ preferences: { assistant_session: { enable_push_to_talk: true } } })).toBeNull();
  });

  it('reads a selection only when one is present', () => {
    expect(parseTextSelection({ hasSelection: true, selectedText: 'abc', applicationName: 'Notes', confidence: 0.9 })).toMatchObject({ selectedText: 'abc', applicationName: 'Notes', containingText: '' });
    expect(parseTextSelection({ hasSelection: false, selectedText: 'abc' }).hasSelection).toBe(false);
    expect(parseTextSelection('garbage').applicationName).toBe('Unknown');
  });
});

describe('sizes and frames', () => {
  it('sizes the widget for the modality', () => {
    expect(modalityWindowSize('type', false)).toEqual({ width: 550, height: 420 });
    expect(modalityWindowSize('type', true)).toEqual({ width: 260, height: 120 });
    expect(modalityWindowSize('speak', false)).toEqual({ width: 260, height: 120 });
  });

  it('estimates a persisted result size within bounds', () => {
    expect(persistedResultSize('')).toEqual({ textHeight: 140, window: { width: 520, height: 290 } });
    expect(persistedResultSize('x'.repeat(10_000)).window).toEqual({ width: 520, height: 850 });
  });

  it('opens 20 points in from the top-right corner', () => {
    expect(topRightFrame({ width: 260, height: 120 }, workArea)).toEqual({ x: 1160, y: 45, width: 260, height: 120 });
  });

  it('resizes with the top-right corner fixed and clamps to the screen', () => {
    const current = { x: 1160, y: 45, width: 260, height: 120 };
    expect(anchoredResizeFrame(current, { width: 260, height: 120 }, workArea)).toBeNull();
    expect(anchoredResizeFrame(current, { width: 520, height: 400 }, workArea)).toEqual({ x: 900, y: 45, width: 520, height: 400 });
    expect(anchoredResizeFrame(current, { width: 520, height: 5000 }, workArea)).toEqual({ x: 900, y: 45, width: 520, height: 835 });
    expect(clampedResizeTarget({ width: 5000, height: 100 }, workArea)).toEqual({ width: 1400, height: 100 });
  });

  it('places the history window beside the widget or centered', () => {
    expect(historyWindowOrigin({ width: 700, height: 500 }, { x: 1160, y: 45, width: 260, height: 120 }, workArea)).toEqual({ x: 448, y: 45 });
    expect(historyWindowOrigin({ width: 700, height: 500 }, null, workArea)).toEqual({ x: 370, y: 213 });
  });
});

describe('snapshot helpers', () => {
  it('ignores the audio level and key order in the signature', () => {
    expect(snapshotSignature({ a: 1, b: { y: 2, x: 1 }, audioLevel: 0.3 })).toBe(snapshotSignature({ b: { x: 1, y: 2 }, a: 1, audioLevel: 0.9 }));
    expect(snapshotSignature({ a: 1 })).not.toBe(snapshotSignature({ a: 2 }));
  });

  it('picks the bubble mode', () => {
    expect(bubbleMode(true, true)).toBe('audioResponsive');
    expect(bubbleMode(false, true)).toBe('processing');
    expect(bubbleMode(false, false)).toBe('ambient');
  });
});

describe('parseRehydrateResponse', () => {
  it('requires the fields Swift decodes strictly', () => {
    expect(parseRehydrateResponse({ session_id: 's', assistant_output_id: 3, output_text: 'out', refinement_count: 0, user_request: 'fix', context_text: null })).toEqual({ sessionId: 's', outputText: 'out', userRequest: 'fix', contextText: null });
    expect(parseRehydrateResponse({ session_id: 's', output_text: 'out', refinement_count: 0 })).toBeNull();
    expect(parseRehydrateResponse(null)).toBeNull();
  });
});
