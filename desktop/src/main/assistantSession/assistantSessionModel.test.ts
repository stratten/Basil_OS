import { describe, expect, it, vi } from 'vitest';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { MicrophoneCapture } from '../nativeHelper/microphoneCapture';
import { AssistantSessionModel, type AssistantSessionModelDeps } from './assistantSessionModel';

type LineHandler = (line: string) => boolean | void;
type StreamReply = { lines: string[]; status?: number; errorLine?: string | null };

function makeModel(replies: Record<string, StreamReply>, settings: unknown) {
  const forms: Array<{ path: string; body: unknown }> = [];
  const api = {
    postStreamLines: vi.fn(async (routePath: string, body: unknown, onLine: LineHandler) => {
      forms.push({ path: routePath, body });
      const key = Object.keys(replies).find((suffix) => routePath.endsWith(suffix));
      const reply = key ? replies[key]! : { lines: [], status: 404 };
      for (const line of reply.lines) if (onLine(line) === false) break;
      return { status: reply.status ?? 200, errorLine: reply.errorLine ?? null, aborted: false };
    }),
    getJson: vi.fn(async () => settings),
  } as unknown as BackendApiClient;
  const microphone = {
    onLevel: () => () => {},
    onInterrupted: () => () => {},
    start: vi.fn(async () => {}),
    stop: vi.fn(() => null),
  } as unknown as MicrophoneCapture;
  const deps: AssistantSessionModelDeps = {
    api,
    microphone,
    detectSelection: async () => ({ hasSelection: true, selectedText: 'teh text', containingText: 'teh text here', applicationName: 'Notes', confidence: 0.9 }),
    frontmostProcessId: async () => 10,
    activateAndAwaitFrontmost: async () => true,
    pasteOutput: vi.fn(async () => {}),
    isProcessRunning: () => true,
    basilProcessId: 99,
    loadModelCatalog: async () => ({ models: [], settings: null, recommendedModelId: null }) as never,
    recordingChanged: vi.fn(),
    historyChanged: vi.fn(),
  };
  const model = new AssistantSessionModel(deps);
  model.pasteSourceProcessId = 10;
  model.pasteSourceApplicationName = 'Notes';
  model.inputMode = 'type';
  return { model, deps, forms };
}

const startReply: StreamReply = { lines: ['{"session_id":"s1"}', '', '{"ocr_text":"screen text"}'] };
const answerLines = [
  '{"assistant_output_token":"<think>check</think>"}',
  '{"assistant_output_token":"The text"}',
  '{"complete":true,"paste_decision":"insert"}',
];

async function runTyped(model: AssistantSessionModel, instruction: string): Promise<void> {
  const flow = model.startAssistantSessionFlow('/tmp/capture.png', null);
  await vi.waitFor(() => expect(model.sessionId).toBe('s1'));
  model.typedInstruction = instruction;
  model.setInputCommitted(true);
  await flow;
}

describe('AssistantSessionModel typed flow', () => {
  it('starts, uploads the typed instruction with the selection, pastes, and closes on insert', async () => {
    const { model, deps, forms } = makeModel(
      { '/start': startReply, '/process-input': { lines: answerLines } },
      { settings: { assistant_output_paste_mode: 'always', close_assistant_session_on_insert: true } },
    );
    const closed = vi.fn();
    model.onCloseRequest = closed;
    await runTyped(model, '  Fix the spelling  ');

    expect(model.ocrText).toBe('screen text');
    expect(model.assistantOutput).toBe('The text');
    expect(model.thinkingContent).toBe('check');
    expect(model.assistantSessionStatus).toBe('completed');
    const upload = forms.find((entry) => entry.path === '/assistant-sessions/s1/process-input')!.body as FormData;
    expect(upload.get('instruction_text')).toBe('Fix the spelling');
    expect(JSON.parse(String(upload.get('text_selection')))).toMatchObject({ selected_text: 'teh text', application_name: 'Notes' });
    expect(upload.get('audio_file')).toBeNull();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(deps.pasteOutput).toHaveBeenCalledWith('The text');
    expect(deps.historyChanged).toHaveBeenCalled();
    expect(model.shouldPersistUI).toBe(false);
  });

  it('keeps the widget open when the settings cannot be read', async () => {
    const { model, deps } = makeModel({ '/start': startReply, '/process-input': { lines: answerLines } }, { settings: {} });
    const closed = vi.fn();
    model.onCloseRequest = closed;
    await runTyped(model, 'Fix');
    await vi.waitFor(() => expect(model.shouldPersistUI).toBe(true));
    expect(deps.pasteOutput).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it('shows the server error for a failed process-input status', async () => {
    const { model } = makeModel(
      { '/start': startReply, '/process-input': { lines: [], status: 402, errorLine: '{"error":"Usage threshold reached"}' } },
      null,
    );
    await runTyped(model, 'Fix');
    expect(model.assistantSessionStatus).toBe('failed');
    expect(model.errorMessage).toMatch(/usage threshold/);
  });

  it('reports an unreadable start stream, then still waits for the input commit as Swift does', async () => {
    const { model, forms } = makeModel({ '/start': { lines: ['not json'] } }, null);
    const flow = model.startAssistantSessionFlow('/tmp/capture.png', null);
    await vi.waitFor(() => expect(model.ocrStatus).toBe('failed'));
    expect(model.errorMessage).toBe('The data couldn’t be read because it isn’t in the correct format.');
    model.setInputCommitted(true);
    await flow;
    expect(model.errorMessage).toBe('No session ID available for this upload.');
    expect(forms).toHaveLength(1);
  });
});
