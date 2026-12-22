import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearReplyDraft, getReplyDraft, isEmptyDraft, resetReplyDrafts, setReplyDraft } from '../replyDrafts';

describe('replyDrafts', () => {
  beforeEach(() => resetReplyDrafts());

  it('keeps a draft per item and forgets one that holds nothing', () => {
    setReplyDraft('a', { text: 'hello', selected: null, staged: false });
    setReplyDraft('b', { text: '', selected: ['Yes'], staged: false });
    expect(getReplyDraft('a')?.text).toBe('hello');
    expect(getReplyDraft('b')?.selected).toEqual(['Yes']);

    setReplyDraft('a', { text: '   ', selected: null, staged: false });
    expect(getReplyDraft('a')).toBeUndefined();
    setReplyDraft('b', { text: '', selected: [], staged: false });
    expect(getReplyDraft('b')).toBeUndefined();
  });

  it('keeps an emptied draft while it is still staged on the item', () => {
    setReplyDraft('a', { text: '', selected: null, staged: true });
    expect(getReplyDraft('a')).toEqual({ text: '', selected: null, staged: true });
    clearReplyDraft('a');
    expect(getReplyDraft('a')).toBeUndefined();
  });

  it('treats text and choices as the content of a draft', () => {
    expect(isEmptyDraft({ text: ' ', selected: null })).toBe(true);
    expect(isEmptyDraft({ text: '', selected: [] })).toBe(true);
    expect(isEmptyDraft({ text: 'x', selected: null })).toBe(false);
    expect(isEmptyDraft({ text: '', selected: ['Yes'] })).toBe(false);
  });

  it('survives a reload and ignores a damaged store', async () => {
    setReplyDraft('a', { text: 'saved', selected: ['No'], staged: true });
    vi.resetModules();
    const reloaded = await import('../replyDrafts');
    expect(reloaded.getReplyDraft('a')).toEqual({ text: 'saved', selected: ['No'], staged: true });

    localStorage.setItem('basil.pensieve.replyDrafts', '{not json');
    vi.resetModules();
    const damaged = await import('../replyDrafts');
    expect(damaged.getReplyDraft('a')).toBeUndefined();
  });
});
