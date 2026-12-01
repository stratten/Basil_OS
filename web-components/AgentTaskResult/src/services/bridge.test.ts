// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import {
  buildLocalServerPreview,
  buildStaticLocalWebPreview,
  checkFilePreviewAvailability,
  clearFilePreview,
  __resetCaptureStateBridgeForTests,
  openAgentTaskOrigin,
  reportProblem,
  showDiagnosticLogs,
  openFilePreviewWindow,
  reportAgentStatus,
  reportUnfocusedAgentTaskCompleted,
  requestResize,
  registerCaptureHandler,
  registerExpandChromeForTaskCompletionHandler,
  registerFilesPickedHandler,
  answerTaskAutoApproveConfirmation,
  registerTaskAutoApproveConfirmationHandler,
  registerTaskAutoApproveResultHandler,
  requestTaskAutoApprove,
  registerShowScheduledAgentTaskHandler,
  registerValidationManagedHistoryRestoreHandler,
  registerValidationRunFocusHandler,
  registerValidationRunStateRequestHandler,
  previewFile,
  reportValidationRunFocused,
} from './bridge';

const { publishCaptureMeter } = vi.hoisted(() => ({
  publishCaptureMeter: vi.fn(),
}));

vi.mock('../store/captureMeterStore', () => ({
  publishCaptureMeter,
}));

describe('capture state bridge', () => {
  it('publishes every meter tick but forwards only semantic capture changes', () => {
    __resetCaptureStateBridgeForTests();
    const captureHandler = vi.fn();
    registerCaptureHandler(captureHandler);
    const initial = {
      type: 'followUp' as const,
      isCapturing: true,
      wordsDetected: '',
      audioLevel: 0.2,
      silenceProgress: 0,
    };

    window.basilAgentTask?.onCaptureStateChanged(initial);
    window.basilAgentTask?.onCaptureStateChanged({ ...initial, audioLevel: 0.7 });
    window.basilAgentTask?.onCaptureStateChanged({
      ...initial,
      audioLevel: 0.8,
      wordsDetected: 'Schedule a meeting',
    });

    expect(publishCaptureMeter).toHaveBeenNthCalledWith(1, 0.2);
    expect(publishCaptureMeter).toHaveBeenNthCalledWith(2, 0.7);
    expect(publishCaptureMeter).toHaveBeenNthCalledWith(3, 0.8);
    expect(captureHandler).toHaveBeenCalledTimes(2);
    expect(captureHandler).toHaveBeenLastCalledWith({
      ...initial,
      audioLevel: 0.8,
      wordsDetected: 'Schedule a meeting',
    });
  });

  it('forwards each end-of-speech countdown value and the submitted hand-off, but not a repeated one', () => {
    __resetCaptureStateBridgeForTests();
    const captureHandler = vi.fn();
    registerCaptureHandler(captureHandler);
    const recording = {
      type: 'followUp' as const,
      isCapturing: true,
      wordsDetected: 'Schedule a meeting',
      audioLevel: 0.3,
      silenceProgress: 0,
    };

    window.basilAgentTask?.onCaptureStateChanged(recording);
    window.basilAgentTask?.onCaptureStateChanged({ ...recording, silenceProgress: 2.4 });
    window.basilAgentTask?.onCaptureStateChanged({ ...recording, audioLevel: 0.6, silenceProgress: 2.4 });
    window.basilAgentTask?.onCaptureStateChanged({ ...recording, silenceProgress: 1.9 });
    window.basilAgentTask?.onCaptureStateChanged({ ...recording, isCapturing: false, wordsDetected: '', silenceProgress: 0, submitted: true });
    window.basilAgentTask?.onCaptureStateChanged({ ...recording, isCapturing: false, wordsDetected: '', silenceProgress: 0, submitted: true });
    window.basilAgentTask?.onCaptureStateChanged({ ...recording, isCapturing: false, wordsDetected: '', silenceProgress: 0 });

    expect(captureHandler.mock.calls.map(([state]) => [state.silenceProgress, state.isCapturing, Boolean(state.submitted)])).toEqual([
      [0, true, false],
      [2.4, true, false],
      [1.9, true, false],
      [0, false, true],
      [0, false, false],
    ]);
  });
});

