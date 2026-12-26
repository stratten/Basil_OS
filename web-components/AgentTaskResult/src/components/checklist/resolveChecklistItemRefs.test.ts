// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import type { ChecklistItemIndex, ChecklistItemRef } from '../../store/checklistStore';
import { resolveChecklistItemRefs, resolveChecklistItemRefsInText } from './resolveChecklistItemRefs';

const FULL_ID = 'd398759e-1111-2222-3333-444444444444';

function indexOf(...refs: Array<[string, Partial<ChecklistItemRef>]>): ChecklistItemIndex {
  return new Map(refs.map(([key, ref]) => [key, {
    rootId: 'root-1',
    itemId: `${key}-1111-2222-3333-444444444444`,
    title: 'Confirm the venue',
    status: 'waiting_user',
    ...ref,
  }]));
}

function parse(html: string): HTMLElement {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return holder;
}

describe('resolveChecklistItemRefs', () => {
  it('replaces a known short id in prose with a chip carrying the title and the owning chain', () => {
    const out = parse(resolveChecklistItemRefs('<p>Checklist item d398759e now has a question.</p>', indexOf(['d398759e', { itemId: FULL_ID }])));

    const chip = out.querySelector<HTMLElement>('.checklist-item-ref');
    expect(chip?.textContent).toBe('Confirm the venue');
    expect(chip?.dataset.rootId).toBe('root-1');
    expect(chip?.dataset.itemId).toBe(FULL_ID);
    expect(out.textContent).toBe('Checklist item Confirm the venue now has a question.');
  });

  it('resolves every known id in a list, matching case-insensitively, and leaves the surrounding text alone', () => {
    const index = indexOf(['5269edb9', { title: 'Approve open changes' }], ['779162a1', { title: 'Review pricing draft' }]);
    const out = parse(resolveChecklistItemRefs('<ul><li>5269EDB9: REQ-2026-1207</li><li>779162a1: Mariam draft</li></ul>', index));

    expect(Array.from(out.querySelectorAll('.checklist-item-ref')).map(chip => chip.textContent)).toEqual(['Approve open changes', 'Review pricing draft']);
    expect(out.textContent).toBe('Approve open changes: REQ-2026-1207Review pricing draft: Mariam draft');
  });

  it('resolves a full id only when it is that item\'s own id', () => {
    const index = indexOf(['d398759e', { itemId: FULL_ID }]);

    expect(parse(resolveChecklistItemRefs(`<p>${FULL_ID}</p>`, index)).querySelector('.checklist-item-ref')).not.toBeNull();
    const other = 'd398759e-aaaa-bbbb-cccc-dddddddddddd';
    expect(resolveChecklistItemRefs(`<p>${other}</p>`, index)).toBe(`<p>${other}</p>`);
  });

  it('replaces an inline code span that holds only an id, and leaves other code and code blocks alone', () => {
    const index = indexOf(['d398759e', {}]);
    const out = parse(resolveChecklistItemRefs('<p><code>d398759e</code> and <code>run d398759e now</code></p><pre><code>d398759e</code></pre>', index));

    expect(out.querySelectorAll('.checklist-item-ref')).toHaveLength(1);
    expect(out.querySelectorAll('code')).toHaveLength(2);
    expect(out.querySelector('pre code')?.textContent).toBe('d398759e');
  });

  it('never touches an unknown id, a link, or html when the index is empty', () => {
    const html = '<p>deadbeef and <a href="https://example.com/d398759e">d398759e</a></p>';

    expect(resolveChecklistItemRefs(html, indexOf(['d398759e', {}])).includes('deadbeef')).toBe(true);
    expect(parse(resolveChecklistItemRefs(html, indexOf(['d398759e', {}]))).querySelector('a .checklist-item-ref')).toBeNull();
    expect(resolveChecklistItemRefs(html, new Map())).toBe(html);
  });

  it('writes a title as text, so markup in a title cannot become html', () => {
    const out = parse(resolveChecklistItemRefs('<p>d398759e</p>', indexOf(['d398759e', { title: '<img src=x onerror=alert(1)>' }])));

    expect(out.querySelector('img')).toBeNull();
    expect(out.querySelector('.checklist-item-ref')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('resolveChecklistItemRefs with the item prefix', () => {
  it('resolves a prefixed id of a known item to its title chip, and accepts the bare and prefixed forms alike', () => {
    const out = parse(resolveChecklistItemRefs('<p>item-d398759e and d398759e</p>', indexOf(['d398759e', { itemId: FULL_ID }])));

    expect(Array.from(out.querySelectorAll('button.checklist-item-ref')).map(chip => chip.textContent)).toEqual(['Confirm the venue', 'Confirm the venue']);
    expect(out.textContent).toBe('Confirm the venue and Confirm the venue');
  });

  it('shows a prefixed id no loaded item owns as a titled, non-clickable missing chip, even when nothing is loaded', () => {
    const out = parse(resolveChecklistItemRefs('<p>Waiting on item-deadbeef to finish.</p>', new Map()));

    const chip = out.querySelector<HTMLElement>('.checklist-item-ref--missing');
    expect(chip?.tagName).toBe('SPAN');
    expect(chip?.textContent).toBe('item-deadbeef');
    expect(chip?.title).toBe('This checklist item may have been deleted or moved.');
    expect(chip?.dataset.rootId).toBeUndefined();
    expect(out.querySelector('button')).toBeNull();
  });

  it('leaves a bare unknown hexadecimal string alone, so a commit hash or a color is never flagged', () => {
    const html = '<p>commit deadbeef and #cafebabe</p>';

    expect(resolveChecklistItemRefs(html, indexOf(['d398759e', {}]))).toBe(html);
  });

  it('flags a prefixed id inside an inline code span, but not inside a code block or a link', () => {
    const out = parse(resolveChecklistItemRefs('<p><code>item-deadbeef</code></p><pre><code>item-deadbeef</code></pre><p><a href="#x">item-deadbeef</a></p>', new Map()));

    expect(out.querySelectorAll('.checklist-item-ref--missing')).toHaveLength(1);
    expect(out.querySelector('pre code')?.textContent).toBe('item-deadbeef');
  });

  it('does not treat a longer hexadecimal run after the prefix as an item id', () => {
    const html = '<p>item-deadbeefcafe</p>';

    expect(resolveChecklistItemRefs(html, new Map())).toBe(html);
  });
});

describe('resolveChecklistItemRefsInText', () => {
  it('shows a known id as its title, cuts a long title with an ellipsis, and leaves unknown ids alone', () => {
    const index = indexOf(['90d4c589', { title: 'Sign off four production items' }], ['18e7e5dc', { title: 'Short one' }]);

    expect(resolveChecklistItemRefsInText('Close 90d4c589 and 18e7e5dc', index)).toBe('Close Sign off four productio… and Short one');
    expect(resolveChecklistItemRefsInText('Close 90d4c589 and deadbeef', index, 100)).toBe('Close Sign off four production items and deadbeef');
    expect(resolveChecklistItemRefsInText('Draft a reply', index)).toBe('Draft a reply');
    expect(resolveChecklistItemRefsInText('Close 90d4c589', new Map())).toBe('Close 90d4c589');
  });
});
