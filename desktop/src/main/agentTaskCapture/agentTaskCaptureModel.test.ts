import { describe, expect, it, vi } from 'vitest';
import { AgentTaskCaptureModel, capturePanelSize, plainBackendFailureMessage, referenceSectionHeight, unprocessedAudioReason, type AgentTaskCaptureModelDeps } from './agentTaskCaptureModel';
import { backendAcceptedWakeWord, pushToTalkSettings } from './agentTaskCaptureCoordinator';
import { AcknowledgmentGate } from './agentTaskCaptureWindow';
import { resultWindowFrame } from './resultWindowPlacement';

function makeDeps(over: Partial<AgentTaskCaptureModelDeps> = {}) {
  const audio = Buffer.from([1, 2, 3, 4]);
  const deps: AgentTaskCaptureModelDeps = {
    api: {
      getJson: vi.fn(async () => ({ ready: true })) as AgentTaskCaptureModelDeps['api']['getJson'],
      postJson: vi.fn(async () => ({})) as AgentTaskCaptureModelDeps['api']['postJson'],
      postMultipart: vi.fn(async () => ({ status: 200, data: { success: true, processed: true } })),
    },
    microphone: { start: vi.fn(async () => {}), stop: vi.fn(() => audio), onLevel: vi.fn(() => () => {}) },
    blockingOwners: () => [],
    pathExists: () => true,
    recordingStateChanged: vi.fn(),
    provisionalFailed: vi.fn(),
    ...over,
  };
  return deps;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('capture layout', () => {
  it('sizes the panel per mode and visible reference rows', () => {
    expect(referenceSectionHeight(0)).toBe(0);
    expect(referenceSectionHeight(1)).toBe(46);
    expect(referenceSectionHeight(5)).toBe(86);
    expect(capturePanelSize(false, 0)).toEqual({ width: 160, height: 206 });
    expect(capturePanelSize(true, 2)).toEqual({ width: 280, height: 235 + 66 });
  });
});

describe('backend failure helpers', () => {
  it('keeps only messages the backend wrote for people', () => {
    expect(plainBackendFailureMessage({ detail: '  Model unavailable ' })).toBe('Model unavailable');
    expect(plainBackendFailureMessage({ detail: 'Error processing agent-task audio: Traceback' })).toBeNull();
    expect(plainBackendFailureMessage('x')).toBeNull();
    expect(unprocessedAudioReason('No speech detected')).toBe('no_speech');
    expect(unprocessedAudioReason('Capture was canceled')).toBe('canceled');
    expect(unprocessedAudioReason('other')).toBe('backend_failure');
  });
});

describe('AgentTaskCaptureModel', () => {
  it('refuses to record while another owner holds the microphone', () => {
    const deps = makeDeps({ blockingOwners: () => ['transcription'] });
    const model = new AgentTaskCaptureModel(deps);
    model.startCapture();
    expect(model.isCapturing).toBe(false);
    expect(model.statusMessage).toBe('Microphone in use by transcription. Switch to text entry or finish that recording.');
    expect(deps.microphone.start).not.toHaveBeenCalled();
  });

  it('submits a text request with the task thread, references, and model', async () => {
    const deps = makeDeps();
    const model = new AgentTaskCaptureModel(deps, { rootTaskId: 'root', previousTaskId: 'prev', preGeneratedAgentTaskId: 'task', initialModality: 'text' });
    const completed = vi.fn();
    model.onCaptureComplete = completed;
    model.startCapture();
    expect(model.state.inputModality).toBe('text');
    model.addReferencePaths(['/a', '/a', '']);
    model.setTextPrompt('  summarize this  ');
    await model.submitTextPrompt('gpt');
    expect(deps.api.postJson).toHaveBeenCalledWith('/api/v1/agent-tasks/process', { agent_task: 'summarize this', agent_task_id: 'task', root_task_id: 'root', previous_task_id: 'prev', reference_paths: ['/a'], model_id: 'gpt' }, 60_000);
    expect(model.hasCompleted).toBe(true);
    expect(completed).toHaveBeenCalledOnce();
  });

  it('ignores an empty text request', async () => {
    const deps = makeDeps();
    const model = new AgentTaskCaptureModel(deps, { initialModality: 'text' });
    model.startCapture();
    model.setTextPrompt('   ');
    await model.submitTextPrompt(null);
    expect(deps.api.postJson).not.toHaveBeenCalled();
  });

  it('cancels once and tells the backend', () => {
    const deps = makeDeps();
    const model = new AgentTaskCaptureModel(deps);
    const canceled = vi.fn();
    model.onCaptureCanceled = canceled;
    model.startCapture();
    model.cancelCapture();
    model.cancelCapture();
    expect(canceled).toHaveBeenCalledOnce();
    expect(deps.api.postJson).toHaveBeenCalledWith('/api/v1/voice-listener/stop-agent-task-capture', { reason: 'client_cancel' }, 10_000);
    expect(deps.api.postMultipart).not.toHaveBeenCalled();
  });

  it('uploads the recording when the backend completes the capture', async () => {
    const deps = makeDeps();
    const model = new AgentTaskCaptureModel(deps, { preGeneratedAgentTaskId: 'task' });
    model.startCapture();
    model.handleBackendEvent('agent_task_word_detected', { data: { words: ['a', 'b', 'c', 'd', 'e', 'f'] } });
    expect(model.wordsDetected).toEqual(['b', 'c', 'd', 'e', 'f']);
    expect(model.statusMessage).toBe('Listening... d e f');
    model.handleBackendEvent('agent_task_silence_progress', { data: { remaining_time: 1.4, counting: true } });
    expect(model.followUpSnapshot.silenceSecondsRemaining).toBe(1.4);
    model.handleBackendEvent('agent_task_capture_complete', { data: { reason: 'silence' } });
    await flush();
    const [route, form] = vi.mocked(deps.api.postMultipart).mock.calls[0];
    expect(route).toBe('/api/v1/agent-tasks/process-audio');
    expect(form.get('agent_task_id')).toBe('task');
    expect((form.get('audio_file') as File).name).toBe('agentTask.wav');
  });

  it('posts the HTTP failure twice, as Swift does', async () => {
    const deps = makeDeps();
    vi.mocked(deps.api.postMultipart).mockResolvedValue({ status: 503, data: {} });
    const model = new AgentTaskCaptureModel(deps, { preGeneratedAgentTaskId: 'task' });
    model.startCapture();
    model.completeCapture();
    await flush();
    expect(vi.mocked(deps.provisionalFailed).mock.calls.map(([f]) => [f.reason, f.message])).toEqual([
      ['http_error', 'Task processing API error: HTTP 503'],
      ['network_error', 'Failed to deliver audio to backend: Task processing API error: HTTP 503'],
    ]);
  });
});

describe('coordinator helpers', () => {
  it('reads wake-word acceptance and push-to-talk settings', () => {
    expect(backendAcceptedWakeWord(null)).toBe(true);
    expect(backendAcceptedWakeWord({ accepted: false })).toBe(false);
    expect(pushToTalkSettings({ preferences: { agent_task: { enable_push_to_talk: true, push_to_talk_threshold_ms: 400 } } })).toEqual({ enabled: true, thresholdMs: 400 });
    expect(pushToTalkSettings({ preferences: {} })).toBeNull();
  });

  it('acknowledges once, before the deadline', () => {
    const gate = new AcknowledgmentGate();
    expect(gate.consume(0)).toBe(false);
    gate.begin(0);
    expect(gate.consume(5_000)).toBe(true);
    expect(gate.consume(5_000)).toBe(false);
    gate.begin(0);
    expect(gate.consume(5_001)).toBe(false);
  });
});

describe('resultWindowFrame', () => {
  const screens = { workAreaAt: () => ({ x: 0, y: 25, width: 1440, height: 875 }), cursor: () => ({ x: 10, y: 10 }) };
  const size = { width: 444, height: 400 };
  it('places each kind like the Swift controller', () => {
    expect(resultWindowFrame(size, { kind: 'anchoredLeftOfFrame', frame: { x: 1000, y: 100, width: 160, height: 206 } }, screens)).toEqual({ x: 544, y: 100, width: 444, height: 400 });
    expect(resultWindowFrame(size, { kind: 'topRightCurrentScreen' }, screens)).toEqual({ x: 976, y: 45, width: 444, height: 400 });
    expect(resultWindowFrame(size, { kind: 'topRightLeavingCaptureSpace' }, screens)).toEqual({ x: 804, y: 45, width: 444, height: 400 });
  });
});