describe('file preview availability bridge', () => {
  it('asks the native host once per unique path and resolves the confirmed paths', async () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    const request = checkFilePreviewAvailability([
      '/private/reports/present.md',
      '/private/reports/present.md',
      '/private/reports/missing.md',
    ]);
    const message = postMessage.mock.calls[0]?.[0];

    expect(message).toMatchObject({
      type: 'checkFilePreviewAvailability',
      paths: ['/private/reports/present.md', '/private/reports/missing.md'],
    });

    window.basilAgentTask?.onFilePreviewAvailability({
      requestId: message.requestId,
      availablePaths: ['/private/reports/present.md'],
    });

    await expect(request).resolves.toEqual(new Set(['/private/reports/present.md']));
  });
});

describe('problem report bridge', () => {
  it('posts the report and show-logs actions with the run card source and the failure text', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    reportProblem('The model could not continue.');
    showDiagnosticLogs('The model could not continue.');
    reportProblem();

    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'reportProblem', source: 'agent_task_run_card', detail: 'The model could not continue.' });
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: 'showDiagnosticLogs', source: 'agent_task_run_card', detail: 'The model could not continue.' });
    expect(postMessage).toHaveBeenNthCalledWith(3, { type: 'reportProblem', source: 'agent_task_run_card', detail: undefined });
  });
});

describe('agent task origin bridge', () => {
  it('posts a typed origin navigation payload to the native host', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    openAgentTaskOrigin('todo', 'todo-123');

    expect(postMessage).toHaveBeenCalledWith({
      type: 'openAgentTaskOrigin',
      originType: 'todo',
      originId: 'todo-123',
    });
  });

  it('queues a scheduled-task deep link until the application handler registers', () => {
    const handler = vi.fn();

    window.basilAgentTask?.showScheduledAgentTask('schedule-1');
    registerShowScheduledAgentTaskHandler(handler);

    expect(handler).toHaveBeenCalledWith('schedule-1');
  });
});

describe('agent task completion chrome bridge', () => {
  it('queues native expansion until React registers and delivers later commands immediately', () => {
    const handler = vi.fn();

    window.basilAgentTask?.onExpandChromeForTaskCompletion();
    registerExpandChromeForTaskCompletionHandler(handler);

    expect(handler).toHaveBeenCalledTimes(1);

    window.basilAgentTask?.onExpandChromeForTaskCompletion();

    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('reports a terminal state separately from result presence', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    reportAgentStatus(false, true, false, 'task-awaiting-input', true);

    expect(postMessage).toHaveBeenCalledWith({
      type: 'agentStatusChanged',
      isProcessing: false,
      hasResult: true,
      isTerminal: false,
      agentTaskId: 'task-awaiting-input',
      supportsFollowUp: true,
    });
  });

  it('reports that an unfocused task finished a turn', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    reportUnfocusedAgentTaskCompleted();

    expect(postMessage).toHaveBeenCalledWith({ type: 'unfocusedAgentTaskCompleted' });
  });
});

