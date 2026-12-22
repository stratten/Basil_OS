import { describe, expect, it, vi } from 'vitest';
import { dispatchDroppedFiles, type FileDropDispatcherDeps } from './fileDropDispatcher';

function makeDeps(kind: string, overrides: Partial<FileDropDispatcherDeps> = {}): FileDropDispatcherDeps {
  return {
    windowKind: () => kind,
    takeBoardDropCallback: vi.fn(() => undefined),
    addCaptureReferencePaths: vi.fn(() => true),
    addFollowUpCapturePaths: vi.fn(() => false),
    callWindowGlobal: vi.fn(),
    ...overrides,
  };
}

describe('dispatchDroppedFiles', () => {
  it('ignores a drop with no usable paths', () => {
    const deps = makeDeps('agentTaskResult');
    expect(dispatchDroppedFiles('w', ['', 3], deps)).toBe(false);
    expect(dispatchDroppedFiles('w', 'nope', deps)).toBe(false);
    expect(deps.callWindowGlobal).not.toHaveBeenCalled();
  });

  it('attaches a Board drop to the armed text box and ignores it when none is armed', () => {
    const unarmed = makeDeps('basilBoard');
    expect(dispatchDroppedFiles('basilBoard', ['/a'], unarmed)).toBe(false);
    expect(unarmed.callWindowGlobal).not.toHaveBeenCalled();
    const armed = makeDeps('boardTodos', { takeBoardDropCallback: () => 'onTodoWorkspaceFilesPicked' });
    expect(dispatchDroppedFiles('boardTodos', ['/a', '/b'], armed)).toBe(true);
    expect(armed.callWindowGlobal).toHaveBeenCalledWith('boardTodos', 'window.basilBoardBridge.onTodoWorkspaceFilesPicked', [{ paths: ['/a', '/b'] }]);
  });

  it('gives a running follow-up recording first refusal on a result window', () => {
    const recording = makeDeps('detachedAgentTaskResult', { addFollowUpCapturePaths: vi.fn(() => true) });
    dispatchDroppedFiles('r', ['/a'], recording);
    expect(recording.callWindowGlobal).not.toHaveBeenCalled();
    const idle = makeDeps('agentTaskResult');
    dispatchDroppedFiles('r', ['/a'], idle);
    expect(idle.callWindowGlobal).toHaveBeenCalledWith('r', 'window.basilAgentTask.onFilesPicked', [['/a']]);
  });

  it('routes capture and meeting assistant drops, and refuses windows that take no files', () => {
    const capture = makeDeps('agentTaskCapture');
    dispatchDroppedFiles('agentTaskCapture', ['/a'], capture);
    expect(capture.addCaptureReferencePaths).toHaveBeenCalledWith('agentTaskCapture', ['/a']);
    const companion = makeDeps('meetingCompanion');
    dispatchDroppedFiles('meetingCompanion', ['/a'], companion);
    expect(companion.callWindowGlobal).toHaveBeenCalledWith('meetingCompanion', 'window.basilMeetingAssistant.onFilesDropped', [{ paths: ['/a'], source: 'drop' }]);
    expect(dispatchDroppedFiles('settings', ['/a'], makeDeps('settings'))).toBe(false);
  });
});
