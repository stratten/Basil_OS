import { describe, expect, it } from 'vitest';
import {
  checklistActorLabel,
  checklistAge,
  checklistSortDirectionLabel,
  checklistCounterLabel,
  checklistCounterText,
  checklistEventSummary,
  checklistItemAriaLabel,
  checklistPillTone,
  prioritizeChecklistItems,
  sortChecklistItems,
  safeChecklistRefUrl,
} from './checklistPresentation';
import { makeChecklistItem } from './checklistTestData';

const counts = (overrides: Partial<{ done: number; total: number; waitingUser: number; decisionsOpen: number; closed: boolean }> = {}) => ({ done: 2, total: 5, waitingUser: 0, decisionsOpen: 0, closed: false, ...overrides });

describe('checklist presentation', () => {
  it('reads the counter as done over total', () => {
    expect(checklistCounterText(counts())).toBe('2/5');
    expect(checklistCounterLabel(counts())).toBe('Checklist, 2 of 5 done');
    expect(checklistCounterLabel(counts({ waitingUser: 2 }))).toBe('Checklist, 2 of 5 done, 2 need your input');
    expect(checklistCounterLabel(counts({ closed: true }))).toBe('Checklist, 2 of 5 done, tracking stopped');
  });

  it('picks the amber tone for a wait on the reader, the complete tone when all done, and neutral otherwise', () => {
    expect(checklistPillTone(counts({ waitingUser: 1 }))).toBe('attention');
    expect(checklistPillTone(counts({ done: 5 }))).toBe('complete');
    expect(checklistPillTone(counts({ done: 0, total: 0 }))).toBe('neutral');
    expect(checklistPillTone(counts())).toBe('neutral');
  });

  it('orders open items by what the reader needs first, then done, then dropped, and leaves archived out', () => {
    const items = [
      makeChecklistItem({ id: 'dropped', status: 'dropped' }),
      makeChecklistItem({ id: 'done', status: 'done' }),
      makeChecklistItem({ id: 'external', status: 'waiting_external' }),
      makeChecklistItem({ id: 'pending', status: 'pending', sort_order: 5 }),
      makeChecklistItem({ id: 'pending-first', status: 'pending', sort_order: 1 }),
      makeChecklistItem({ id: 'progress', status: 'in_progress' }),
      makeChecklistItem({ id: 'you', status: 'waiting_user' }),
      makeChecklistItem({ id: 'archived', status: 'waiting_user', archived_at: '2026-11-03 10:00:00' }),
    ];

    expect(prioritizeChecklistItems(items).map(item => item.id)).toEqual(['you', 'progress', 'pending-first', 'pending', 'external', 'done', 'dropped']);
  });

  it('describes an item for a screen reader with its state, what it waits on, and whether it is required', () => {
    const item = makeChecklistItem({ title: 'Choose a time', status: 'waiting_user', waiting_on: 'Your calendar', required: true });
    expect(checklistItemAriaLabel(item)).toBe('Choose a time, needs your input: Your calendar, required');
    expect(checklistItemAriaLabel(makeChecklistItem({ title: 'Plain', status: 'pending', waiting_on: 'stale text' }))).toBe('Plain, to do');
  });

  it('turns logged status names into the labels the reader sees', () => {
    expect(checklistEventSummary('status', 'pending to waiting_user: needs a time')).toBe('Changed status: to do to needs your input: needs a time');
    expect(checklistEventSummary('added', 'Book a GP visit')).toBe('Added: Book a GP visit');
    expect(checklistEventSummary('unheard_of_kind', '')).toBe('unheard of kind');
  });

  it('names who acted', () => {
    expect(checklistActorLabel('user')).toBe('You');
    expect(checklistActorLabel('agent')).toBe('Basil');
    expect(checklistActorLabel('system')).toBe('system');
  });

  it('links only http and https references', () => {
    const ref = (open_url: string | null) => ({ id: 'r', item_id: 'i', role: 'primary', ref_kind: 'k', source_system: 's', source_scope: '', external_id: 'e', label: 'l', open_url, added_by: null, last_known_status: null, last_known_at: null });
    expect(safeChecklistRefUrl(ref('https://example.com/a?b=1'))).toBe('https://example.com/a?b=1');
    expect(safeChecklistRefUrl(ref('http://example.com'))).toBe('http://example.com/');
    expect(safeChecklistRefUrl(ref('javascript:alert(1)'))).toBeNull();
    expect(safeChecklistRefUrl(ref('file:///etc/passwd'))).toBeNull();
    expect(safeChecklistRefUrl(ref('not a url'))).toBeNull();
    expect(safeChecklistRefUrl(ref(null))).toBeNull();
  });

  describe('sortChecklistItems', () => {
    const items = [
      makeChecklistItem({ id: 'b', title: 'beta', created_at: '2026-11-02 09:00:00', updated_at: '2026-11-05 09:00:00' }),
      makeChecklistItem({ id: 'a', title: 'Alpha', created_at: '2026-11-03 09:00:00', updated_at: '2026-11-04 09:00:00' }),
      makeChecklistItem({ id: 'c', title: 'Step 10', created_at: '2026-11-01 09:00:00', updated_at: '2026-11-06 09:00:00' }),
      makeChecklistItem({ id: 'd', title: 'Step 2', created_at: '2026-11-01 09:00:00', updated_at: '2026-11-03 09:00:00' }),
    ];
    const ids = (sorted: ReturnType<typeof sortChecklistItems>) => sorted.map(item => item.id);

    it('keeps the given order for the default column and never changes the input', () => {
      const given = [...items];
      expect(ids(sortChecklistItems(items, { column: 'default', direction: 'desc' }))).toEqual(['b', 'a', 'c', 'd']);
      expect(items).toEqual(given);
    });

    it('orders by when each item was created, in either direction, with ties kept in the list order', () => {
      expect(ids(sortChecklistItems(items, { column: 'created_at', direction: 'desc' }))).toEqual(['a', 'b', 'c', 'd']);
      expect(ids(sortChecklistItems(items, { column: 'created_at', direction: 'asc' }))).toEqual(['c', 'd', 'b', 'a']);
    });

    it('orders by when each item was last updated', () => {
      expect(ids(sortChecklistItems(items, { column: 'updated_at', direction: 'desc' }))).toEqual(['c', 'b', 'a', 'd']);
      expect(ids(sortChecklistItems(items, { column: 'updated_at', direction: 'asc' }))).toEqual(['d', 'a', 'b', 'c']);
    });

    it('orders titles alphabetically without regard to case and with numbers in numeric order', () => {
      expect(ids(sortChecklistItems(items, { column: 'title', direction: 'asc' }))).toEqual(['a', 'b', 'd', 'c']);
      expect(ids(sortChecklistItems(items, { column: 'title', direction: 'desc' }))).toEqual(['c', 'd', 'b', 'a']);
    });

    it('treats a date it cannot read as the oldest instead of failing', () => {
      const odd = [makeChecklistItem({ id: 'ok' }), makeChecklistItem({ id: 'blank', created_at: '' })];
      expect(ids(sortChecklistItems(odd, { column: 'created_at', direction: 'desc' }))).toEqual(['ok', 'blank']);
      expect(ids(sortChecklistItems(odd, { column: 'created_at', direction: 'asc' }))).toEqual(['blank', 'ok']);
    });
  });

  it('words the sort direction for dates and for titles', () => {
    expect(checklistSortDirectionLabel('created_at', 'desc')).toBe('Newest first');
    expect(checklistSortDirectionLabel('updated_at', 'asc')).toBe('Oldest first');
    expect(checklistSortDirectionLabel('title', 'asc')).toBe('A to Z');
    expect(checklistSortDirectionLabel('title', 'desc')).toBe('Z to A');
  });

  it('says how long ago a backend timestamp was, and nothing for one it cannot read or one in the future', () => {
    const now = Date.parse('2026-11-10T12:00:00Z');
    expect(checklistAge('2026-11-10 11:59:30', now)).toBe('just now');
    expect(checklistAge('2026-11-10 11:15:00', now)).toBe('45 min ago');
    expect(checklistAge('2026-11-10 09:00:00', now)).toBe('3 hr ago');
    expect(checklistAge('2026-11-09 12:00:00', now)).toBe('1 day ago');
    expect(checklistAge('2026-10-01 12:00:00', now)).toBe('40 days ago');
    expect(checklistAge('2025-11-10 12:00:00', now)).toBe('12 months ago');
    expect(checklistAge('2026-11-11 12:00:00', now)).toBeNull();
    expect(checklistAge('', now)).toBeNull();
    expect(checklistAge('not a date', now)).toBeNull();
  });
});
