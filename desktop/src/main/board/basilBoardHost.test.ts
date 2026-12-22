import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { WindowManager } from '../windows/windowManager';
import { BasilBoardHost, canonicalizeWorkspaceDirectory, type BasilBoardHostDeps } from './basilBoardHost';
import { BoardVoiceCapture } from './boardVoiceCapture';
import { MicrophoneStartupCanceledError } from '../nativeHelper/microphoneCapture';

function fakeWindowManager() {
  const records = new Map<string, { windowId: string; spec: { id: string }; pendingQuery?: Record<string, string>; browserWindow: unknown }>();
  const calls: Array<[string, string, unknown[]]> = [];
  const changed: Array<() => void> = [];
  const closed: Array<(id: string) => void> = [];
  const manager = {
    calls,
    records,
    fireChanged: () => changed.forEach((listener) => listener()),
    fireClosed: (id: string) => closed.forEach((listener) => listener(id)),
    getRecord: (id: string) => records.get(id),
    getWindowKind: (id: string) => records.get(id)?.spec.id,
    listOpenWindowIds: () => [...records.keys()],
    openOrFocus: vi.fn((kind: string, query?: Record<string, string>) => {
      const existing = records.get(kind);
      if (existing) return existing;
      const record = {
        windowId: kind,
        spec: { id: kind },
        pendingQuery: query,
        browserWindow: { isDestroyed: () => false, getSize: () => [1120, 720], setBounds: vi.fn(), getBounds: () => ({ x: 1, y: 2, width: 3, height: 4 }) },
      };
      records.set(kind, record);
      return record;
    }),
    callWindowGlobal: (id: string, global: string, args: unknown[]) => calls.push([id, global, args]),
    callWhenReady: (id: string, global: string, args: unknown[]) => calls.push([id, global, args]),
    onWindowsChanged: (listener: () => void) => changed.push(listener),
    onPresentationClosed: (listener: (id: string) => void) => closed.push(listener),
  };
  return manager;
}

function makeHost(overrides: Partial<BasilBoardHostDeps> = {}) {
  const wm = fakeWindowManager();
  const deps: BasilBoardHostDeps = {
    windowManager: wm as unknown as WindowManager,
    voice: { microphone: { start: vi.fn(async () => {}), stop: vi.fn(() => Buffer.alloc(8)) }, postMultipart: vi.fn() },
    showOpenDialog: vi.fn(async () => null),
    writePastedImages: vi.fn(() => ['/tmp/a.png']),
    openConversationWindow: vi.fn(),
    showStandaloneAgentHistory: vi.fn(),
    showStandaloneMeeting: vi.fn(),
    openMeetingWorkspace: vi.fn(),
    cursorWorkArea: () => ({ x: 100, y: 0, width: 2000, height: 1000 }),
    ...overrides,
  };
  return { host: new BasilBoardHost(deps), wm, deps };
}

