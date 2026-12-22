import { describe, expect, it } from 'vitest';
import { ProfileEditorHost, profileEditorTitle, profileEditorWindowKey, type ProfileEditorWindowManager } from './profileEditorHost';
import { ReconciliationWorkspaceHost } from './reconciliationWorkspaceHost';

function fakeWindowManager() {
  let next = 0;
  const loaded: Array<(windowId: string) => void> = [];
  const closed: Array<(windowId: string) => void> = [];
  const verbs: string[] = [];
  const globals: Array<{ windowId: string; globalPath: string; args: unknown[] }> = [];
  const titles: Record<string, string> = {};
  const manager: ProfileEditorWindowManager = {
    openOrFocus: (kind) => {
      const windowId = `${kind}-${(next += 1)}`;
      return { windowId, browserWindow: { setTitle: (title) => void (titles[windowId] = title), isDestroyed: () => false } };
    },
    applyVerb: (windowId, verb) => {
      verbs.push(`${verb} ${windowId}`);
      if (verb === 'close') for (const listener of closed) listener(windowId);
      return true;
    },
    minimizeWindow: (windowId) => {
      verbs.push(`minimize ${windowId}`);
      return true;
    },
    callWindowGlobal: (windowId, globalPath, args) => void globals.push({ windowId, globalPath, args }),
    onPageLoaded: (listener) => {
      loaded.push(listener);
      return () => {};
    },
    onPresentationClosed: (listener) => {
      closed.push(listener);
      return () => {};
    },
  };
  return { manager, verbs, globals, titles, load: (id: string) => loaded.forEach((l) => l(id)), close: (id: string) => closed.forEach((l) => l(id)) };
}

function hostDeps(wm: ReturnType<typeof fakeWindowManager>) {
  const inits: Array<{ windowId: string; globalPath: string; args: unknown[] }> = [];
  const stopped: string[] = [];
  return {
    inits,
    stopped,
    deps: {
      windowManager: wm.manager,
      startHostFirstInit: (windowId: string, globalPath: string, build: () => unknown[]) => void inits.push({ windowId, globalPath, args: build() }),
      stopHostFirstInit: (windowId: string) => void stopped.push(windowId),
      getPort: () => 8123,
      getTheme: () => ({ name: 'dark' }),
      getFonts: () => ({ body: 'Inter' }),
    },
  };
}

describe('profile editor naming', () => {
  it('keys and titles each request kind like Swift', () => {
    expect(profileEditorWindowKey({ kind: 'memoryFile', name: 'profile.md' })).toBe('memory_file:profile.md');
    expect(profileEditorWindowKey({ kind: 'skillCandidate', id: 'c1' })).toBe('skill_candidate:c1');
    expect(profileEditorTitle({ kind: 'memoryFile', name: 'profile.md' })).toBe('Edit profile.md');
    expect(profileEditorTitle({ kind: 'memoryProposal', id: 'p' })).toBe('Review Memory');
  });
});

describe('ProfileEditorHost', () => {
  it('opens one window per item, sends its config on load, and reports saves once', () => {
    const wm = fakeWindowManager();
    const h = hostDeps(wm);
    const tasks: string[] = [];
    const host = new ProfileEditorHost({ ...h.deps, showExistingAgentTask: (id) => void tasks.push(id) });
    const closes: boolean[] = [];
    host.open({ kind: 'skill', slug: 'triage' }, (didChange) => void closes.push(didChange));
    host.open({ kind: 'skill', slug: 'triage' }, () => closes.push(false));
    expect(wm.verbs).toEqual(['show profileEditor-1']);
    expect(wm.titles['profileEditor-1']).toBe('Edit Skill');
    wm.load('profileEditor-1');
    expect(h.inits[0]).toEqual({ windowId: 'profileEditor-1', globalPath: 'window.basilProfileEditor.onInit', args: [{ mode: 'skill', identifier: 'triage', apiBaseUrl: 'http://127.0.0.1:8123', theme: { name: 'dark' }, fonts: { body: 'Inter' } }] });
    expect(host.handleIntent('profileEditor-1', { action: 'openSourceTask', taskId: 't9' })).toBe(true);
    expect(tasks).toEqual(['t9']);
    host.handleIntent('profileEditor-1', { action: 'saved', didChange: true });
    expect(closes).toEqual([true]);
    expect(h.stopped).toEqual(['profileEditor-1']);
    expect(host.handleIntent('profileEditor-1', { action: 'close' })).toBe(false);
  });

  it('reports no change when the window is closed directly, and ignores unrelated windows', () => {
    const wm = fakeWindowManager();
    const h = hostDeps(wm);
    const host = new ProfileEditorHost({ ...h.deps, showExistingAgentTask: () => {} });
    const closes: boolean[] = [];
    host.open({ kind: 'memoryFile', name: 'a.md' }, (didChange) => void closes.push(didChange));
    wm.load('other-9');
    expect(h.inits).toEqual([]);
    wm.close('profileEditor-1');
    expect(closes).toEqual([false]);
    host.open({ kind: 'memoryFile', name: 'a.md' }, () => {});
    expect(wm.titles['profileEditor-2']).toBe('Edit a.md');
  });
});

describe('ReconciliationWorkspaceHost', () => {
  it('keeps one workspace, discards the session on close, and then cannot be focused', async () => {
    const wm = fakeWindowManager();
    const h = hostDeps(wm);
    const posts: string[] = [];
    const host = new ReconciliationWorkspaceHost({ ...h.deps, api: { postJson: async (p: string) => void posts.push(p) } as never });
    let closed = 0;
    host.open(() => void (closed += 1));
    host.open(() => void (closed += 100));
    expect(wm.verbs).toEqual(['show skillReconciliation-1']);
    wm.load('skillReconciliation-1');
    expect(h.inits[0].args[0]).toMatchObject({ wsUrl: 'ws://127.0.0.1:8123/ws', port: 8123 });
    wm.close('skillReconciliation-1');
    expect(posts).toEqual(['/memory/reconciliation/session/discard']);
    expect(closed).toBe(1);
    expect(host.isOpen).toBe(false);
    host.focusOrReopen();
    expect(wm.verbs).toEqual(['show skillReconciliation-1']);
  });
});
