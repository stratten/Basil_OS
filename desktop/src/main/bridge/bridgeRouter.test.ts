import { describe, expect, it, vi } from 'vitest';
import { BridgeRouter, BridgeRouterDependencies } from './bridgeRouter';

function makeDeps(): BridgeRouterDependencies {
  return {
    applyWindowVerb: vi.fn(),
    minimizeWindow: vi.fn(),
    setWindowPinned: vi.fn(),
    toggleCollapse: vi.fn(),
    openWindow: vi.fn(),
    forwardToNativeHelper: vi.fn().mockResolvedValue({ ok: true }),
    logRendererMessage: vi.fn(),
    openExternalUrl: vi.fn().mockResolvedValue(undefined),
    openFilePath: vi.fn().mockResolvedValue(undefined),
    revealInFolder: vi.fn(),
    copyTextToClipboard: vi.fn(),
    openFileDialog: vi.fn().mockResolvedValue(['/tmp/a.txt']),
    openTransientPopover: vi.fn(),
    commitTransientPopover: vi.fn(),
    checkForUpdates: vi.fn(),
    callWindowGlobal: vi.fn(),
    onRendererReady: vi.fn(),
    onPreviewFile: vi.fn(),
    onClearFilePreview: vi.fn(),
    onCheckFilePreviewAvailability: vi.fn(),
    onOpenFilePreviewWindow: vi.fn(),
    onOpenLocalWebPreview: vi.fn(),
  };
}

describe('BridgeRouter cancelCapture', () => {
  it('sends the Paprika cancel button, the hotkey recorder, and the app pickers to their own hosts', () => {
    const deps = { ...makeDeps(), onBridgeIntent: vi.fn() };
    const router = new BridgeRouter(deps);
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['agentTaskCapture', 'agentTaskCaptureBridge', { type: 'cancelCapture' }],
      ['settings', 'basilHotkeySettingsBridge', { type: 'startCapture', id: 'agent_task' }],
      ['settings', 'basilHotkeySettingsBridge', { type: 'cancelCapture', id: 'agent_task' }],
      ['settings', 'basilMeetingDetectionSettingsBridge', { type: 'requestAvailableApps' }],
      ['settings', 'basilActivityCaptureSettingsBridge', { type: 'requestSearchApps', requestId: 'r', query: 'zoom' }],
      ['settings', 'basilWritingExamplesSettingsBridge', { type: 'copySampleToClipboard', content: 'x' }],
    ];
    for (const [windowId, handlerName, payload] of cases) {
      router.handleMessage({ windowId, handlerName, payload });
      expect(deps.onBridgeIntent).toHaveBeenLastCalledWith(windowId, handlerName, payload);
    }
    expect(deps.forwardToNativeHelper).not.toHaveBeenCalled();
    expect(deps.copyTextToClipboard).not.toHaveBeenCalled();
  });
});

describe('BridgeRouter Dill', () => {
  it('gives Dill its own resize, minimize, and links but keeps the shared handshake', () => {
    const deps = { ...makeDeps(), resizeToRequest: vi.fn(), onBridgeIntent: vi.fn(), onRendererReady: vi.fn() };
    const router = new BridgeRouter(deps);
    for (const payload of [{ type: 'requestResize', width: 520, height: 300 }, { type: 'minimizeWidget' }, { type: 'openExternalUrl', url: 'https://example.com' }]) {
      router.handleMessage({ windowId: 'assistantSession', handlerName: 'assistantSessionBridge', payload });
      expect(deps.onBridgeIntent).toHaveBeenLastCalledWith('assistantSession', 'assistantSessionBridge', payload);
    }
    expect(deps.resizeToRequest).not.toHaveBeenCalled();
    router.handleMessage({ windowId: 'assistantSession', handlerName: 'assistantSessionBridge', payload: { type: 'reactReady', protocolVersion: 1 } });
    expect(deps.onRendererReady).toHaveBeenCalledWith('assistantSession', 'assistantSessionBridge', { type: 'reactReady', protocolVersion: 1 });
    expect(deps.onBridgeIntent).toHaveBeenCalledTimes(3);
  });
});

