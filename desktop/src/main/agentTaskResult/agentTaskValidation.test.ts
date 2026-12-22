import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { WindowManager } from '../windows/windowManager';
import {
  dismissSharedResultWindow,
  parseValidationRunFocusState,
  recordValidationRunFocus,
  requestValidationManagedHistoryRestore,
  sendValidationRunRequest,
} from './agentTaskValidation';

const focused = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'validationRunFocused',
  requestId: 'REQ-1',
  rootTaskId: 'validation-run-history-root',
  runId: 'validation-run-history-follow-up-2',
  requestText: 'Summarize the report',
  resultText: 'Done.',
  documentPaths: ['/tmp/a.md'],
  artifactIds: ['artifact-1'],
  previewArtifactId: null,
  isOverviewOpen: false,
  ...overrides,
});

describe('parseValidationRunFocusState', () => {
  it('accepts a complete payload with a null or valid preview artifact', () => {
    expect(parseValidationRunFocusState(focused())?.previewArtifactId).toBeNull();
    expect(parseValidationRunFocusState(focused({ previewArtifactId: 'artifact-1' }))?.previewArtifactId).toBe('artifact-1');
  });

  it('rejects missing, empty, oversized, or mistyped fields', () => {
    const { previewArtifactId: _omitted, ...withoutPreview } = focused();
    expect(parseValidationRunFocusState(withoutPreview)).toBeNull();
    expect(parseValidationRunFocusState(focused({ previewArtifactId: '' }))).toBeNull();
    expect(parseValidationRunFocusState(focused({ requestId: '' }))).toBeNull();
    expect(parseValidationRunFocusState(focused({ runId: 'x'.repeat(161) }))).toBeNull();
    expect(parseValidationRunFocusState(focused({ resultText: 'x'.repeat(65_537) }))).toBeNull();
    expect(parseValidationRunFocusState(focused({ documentPaths: ['/a', 3] }))).toBeNull();
    expect(parseValidationRunFocusState(focused({ artifactIds: Array.from({ length: 129 }, () => 'a') }))).toBeNull();
    expect(parseValidationRunFocusState(focused({ isOverviewOpen: 'no' }))).toBeNull();
  });
});

describe('recordValidationRunFocus', () => {
  it('writes the fixture window evidence with sorted keys and no null preview', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'basil-run-focus-'));
    expect(recordValidationRunFocus(root, 'validation-run-history-root', focused(), new Date('2026-12-17T10:00:00.500Z'))).toBe(true);
    const text = readFileSync(path.join(root, 'run-history-focus-state.json'), 'utf-8');
    expect(Object.keys(JSON.parse(text))).toEqual(['artifactIds', 'documentPaths', 'isOverviewOpen', 'observedAt', 'requestId', 'requestText', 'resultText', 'rootTaskId', 'runId', 'schemaVersion']);
    expect(JSON.parse(text)).toMatchObject({ observedAt: '2026-12-17T10:00:00Z', runId: 'validation-run-history-follow-up-2', schemaVersion: 1 });
  });

  it('ignores other sessions, windows, and roots', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'basil-run-focus-'));
    expect(recordValidationRunFocus(null, 'validation-run-history-root', focused())).toBe(false);
    expect(recordValidationRunFocus(root, undefined, focused())).toBe(false);
    expect(recordValidationRunFocus(root, 'another-root', focused({ rootTaskId: 'another-root' }))).toBe(false);
    expect(recordValidationRunFocus(root, 'validation-run-history-root', focused({ rootTaskId: 'another-root' }))).toBe(false);
    expect(existsSync(path.join(root, 'run-history-focus-state.json'))).toBe(false);
  });
});

describe('validation requests to result pages', () => {
  const windowManager = (hasStandalone: boolean) =>
    ({ callWhenReady: vi.fn(), applyVerb: vi.fn(), getRecord: vi.fn(() => (hasStandalone ? { windowId: 'agentTaskResult' } : undefined)) }) as unknown as WindowManager & {
      callWhenReady: ReturnType<typeof vi.fn>;
      applyVerb: ReturnType<typeof vi.fn>;
    };

  it('asks the detached fixture window for its state or to focus a run', () => {
    const wm = windowManager(false);
    sendValidationRunRequest(wm, undefined);
    expect(wm.callWhenReady).not.toHaveBeenCalled();
    sendValidationRunRequest(wm, 'detachedAgentTaskResult:1');
    sendValidationRunRequest(wm, 'detachedAgentTaskResult:1', 'validation-run-history-root');
    const [state, focus] = wm.callWhenReady.mock.calls;
    expect(state[1]).toBe('window.basilAgentTask.onRequestValidationRunState');
    expect(state[2][0]).toMatch(/^[0-9A-F-]{36}$/);
    expect(focus[1]).toBe('window.basilAgentTask.onFocusValidationRun');
    expect(focus[2][0]).toMatchObject({ runId: 'validation-run-history-root' });
  });

  it('restores managed history and dismisses only an existing standalone window', () => {
    const absent = windowManager(false);
    requestValidationManagedHistoryRestore(absent);
    dismissSharedResultWindow(absent);
    expect(absent.callWhenReady).not.toHaveBeenCalled();
    expect(absent.applyVerb).not.toHaveBeenCalled();
    const present = windowManager(true);
    requestValidationManagedHistoryRestore(present);
    dismissSharedResultWindow(present);
    expect(present.callWhenReady.mock.calls[0]?.slice(0, 2)).toEqual(['agentTaskResult', 'window.basilAgentTask.onRestoreValidationManagedHistory']);
    expect(present.applyVerb).toHaveBeenCalledWith('agentTaskResult', 'close');
  });
});
