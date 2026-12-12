import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMPOSER_DRAFT_RETRY_DELAY_MS,
  COMPOSER_DRAFT_SAVE_DELAY_MS,
  configureComposerDraftPersistence,
  discardComposerDraft,
  flushComposerDrafts,
  forgetComposerDraft,
  hydrateComposerDrafts,
  loadComposerDraft,
  moveComposerDraft,
  rememberComposerHtml,
  rememberComposerReferences,
  resetComposerDrafts,
  subscribeComposerDraftHydrated,
  type ComposerDraft,
  type ComposerDraftKind,
  type ComposerDraftPersistence,
} from './composerDraftStore';

type Saved = Partial<Record<ComposerDraftKind, ComposerDraft>>;

function fakeBackend(initial: Record<string, Saved> = {}) {
  const stored = new Map<string, Saved>(Object.entries(initial));
  const saves: Array<{ kind: ComposerDraftKind; taskKey: string; draft: ComposerDraft }> = [];
  const state = { failSaves: 0, gone: false, loadDelay: Promise.resolve() as Promise<void> };
  const adapter: ComposerDraftPersistence = {
    async load(taskKey) {
      await state.loadDelay;
      return structuredClone(stored.get(taskKey) ?? {});
    },
    async save(kind, taskKey, draft) {
      if (state.failSaves > 0) {
        state.failSaves -= 1;
        throw new Error('backend down');
      }
      if (state.gone) return 'gone';
      saves.push({ kind, taskKey, draft: structuredClone(draft) });
      const entry = { ...(stored.get(taskKey) ?? {}) };
      if (draft.html === '' && draft.referencePaths.length === 0) delete entry[kind];
      else entry[kind] = structuredClone(draft);
      stored.set(taskKey, entry);
      return 'saved';
    },
  };
  return { adapter, stored, saves, state };
}