describe('validation run-focus bridge', () => {
  it('queues a managed-history restore request until the visible review control registers', () => {
    const restoreHandler = vi.fn();

    window.basilAgentTask?.onRestoreValidationManagedHistory('restore-before-registration');
    const unregisterRestore = registerValidationManagedHistoryRestoreHandler(restoreHandler);

    expect(restoreHandler).toHaveBeenCalledWith('restore-before-registration');
    unregisterRestore();
  });

  it('queues state and focus commands received before React registers', () => {
    const stateHandler = vi.fn();
    const focusHandler = vi.fn();

    window.basilAgentTask?.onRequestValidationRunState('state-before-registration');
    window.basilAgentTask?.onFocusValidationRun({
      requestId: 'focus-before-registration',
      runId: 'validation-run-history-root',
    });
    const unregisterState = registerValidationRunStateRequestHandler(stateHandler);
    const unregisterFocus = registerValidationRunFocusHandler(focusHandler);

    expect(stateHandler).toHaveBeenCalledWith('state-before-registration');
    expect(focusHandler).toHaveBeenCalledWith({
      requestId: 'focus-before-registration',
      runId: 'validation-run-history-root',
    });
    unregisterState();
    unregisterFocus();
  });

  it('dispatches registered state and focus commands immediately', () => {
    const stateHandler = vi.fn();
    const focusHandler = vi.fn();
    const unregisterState = registerValidationRunStateRequestHandler(stateHandler);
    const unregisterFocus = registerValidationRunFocusHandler(focusHandler);

    window.basilAgentTask?.onRequestValidationRunState('state-immediate');
    window.basilAgentTask?.onFocusValidationRun({
      requestId: 'focus-immediate',
      runId: 'validation-run-history-follow-up-2',
    });

    expect(stateHandler).toHaveBeenCalledWith('state-immediate');
    expect(focusHandler).toHaveBeenCalledWith({
      requestId: 'focus-immediate',
      runId: 'validation-run-history-follow-up-2',
    });
    unregisterState();
    unregisterFocus();
  });

  it('posts the exact validation acknowledgment payload to the native host', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    reportValidationRunFocused({
      requestId: 'request-1',
      rootTaskId: 'validation-run-history-root',
      runId: 'validation-run-history-follow-up-2',
      requestText: 'Produce the final implementation brief with the reviewed evidence.',
      resultText: 'Run 3 is ready for history review.',
      documentPaths: ['/fixtures/documents/preview.py'],
      artifactIds: ['validation-preview'],
      previewArtifactId: null,
      isOverviewOpen: true,
    });

    expect(postMessage).toHaveBeenCalledWith({
      type: 'validationRunFocused',
      requestId: 'request-1',
      rootTaskId: 'validation-run-history-root',
      runId: 'validation-run-history-follow-up-2',
      requestText: 'Produce the final implementation brief with the reviewed evidence.',
      resultText: 'Run 3 is ready for history review.',
      documentPaths: ['/fixtures/documents/preview.py'],
      artifactIds: ['validation-preview'],
      previewArtifactId: null,
      isOverviewOpen: true,
    });
  });
});

describe('result widget resize bridge', () => {
  it('sends the dynamic minimum width only for layout-aware resizes', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    requestResize(636, 400, 'layout', 636);

    expect(postMessage).toHaveBeenCalledWith({
      type: 'requestResize',
      width: 636,
      height: 400,
      resizeIntent: 'layout',
      minimumWidth: 636,
    });
  });
});

describe('agent task artifact preview transport re-exports', () => {
  it('previewFile posts a previewFile message and resolves from the matching onFilePreviewReady callback', async () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    const request = previewFile('/private/reports/report.md');
    const sent = postMessage.mock.calls.find((call) => call[0]?.type === 'previewFile')?.[0];
    expect(sent).toMatchObject({ type: 'previewFile', path: '/private/reports/report.md' });

    window.basilAgentTask?.onFilePreviewReady({
      requestId: sent.requestId,
      path: '/private/reports/report.md',
      name: 'report.md',
      kind: 'markdown',
      content: '# Report',
    });

    await expect(request).resolves.toMatchObject({ kind: 'markdown', content: '# Report' });
  });

  it('clearFilePreview posts a clearFilePreview message with the given request ID', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    clearFilePreview('preview-1');

    expect(postMessage).toHaveBeenCalledWith({ type: 'clearFilePreview', requestId: 'preview-1' });
  });
});

describe('local web preview bridge payloads', () => {
  it('builds an explicit static-mode payload from a percent-encoded file URL, carrying rootTaskId and the raw canonical path', () => {
    expect(buildStaticLocalWebPreview('/private/reports/design #1?.html', 'task-1', 'artifact-1', 'root-1')).toEqual({
      mode: 'static',
      targetUrl: 'file:///private/reports/design%20%231%3F.html',
      artifactId: 'artifact-1',
      agentTaskId: 'task-1',
      rootTaskId: 'root-1',
      canonicalPath: '/private/reports/design #1?.html',
      displayName: 'design #1?.html',
    });
  });

  it('builds an explicit devServer-mode payload for the same HTML path, proving mode is never inferred from extension', () => {
    expect(buildLocalServerPreview('/private/reports/design #1?.html', 'task-1', 'artifact-1', 'root-1')).toEqual({
      mode: 'devServer',
      targetUrl: 'file:///private/reports/design%20%231%3F.html',
      artifactId: 'artifact-1',
      agentTaskId: 'task-1',
      rootTaskId: 'root-1',
      canonicalPath: '/private/reports/design #1?.html',
      displayName: 'design #1?.html',
    });
  });
});