describe('BasilBoardHost', () => {
  it('opens only registered Board tabs in their own window, centered on the pointer screen, and reports them to the main Board', () => {
    const { host, wm } = makeHost();
    wm.records.set('basilBoard', { windowId: 'basilBoard', spec: { id: 'basilBoard' }, browserWindow: { isDestroyed: () => false } });
    expect(host.handleIntent('basilBoard', { type: 'detachBasilBoardTab', tabId: 'chats' })).toBe(true);
    expect(wm.openOrFocus).not.toHaveBeenCalled();
    host.handleIntent('basilBoard', { type: 'detachBasilBoardTab', tabId: 'pensieve' });
    expect(wm.openOrFocus).toHaveBeenCalledWith('boardPensieve', { detachedTabId: 'pensieve' });
    const win = wm.records.get('boardPensieve')!.browserWindow as { setBounds: ReturnType<typeof vi.fn> };
    expect(win.setBounds).toHaveBeenCalledWith({ x: 540, y: 140, width: 1120, height: 720 });
    wm.fireChanged();
    expect(wm.calls).toContainEqual(['basilBoard', 'window.basilBoardBridge.onDetachedBoardTabsChanged', [{ detachedTabIds: ['pensieve'] }]]);
    host.handleIntent('basilBoard', { type: 'bringBasilBoardTabToFront', tabId: 'pensieve' });
    expect(win.setBounds).toHaveBeenCalledTimes(1);
  });

  it('opens a To-Do origin in the detached To-Dos window and navigates it there', () => {
    const { host, wm } = makeHost();
    expect(host.openOrFocusDetachedTab('todos', { originType: 'todo', originId: 't1' })).toBe(true);
    expect(wm.calls).toContainEqual(['boardTodos', 'window.basilBoardBridge.onNavigateToAgentTaskOrigin', [{ originType: 'todo', originId: 't1' }]]);
  });

  it('routes the native tab windows and the meeting workspace', () => {
    const { host, wm, deps } = makeHost();
    wm.records.set('basilBoard', { windowId: 'basilBoard', spec: { id: 'basilBoard' }, browserWindow: { isDestroyed: () => false, getBounds: () => ({ x: 1, y: 2, width: 3, height: 4 }) } });
    host.handleIntent('basilBoard', { type: 'openNativeBasilBoardTabWindow', tabId: 'chats' });
    host.handleIntent('basilBoard', { type: 'openNativeBasilBoardTabWindow', tabId: 'agent_tasks' });
    host.handleIntent('basilBoard', { type: 'openNativeBasilBoardTabWindow', tabId: 'meetings' });
    host.handleIntent('basilBoard', { type: 'openNativeBasilBoardTabWindow', tabId: 'todos' });
    host.handleIntent('basilBoard', { type: 'openMeetingWorkspace', meetingId: 'm1' });
    expect(deps.openConversationWindow).toHaveBeenCalledTimes(1);
    expect(deps.showStandaloneAgentHistory).toHaveBeenCalledWith({ x: 1, y: 2, width: 3, height: 4 });
    expect(deps.showStandaloneMeeting).toHaveBeenCalledTimes(1);
    expect(deps.openMeetingWorkspace).toHaveBeenCalledWith('m1');
  });

  it('returns picked files to the text box that asked and reports a canceled workspace folder', async () => {
    const showOpenDialog = vi.fn(async () => ['/tmp/x']);
    const { host, wm } = makeHost({ showOpenDialog });
    host.handleIntent('basilBoard', { type: 'pickTodoReferenceFiles' });
    await vi.waitFor(() => expect(wm.calls).toContainEqual(['basilBoard', 'window.basilBoardBridge.onTodoReferenceFilesPicked', [{ paths: ['/tmp/x'] }]]));
    expect(showOpenDialog).toHaveBeenCalledWith('basilBoard', { title: 'Attach Files or Folders to To-Do', files: true, directories: true, multiple: true });
    showOpenDialog.mockResolvedValueOnce(null as never);
    host.handleIntent('basilBoard', { type: 'pickWorkspaceDirectory', requestId: 'r1' });
    await vi.waitFor(() => expect(wm.calls).toContainEqual(['basilBoard', 'window.basilBoardBridge.onWorkspaceDirectoryPicked', [{ requestId: 'r1', status: 'canceled' }]]));
    host.handleIntent('basilBoard', { type: 'pickWorkspaceDirectory', requestId: '  ' });
    expect(showOpenDialog).toHaveBeenCalledTimes(2);
  });

  it('arms and clears the file drop target and forgets it when the page goes away', () => {
    const { host, wm } = makeHost();
    host.handleIntent('basilBoard', { type: 'setBoardFileDropTarget', target: 'todoWorkspace' });
    expect(host.fileDropCallback('basilBoard')).toBe('onTodoWorkspaceFilesPicked');
    host.handleIntent('basilBoard', { type: 'setBoardFileDropTarget', target: 'bogus' });
    expect(host.fileDropCallback('basilBoard')).toBeUndefined();
    host.handleIntent('basilBoard', { type: 'setBoardFileDropTarget', target: 'home' });
    wm.fireClosed('basilBoard');
    expect(host.fileDropCallback('basilBoard')).toBeUndefined();
  });

  it('saves pasted images for the conversation and the Board boxes, with the limits and error callbacks', () => {
    const writePastedImages = vi.fn(() => ['/tmp/p.png']);
    const { host, wm } = makeHost({ writePastedImages });
    host.handleIntent('c', { type: 'saveConversationPastedImages', dataUrls: [] });
    expect(wm.calls.at(-1)).toEqual(['c', 'window.basilBoardBridge.onConversationAttachmentError', [{ message: 'Paste at most 10 images at once.' }]]);
    host.handleIntent('c', { type: 'saveConversationPastedImages', dataUrls: ['data:image/png;base64,AA'] });
    expect(writePastedImages).toHaveBeenLastCalledWith(['data:image/png;base64,AA'], 'conversation_paste');
    expect(wm.calls.at(-1)).toEqual(['c', 'window.basilBoardBridge.onConversationFilesPicked', [{ paths: ['/tmp/p.png'] }]]);
    host.handleIntent('b', { type: 'savePastedImages', target: 'conversation', dataUrls: ['x'] });
    expect(writePastedImages).toHaveBeenCalledTimes(1);
    writePastedImages.mockImplementationOnce(() => {
      throw new Error('bad image');
    });
    host.handleIntent('b', { type: 'savePastedImages', target: 'home', dataUrls: ['x'] });
    expect(wm.calls.at(-1)).toEqual(['b', 'window.basilBoardBridge.onPastedImagesFailed', [{ target: 'home', message: 'bad image' }]]);
    host.handleIntent('b', { type: 'savePastedImages', target: 'todoWorkspace', dataUrls: ['x'] });
    expect(writePastedImages).toHaveBeenLastCalledWith(['x'], 'board_paste');
    expect(wm.calls.at(-1)).toEqual(['b', 'window.basilBoardBridge.onTodoWorkspaceFilesPicked', [{ paths: ['/tmp/p.png'] }]]);
  });

  it('sends each Board page the detached conversations when it initializes and when they change', () => {
    const { host, wm } = makeHost();
    wm.records.set('conversation', { windowId: 'conversation', spec: { id: 'conversation' }, browserWindow: { isDestroyed: () => false } });
    wm.records.set('detachedConversation:1', { windowId: 'detachedConversation:1', spec: { id: 'detachedConversation' }, pendingQuery: { conversationId: 'c9' }, browserWindow: { isDestroyed: () => false } });
    wm.fireChanged();
    expect(wm.calls).toContainEqual(['conversation', 'window.basilBoardBridge.onDetachedConversationsChanged', [{ conversationIds: ['c9'] }]]);
    host.boardDidInit('conversation');
    expect(wm.calls.slice(-2)).toEqual([
      ['conversation', 'window.basilBoardBridge.onDetachedBoardTabsChanged', [{ detachedTabIds: [] }]],
      ['conversation', 'window.basilBoardBridge.onDetachedConversationsChanged', [{ conversationIds: ['c9'] }]],
    ]);
  });
});