describe('BridgeRouter local web preview', () => {
  it('hands the whole open request over with its sender, and every preview page message to the preview host', () => {
    const deps = { ...makeDeps(), onBridgeIntent: vi.fn() };
    const router = new BridgeRouter(deps);
    const open = { type: 'openLocalWebPreview', mode: 'static', targetUrl: 'file:///tmp/a.html', artifactId: 'a', agentTaskId: 't' };
    router.handleMessage({ windowId: 'agentTaskResult:2', handlerName: 'agentTaskBridge', payload: open });
    expect(deps.onOpenLocalWebPreview).toHaveBeenCalledWith('agentTaskResult:2', open);
    for (const payload of [{ type: 'rendererReady' }, { type: 'closeWidget' }, { type: 'setWindowPinned', pinned: true }]) {
      router.handleMessage({ windowId: 'localWebPreview:1', handlerName: 'localWebPreviewBridge', payload });
      expect(deps.onBridgeIntent).toHaveBeenLastCalledWith('localWebPreview:1', 'localWebPreviewBridge', payload);
    }
    expect(deps.applyWindowVerb).not.toHaveBeenCalled();
    expect(deps.setWindowPinned).not.toHaveBeenCalled();
  });
});

describe('BridgeRouter clipboard', () => {
  it('copies plain text as written and rich text through the markdown conversion', () => {
    const deps = { ...makeDeps(), copyRichTextToClipboard: vi.fn() };
    const router = new BridgeRouter(deps);
    router.handleMessage({ windowId: 'basilBoard', handlerName: 'basilBoardBridge', payload: { type: 'copyToClipboard', text: '**a**' } });
    router.handleMessage({ windowId: 'agentTaskResult:1', handlerName: 'agentTaskBridge', payload: { type: 'copyRichTextToClipboard', text: '**b**' } });
    expect(deps.copyTextToClipboard).toHaveBeenCalledWith('**a**');
    expect(deps.copyRichTextToClipboard).toHaveBeenCalledWith('**b**');
    expect(deps.copyTextToClipboard).toHaveBeenCalledTimes(1);
  });
});

describe('BridgeRouter host-owned intents', () => {
  it('sends settings and profile editor intents that share a generic name to their own host', () => {
    const deps = { ...makeDeps(), onBridgeIntent: vi.fn() };
    const router = new BridgeRouter(deps);
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['settings', 'basilConnectionsSettingsBridge', { type: 'requestChooseWorkspaceFolder', requestId: 'r1', profileId: 'p' }],
      ['settings', 'basilConnectionsSettingsBridge', { type: 'requestChooseConnectionIconFile', requestId: 'r2', connectionId: 'c' }],
      ['settings', 'basilConnectionsSettingsBridge', { type: 'requestOpenExternalUrl', requestId: 'r3', url: 'https://example.com' }],
      ['settings', 'basilHomeSettingsBridge', { type: 'revealDiagnosticLogs', requestId: 'r4' }],
      ['settings', 'basilHomeSettingsBridge', { type: 'openSetupAssistant', requestId: 'r5' }],
      ['settings', 'basilHomeSettingsBridge', { type: 'openPowerUserGuide', requestId: 'r6' }],
      ['profileEditor:1', 'basilProfileEditor', { action: 'close', didChange: true }],
      ['profileEditor:1', 'basilProfileEditor', { action: 'minimize' }],
    ];
    for (const [windowId, handlerName, payload] of cases) {
      router.handleMessage({ windowId, handlerName, payload });
      expect(deps.onBridgeIntent).toHaveBeenLastCalledWith(windowId, handlerName, payload);
    }
    expect(deps.onBridgeIntent).toHaveBeenCalledTimes(cases.length);
    expect(deps.openFileDialog).not.toHaveBeenCalled();
    expect(deps.openExternalUrl).not.toHaveBeenCalled();
    expect(deps.openWindow).not.toHaveBeenCalled();
    expect(deps.applyWindowVerb).not.toHaveBeenCalled();
    expect(deps.minimizeWindow).not.toHaveBeenCalled();
    router.handleMessage({ windowId: 'settings', handlerName: 'basilHomeSettingsBridge', payload: { type: 'reactReady' } });
    expect(deps.onRendererReady).toHaveBeenCalledWith('settings', 'basilHomeSettingsBridge', { type: 'reactReady' });
  });
});