describe('composer draft persistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetComposerDrafts();
  });
  afterEach(() => {
    resetComposerDrafts();
    vi.useRealTimers();
  });

  it('saves a burst of typing as one write once the typing pauses', async () => {
    const backend = fakeBackend();
    configureComposerDraftPersistence(backend.adapter);

    rememberComposerHtml('follow-up', 'root', 'H', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS - 1);
    rememberComposerHtml('follow-up', 'root', 'He', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS - 1);
    rememberComposerHtml('follow-up', 'root', 'Hello', true);
    expect(backend.saves).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    expect(backend.saves).toEqual([{ kind: 'follow-up', taskKey: 'root', draft: { html: 'Hello', referencePaths: [] } }]);
  });

  it('keeps the follow-up and the note as separate saves', async () => {
    const backend = fakeBackend();
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerHtml('follow-up', 'root', 'follow', true);
    rememberComposerHtml('note', 'root', 'note', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    expect(backend.stored.get('root')).toEqual({
      'follow-up': { html: 'follow', referencePaths: [] },
      note: { html: 'note', referencePaths: [] },
    });
  });

  describe('a note saved under the old separate name', () => {
    it('moves into the shared draft when that is empty, and is removed from the backend so it cannot come back', async () => {
      const backend = fakeBackend({ root: { note: { html: 'staged during a run', referencePaths: ['/tmp/a.png'] } } });
      configureComposerDraftPersistence(backend.adapter);
      const heard: string[] = [];
      subscribeComposerDraftHydrated((kind, taskKey) => heard.push(`${kind}:${taskKey}`));

      await hydrateComposerDrafts('root');
      await vi.advanceTimersByTimeAsync(0);

      expect(loadComposerDraft('follow-up', 'root')).toEqual({ html: 'staged during a run', referencePaths: ['/tmp/a.png'] });
      expect(loadComposerDraft('note', 'root')).toBeUndefined();
      expect(heard).toContain('follow-up:root');
      expect(backend.stored.get('root')).toEqual({ 'follow-up': { html: 'staged during a run', referencePaths: ['/tmp/a.png'] } });
    });

    it('is only removed when the shared draft already has content, because the shared draft is the newer one', async () => {
      const backend = fakeBackend({
        root: {
          'follow-up': { html: 'newer text', referencePaths: [] },
          note: { html: 'stale note', referencePaths: ['/tmp/old.png'] },
        },
      });
      configureComposerDraftPersistence(backend.adapter);

      await hydrateComposerDrafts('root');
      await vi.advanceTimersByTimeAsync(0);

      expect(loadComposerDraft('follow-up', 'root')?.html).toBe('newer text');
      expect(backend.stored.get('root')).toEqual({ 'follow-up': { html: 'newer text', referencePaths: [] } });
    });

    it('does not overwrite text this page has typed since the box appeared', async () => {
      const backend = fakeBackend({ root: { note: { html: 'old note', referencePaths: [] } } });
      configureComposerDraftPersistence(backend.adapter);
      rememberComposerHtml('follow-up', 'root', 'typed just now', true);

      await hydrateComposerDrafts('root');
      await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);

      expect(loadComposerDraft('follow-up', 'root')?.html).toBe('typed just now');
      expect(backend.stored.get('root')).toEqual({ 'follow-up': { html: 'typed just now', referencePaths: [] } });
    });

    it('is left alone when nothing is stored under it', async () => {
      const backend = fakeBackend({ root: { 'follow-up': { html: 'only this', referencePaths: [] } } });
      configureComposerDraftPersistence(backend.adapter);

      await hydrateComposerDrafts('root');
      await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);

      expect(backend.saves).toHaveLength(0);
    });
  });

  it('saves attached files with the draft', async () => {
    const backend = fakeBackend();
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerReferences('follow-up', 'root', ['/tmp/a.txt']);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    expect(backend.stored.get('root')?.['follow-up']).toEqual({ html: '', referencePaths: ['/tmp/a.txt'] });
  });

  it('does not treat a box writing its unchanged content as a change', async () => {
    const backend = fakeBackend({ root: { 'follow-up': { html: 'saved text', referencePaths: [] } } });
    configureComposerDraftPersistence(backend.adapter);

    // A box that appears before the saved draft has loaded writes its empty content.
    rememberComposerHtml('follow-up', 'root', '', false);
    rememberComposerReferences('follow-up', 'root', []);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS * 2);
    expect(backend.saves).toHaveLength(0);
    expect(backend.stored.get('root')?.['follow-up']?.html).toBe('saved text');

    await hydrateComposerDrafts('root');
    expect(loadComposerDraft('follow-up', 'root')?.html).toBe('saved text');
  });

  it('writes the latest text last when typing continues while a save is out', async () => {
    const backend = fakeBackend();
    let release: () => void = () => undefined;
    const original = backend.adapter.save;
    let first = true;
    backend.adapter.save = async (kind, taskKey, draft) => {
      if (first) {
        first = false;
        await new Promise<void>(resolve => { release = resolve; });
      }
      return original(kind, taskKey, draft);
    };
    configureComposerDraftPersistence(backend.adapter);

    rememberComposerHtml('follow-up', 'root', 'one', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    rememberComposerHtml('follow-up', 'root', 'one two', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    release();
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);

    expect(backend.stored.get('root')?.['follow-up']?.html).toBe('one two');
    expect(backend.saves.map(save => save.draft.html)).toEqual(['one', 'one two']);
  });

  it('clears the saved draft at once when it is sent', async () => {
    const backend = fakeBackend();
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerHtml('follow-up', 'root', 'sent soon', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    expect(backend.stored.get('root')?.['follow-up']).toBeDefined();

    forgetComposerDraft('follow-up', 'root');
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.stored.get('root')?.['follow-up']).toBeUndefined();
  });

  it('clears the saved draft when something else discards it, even one this page never saw', async () => {
    const backend = fakeBackend({ root: { 'follow-up': { html: 'typed in another window', referencePaths: [] } } });
    configureComposerDraftPersistence(backend.adapter);

    discardComposerDraft('follow-up', 'root');
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.stored.get('root')?.['follow-up']).toBeUndefined();
  });

  it('does not bring back a draft that was sent while the saved copy was still loading', async () => {
    const backend = fakeBackend({ root: { 'follow-up': { html: 'old text', referencePaths: [] } } });
    let finishLoading: () => void = () => undefined;
    backend.state.loadDelay = new Promise<void>(resolve => { finishLoading = resolve; });
    configureComposerDraftPersistence(backend.adapter);

    const loading = hydrateComposerDrafts('root');
    forgetComposerDraft('follow-up', 'root');
    finishLoading();
    await loading;

    expect(loadComposerDraft('follow-up', 'root')).toBeUndefined();
  });

  it('keeps what the reader typed before the saved copy arrived', async () => {
    const backend = fakeBackend({ root: { 'follow-up': { html: 'older saved text', referencePaths: [] } } });
    let finishLoading: () => void = () => undefined;
    backend.state.loadDelay = new Promise<void>(resolve => { finishLoading = resolve; });
    configureComposerDraftPersistence(backend.adapter);

    const loading = hydrateComposerDrafts('root');
    rememberComposerHtml('follow-up', 'root', 'typed just now', true);
    finishLoading();
    await loading;

    expect(loadComposerDraft('follow-up', 'root')?.html).toBe('typed just now');
  });

  it('adopts a saved draft and tells the boxes that are showing', async () => {
    const backend = fakeBackend({
      root: {
        'follow-up': { html: '<b>from another window</b>', referencePaths: ['/tmp/a'] },
      },
    });
    configureComposerDraftPersistence(backend.adapter);
    const heard: string[] = [];
    const unsubscribe = subscribeComposerDraftHydrated((kind, taskKey) => heard.push(`${kind}:${taskKey}`));

    await hydrateComposerDrafts('root');

    expect(loadComposerDraft('follow-up', 'root')).toEqual({ html: '<b>from another window</b>', referencePaths: ['/tmp/a'] });
    expect(heard).toEqual(['follow-up:root']);
    unsubscribe();

    // Loading adopted drafts is not typing, so nothing is written back.
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS * 2);
    expect(backend.saves).toHaveLength(0);
  });

  it('asks the backend only once at a time for the same chain', async () => {
    const backend = fakeBackend();
    const load = vi.spyOn(backend.adapter, 'load');
    configureComposerDraftPersistence(backend.adapter);
    await Promise.all([hydrateComposerDrafts('root'), hydrateComposerDrafts('root')]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tries a failed save again and ends on the latest text', async () => {
    const backend = fakeBackend();
    backend.state.failSaves = 2;
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerHtml('follow-up', 'root', 'draft', true);

    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);
    expect(backend.saves).toHaveLength(0);
    rememberComposerHtml('follow-up', 'root', 'draft, edited', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_RETRY_DELAY_MS);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_RETRY_DELAY_MS);

    expect(backend.stored.get('root')?.['follow-up']?.html).toBe('draft, edited');
  });

  it('stops trying for a task the backend no longer has', async () => {
    const backend = fakeBackend();
    backend.state.gone = true;
    const save = vi.spyOn(backend.adapter, 'save');
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerHtml('follow-up', 'root', 'orphan', true);

    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS + COMPOSER_DRAFT_RETRY_DELAY_MS * 3);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('flushes waiting changes when the page is hidden', async () => {
    const backend = fakeBackend();
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerHtml('follow-up', 'root', 'about to close', true);
    expect(backend.saves).toHaveLength(0);

    flushComposerDrafts();
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.stored.get('root')?.['follow-up']?.html).toBe('about to close');
  });

  it('moves a draft to its new key on the backend and clears the old one', async () => {
    const backend = fakeBackend();
    configureComposerDraftPersistence(backend.adapter);
    rememberComposerHtml('follow-up', 'old-key', 'typed', true);
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);

    moveComposerDraft('follow-up', 'old-key', 'new-key');
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS);

    expect(backend.stored.get('old-key')?.['follow-up']).toBeUndefined();
    expect(backend.stored.get('new-key')?.['follow-up']?.html).toBe('typed');
  });

  it('does nothing over the network when persistence is not configured', async () => {
    rememberComposerHtml('follow-up', 'root', 'local only', true);
    forgetComposerDraft('follow-up', 'root');
    await hydrateComposerDrafts('root');
    await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SAVE_DELAY_MS * 2);
    expect(loadComposerDraft('follow-up', 'root')).toBeUndefined();
  });
});