describe('canonicalizeWorkspaceDirectory', () => {
  it('resolves symlinks and names why a location cannot be a workspace', () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'basil-ws-')));
    const file = path.join(root, 'file.txt');
    writeFileSync(file, 'x');
    const link = path.join(root, 'link');
    symlinkSync(root, link);
    expect(canonicalizeWorkspaceDirectory(link)).toEqual({ ok: true, path: root });
    expect(canonicalizeWorkspaceDirectory(file)).toEqual({ ok: false, message: 'The selected location is not a folder.' });
    expect(canonicalizeWorkspaceDirectory(path.join(root, 'missing'))).toEqual({ ok: false, message: 'The selected folder no longer exists.' });
    expect(canonicalizeWorkspaceDirectory('relative/dir')).toEqual({ ok: false, message: 'The selected location is not a valid absolute path.' });
  });
});

describe('BoardVoiceCapture', () => {
  function makeVoice(
    postMultipart = vi.fn(async (): Promise<{ status: number; data: unknown }> => ({ status: 200, data: { success: true, transcription: 'hello' } })),
  ) {
    const emitted: Array<[string, string, Record<string, unknown>]> = [];
    const microphone = { start: vi.fn(async () => {}), stop: vi.fn(() => Buffer.alloc(16)) };
    const voice = new BoardVoiceCapture({ microphone, postMultipart, emit: (w, c, p) => emitted.push([w, c, p]) });
    return { voice, emitted, microphone, postMultipart };
  }

  it('records a Home turn and hands back its transcription', async () => {
    const { voice, emitted, microphone, postMultipart } = makeVoice();
    voice.start('b', 'home');
    expect(microphone.start).toHaveBeenCalledWith('basil_board_home');
    await vi.waitFor(() => expect(emitted.map((e) => e[2].state)).toContain('recording'));
    voice.finish('b', 'home', false);
    await vi.waitFor(() => expect(emitted.at(-1)).toEqual(['b', 'onVoiceCaptureFinished', { transcription: 'hello' }]));
    expect(emitted.map((e) => e[2].state).filter(Boolean)).toEqual(['starting', 'recording', 'processing', 'idle']);
    const [route, form, timeout] = postMultipart.mock.calls[0] as unknown as [string, FormData, number];
    expect(route).toBe('/api/v1/basil-board/home/transcribe');
    expect((form.get('audio_file') as File).name).toBe('home_turn.wav');
    expect(timeout).toBe(60_000);
    expect(voice.isActive).toBe(false);
  });

  it('rejects a second capture, reports cancel and empty audio, and surfaces the backend error code', async () => {
    const postMultipart = vi.fn(async (): Promise<{ status: number; data: unknown }> => ({ status: 200, data: { success: false, error_code: 'no_speech' } }));
    const { voice, emitted, microphone } = makeVoice(postMultipart);
    voice.start('b', 'conversation');
    voice.start('b', 'home');
    expect(emitted.slice(-2)).toEqual([
      ['b', 'onVoiceCaptureState', { state: 'error', error: 'Another BasilBoard voice capture is already active.' }],
      ['b', 'onVoiceCaptureFinished', { error: 'capture_already_active' }],
    ]);
    voice.finish('b', 'conversation', true);
    expect(emitted.at(-1)).toEqual(['b', 'onConversationVoiceCaptureFinished', { error: 'canceled' }]);
    microphone.stop.mockReturnValueOnce(Buffer.alloc(0));
    voice.start('b', 'conversation');
    voice.finish('b', 'conversation', false);
    expect(emitted.at(-1)).toEqual(['b', 'onConversationVoiceCaptureFinished', { error: 'no_audio' }]);
    voice.start('b', 'conversation');
    voice.finish('b', 'conversation', false);
    await vi.waitFor(() => expect(emitted.at(-1)).toEqual(['b', 'onConversationVoiceCaptureFinished', { error: 'no_speech' }]));
  });

  it('reports a microphone failure but stays silent when its own stop canceled the startup', async () => {
    const { voice, emitted, microphone } = makeVoice();
    microphone.start.mockRejectedValueOnce(new Error('Microphone access required.'));
    voice.start('b', 'home');
    await vi.waitFor(() => expect(emitted.at(-1)).toEqual(['b', 'onVoiceCaptureFinished', { error: 'Microphone access required.' }]));
    microphone.start.mockRejectedValueOnce(new MicrophoneStartupCanceledError());
    voice.start('b', 'home');
    voice.windowClosed('b');
    await Promise.resolve();
    expect(voice.isActive).toBe(false);
    expect(emitted.at(-1)?.[2]).toEqual({ state: 'starting' });
  });
});