describe('BridgeRouter expanded bridge parity', () => {
  it('routes file preview, availability, clipboard, and window verbs', () => {
    const deps = makeDeps();
    const router = new BridgeRouter(deps);

    router.handleMessage({
      windowId: 'agentTaskResult',
      handlerName: 'agentTaskBridge',
      payload: { type: 'previewFile', requestId: 'r1', path: '/tmp/doc.pdf' },
    });
    expect(deps.onPreviewFile).toHaveBeenCalledWith('agentTaskResult', 'agentTaskBridge', 'r1', '/tmp/doc.pdf');

    router.handleMessage({
      windowId: 'agentTaskResult',
      handlerName: 'agentTaskBridge',
      payload: { type: 'checkFilePreviewAvailability', requestId: 'r2', paths: ['/tmp/doc.pdf'] },
    });
    expect(deps.onCheckFilePreviewAvailability).toHaveBeenCalledWith(
      'agentTaskResult',
      'agentTaskBridge',
      'r2',
      ['/tmp/doc.pdf'],
    );

    router.handleMessage({
      windowId: 'agentTaskResult',
      handlerName: 'agentTaskBridge',
      payload: { type: 'copySampleToClipboard', text: 'hello' },
    });
    expect(deps.copyTextToClipboard).toHaveBeenCalledWith('hello');

    router.handleMessage({
      windowId: 'agentTaskResult',
      handlerName: 'agentTaskBridge',
      payload: { type: 'setWindowPinned', pinned: true },
    });
    expect(deps.setWindowPinned).toHaveBeenCalledWith('agentTaskResult', true);

    router.handleMessage({
      windowId: 'agentTaskResult',
      handlerName: 'agentTaskBridge',
      payload: { type: 'minimize' },
    });
    expect(deps.minimizeWindow).toHaveBeenCalledWith('agentTaskResult');

    router.handleMessage({
      windowId: 'startupLoading',
      handlerName: 'startupLoadingWindowBridge',
      payload: { type: 'rendererReady' },
    });
    expect(deps.onRendererReady).toHaveBeenCalledWith('startupLoading', 'startupLoadingWindowBridge', expect.any(Object));
  });

  it('sends hotkey capture to the Hotkeys settings panel and leaves permission intents to the Permissions bridge', async () => {
    const deps = { ...makeDeps(), onBridgeIntent: vi.fn() };
    const router = new BridgeRouter(deps);

    router.handleMessage({
      windowId: 'settings',
      handlerName: 'basilHotkeySettingsBridge',
      payload: { type: 'startCapture', id: 'transcription' },
    });
    expect(deps.onBridgeIntent).toHaveBeenCalledWith('settings', 'basilHotkeySettingsBridge', { type: 'startCapture', id: 'transcription' });
    expect(deps.forwardToNativeHelper).not.toHaveBeenCalled();

    router.handleMessage({
      windowId: 'settings',
      handlerName: 'basilPermissionsApplicationBridge',
      payload: { type: 'requestPermissionStatus', requestId: 'p1' },
    });
    expect(deps.onBridgeIntent).toHaveBeenCalledWith('settings', 'basilPermissionsApplicationBridge', {
      type: 'requestPermissionStatus',
      requestId: 'p1',
    });
    expect(deps.forwardToNativeHelper).not.toHaveBeenCalledWith('system.checkPermissions', {});

    router.handleMessage({
      windowId: 'settings',
      handlerName: 'basilPermissionsApplicationBridge',
      payload: { type: 'nativeHelperRequest', method: 'system.requestPermission', params: {} },
    });
    expect(deps.forwardToNativeHelper).not.toHaveBeenCalledWith('system.requestPermission', {});
  });

  it('routes the collapse, resize, and close messages the pages actually send', () => {
    const deps = { ...makeDeps(), setCollapsed: vi.fn(), resizeToRequest: vi.fn(), onBridgeIntent: vi.fn() };
    const router = new BridgeRouter(deps);

    router.handleMessage({ windowId: 'meetingNotetaker', handlerName: 'meetingBridge', payload: { type: 'toggleWindowCollapse', collapsed: true } });
    expect(deps.setCollapsed).toHaveBeenCalledWith('meetingNotetaker', true);

    router.handleMessage({ windowId: 'assistantOutputHistory', handlerName: 'assistantOutputHistoryBridge', payload: { type: 'toggleChromeCollapse', collapsed: false } });
    expect(deps.setCollapsed).toHaveBeenCalledWith('assistantOutputHistory', false);

    router.handleMessage({ windowId: 'agentTaskCapture', handlerName: 'agentTaskCaptureBridge', payload: { type: 'toggleWindowCollapse', collapsed: true } });
    expect(deps.setCollapsed).toHaveBeenCalledTimes(2);
    expect(deps.onBridgeIntent).toHaveBeenCalledWith('agentTaskCapture', 'agentTaskCaptureBridge', { type: 'toggleWindowCollapse', collapsed: true });

    router.handleMessage({ windowId: 'agentTaskResult', handlerName: 'agentTaskBridge', payload: { type: 'requestResize', width: 900, height: 700 } });
    expect(deps.resizeToRequest).toHaveBeenCalledWith('agentTaskResult', { width: 900, height: 700 }, 'content', undefined);

    router.handleMessage({ windowId: 'agentTaskResult', handlerName: 'agentTaskBridge', payload: { type: 'requestResize', width: 980, height: 700, resizeIntent: 'layout', minimumWidth: 640 } });
    expect(deps.resizeToRequest).toHaveBeenCalledWith('agentTaskResult', { width: 980, height: 700 }, 'layout', 640);

    router.handleMessage({ windowId: 'agentTaskResult', handlerName: 'agentTaskBridge', payload: { type: 'requestResize', width: 360, height: 58, resizeIntent: 'collapsed' } });
    expect(deps.setCollapsed).toHaveBeenCalledWith('agentTaskResult', true, { width: 360, height: 58 });

    router.handleMessage({ windowId: 'agentTaskResult', handlerName: 'agentTaskBridge', payload: { type: 'requestResize', width: 900, height: 640, resizeIntent: 'expanded' } });
    expect(deps.setCollapsed).toHaveBeenCalledWith('agentTaskResult', false, { width: 900, height: 640 });

    router.handleMessage({ windowId: 'scheduledRuns', handlerName: 'miniPanelBridge', payload: { type: 'requestResize', width: 320, height: 120 } });
    expect(deps.resizeToRequest).toHaveBeenCalledWith('scheduledRuns', { width: 320, height: 120 }, 'layout');

    router.handleMessage({ windowId: 'transcriptionWidget', handlerName: 'transcriptionWidgetBridge', payload: { type: 'requestResize', width: 500, height: 300 } });
    expect(deps.resizeToRequest).toHaveBeenCalledTimes(3);

    router.handleMessage({ windowId: 'agentTaskResult', handlerName: 'agentTaskBridge', payload: { type: 'closeWidget' } });
    expect(deps.applyWindowVerb).toHaveBeenCalledWith('agentTaskResult', 'close');
  });

  it('normalizes every small-widget model picker request into popover items with a page-relative anchor', () => {
    const deps = { ...makeDeps(), onModelPickerRequest: vi.fn() };
    const router = new BridgeRouter(deps);
    const anchorRect = { x: 12, y: 40, width: 90, height: 22 };

    router.handleMessage({
      windowId: 'agentTaskCapture',
      handlerName: 'agentTaskCaptureBridge',
      payload: { type: 'showNativeModelPicker', models: [{ id: 'm1', displayName: 'Local One', category: 'local' }], selectedModelId: 'm1', anchorRect },
    });
    expect(deps.onModelPickerRequest).toHaveBeenLastCalledWith('agentTaskCapture', 'agentTaskCaptureBridge', [{ id: 'm1', label: 'Local One', category: 'local' }], 'm1', anchorRect);

    router.handleMessage({
      windowId: 'assistantSession',
      handlerName: 'assistantSessionBridge',
      payload: { type: 'showNativeModelPicker', models: [{ id: 'gpt', displayName: 'GPT', isApiModel: true }, { bogus: true }], selectedModelId: null, anchorRect },
    });
    expect(deps.onModelPickerRequest).toHaveBeenLastCalledWith('assistantSession', 'assistantSessionBridge', [{ id: 'gpt', label: 'GPT', category: 'api' }], null, anchorRect);

    router.handleMessage({
      windowId: 'proactiveSuggestions',
      handlerName: 'ambientSuggestionsBridge',
      payload: { type: 'showModelPicker', models: [{ id: 'q', displayName: 'Qwen', isLocal: true }], selectedModelId: 'q', anchorRect: { x: 'bad' } },
    });
    expect(deps.onModelPickerRequest).toHaveBeenLastCalledWith('proactiveSuggestions', 'ambientSuggestionsBridge', [{ id: 'q', label: 'Qwen', category: 'local' }], 'q', { x: 0, y: 0, width: 0, height: 0 });
  });
});