describe('file preview window bridge context', () => {
  it('passes agentTaskId and rootTaskId through to the native host when provided', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    openFilePreviewWindow('/private/reports/report.md', { agentTaskId: 'task-1', rootTaskId: 'root-1' });

    expect(postMessage).toHaveBeenCalledWith({
      type: 'openFilePreviewWindow',
      path: '/private/reports/report.md',
      agentTaskId: 'task-1',
      rootTaskId: 'root-1',
    });
  });

  it('omits context fields as undefined when the caller supplies none, preserving today\'s call sites', () => {
    const postMessage = vi.fn();
    window.webkit = {
      messageHandlers: {
        agentTaskBridge: { postMessage },
      },
    };

    openFilePreviewWindow('/private/reports/report.md');

    expect(postMessage).toHaveBeenCalledWith({
      type: 'openFilePreviewWindow',
      path: '/private/reports/report.md',
      agentTaskId: undefined,
      rootTaskId: undefined,
    });
  });
});

describe('files picked handler registration', () => {
  it('lets an outgoing surface unregister without clobbering the incoming surface', () => {
    const outgoing = vi.fn();
    const incoming = vi.fn();
    const unregisterOutgoing = registerFilesPickedHandler(outgoing);
    const unregisterIncoming = registerFilesPickedHandler(incoming);

    unregisterOutgoing();
    window.basilAgentTask?.onFilesPicked(['/tmp/report.png']);

    expect(outgoing).not.toHaveBeenCalled();
    expect(incoming).toHaveBeenCalledWith(['/tmp/report.png']);
    unregisterIncoming();
  });

  it('clears the slot when the owner unregisters, leaving later picks as a safe no-op', () => {
    const handler = vi.fn();
    const unregister = registerFilesPickedHandler(handler);

    unregister();

    expect(() => window.basilAgentTask?.onFilesPicked(['/tmp/late.txt'])).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it('treats a repeated unregister as harmless', () => {
    const first = vi.fn();
    const second = vi.fn();
    const unregisterFirst = registerFilesPickedHandler(first);
    unregisterFirst();
    registerFilesPickedHandler(second);

    unregisterFirst();
    window.basilAgentTask?.onFilesPicked(['/tmp/a.txt']);

    expect(second).toHaveBeenCalledWith(['/tmp/a.txt']);
  });
});

describe('task auto-approve bridge', () => {
  it('posts a request for native to confirm and apply', () => {
    const postMessage = vi.fn();
    window.webkit = { messageHandlers: { agentTaskBridge: { postMessage } } };

    requestTaskAutoApprove({ requestId: 'req-1', rootTaskId: 'root-1', enabled: true });

    expect(postMessage).toHaveBeenCalledWith({
      type: 'setTaskAutoApprove',
      requestId: 'req-1',
      rootTaskId: 'root-1',
      enabled: true,
    });
  });

  it("delivers native's answer to every listener until each one unsubscribes", () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = registerTaskAutoApproveResultHandler(first);
    const stopSecond = registerTaskAutoApproveResultHandler(second);
    const answer = { requestId: 'req-1', rootTaskId: 'root-1', status: 'applied' as const, enabled: true };

    window.basilAgentTask?.onTaskAutoApproveResult(answer);
    expect(first).toHaveBeenCalledWith(answer);
    expect(second).toHaveBeenCalledWith(answer);

    stopFirst();
    window.basilAgentTask?.onTaskAutoApproveResult(answer);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    stopSecond();
  });

  it("sends the user's answer to native's question with the request it belongs to", () => {
    const postMessage = vi.fn();
    window.webkit = { messageHandlers: { agentTaskBridge: { postMessage } } };

    answerTaskAutoApproveConfirmation({ requestId: 'req-1', allow: true });
    answerTaskAutoApproveConfirmation({ requestId: 'req-2', allow: false });

    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'confirmTaskAutoApprove', requestId: 'req-1', allow: true });
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: 'confirmTaskAutoApprove', requestId: 'req-2', allow: false });
  });

  it("delivers native's question to every listener until each one unsubscribes", () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = registerTaskAutoApproveConfirmationHandler(first);
    const stopSecond = registerTaskAutoApproveConfirmationHandler(second);
    const question = { requestId: 'req-1', title: 'Approve every command for this task?', message: 'Basil will run every command.' };

    window.basilAgentTask?.onTaskAutoApproveConfirmationRequested(question);
    expect(first).toHaveBeenCalledWith(question);
    expect(second).toHaveBeenCalledWith(question);

    stopFirst();
    window.basilAgentTask?.onTaskAutoApproveConfirmationRequested(question);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    stopSecond();
  });
});
