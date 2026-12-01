// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyFindHighlights,
  clearFindHighlights,
  collectFindRanges,
  FIND_CURRENT_HIGHLIGHT,
  FIND_MATCH_HIGHLIGHT,
  MAX_FIND_RANGES,
  normalizeFindQuery,
} from './findText';

function build(html: string): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
}

describe('collectFindRanges', () => {
  it('finds every case-insensitive occurrence in document order', () => {
    const ranges = collectFindRanges(build('<p>Lisbon hotels and LISBON flights</p><p>no, lisbon</p>'), 'lisbon');
    expect(ranges.map(range => range.toString())).toEqual(['Lisbon', 'LISBON', 'lisbon']);
  });

  it('skips scripts, form fields, hidden elements and anything marked data-find-ignore', () => {
    const container = build('<script>lisbon()</script><textarea>lisbon</textarea><div hidden>lisbon</div><div data-find-ignore><span>lisbon</span></div><p>lisbon</p>');
    expect(collectFindRanges(container, 'lisbon')).toHaveLength(1);
  });

  it('returns nothing for an empty or blank query', () => {
    expect(collectFindRanges(build('<p>lisbon</p>'), '')).toEqual([]);
    expect(collectFindRanges(build('<p>lisbon</p>'), '   ')).toEqual([]);
  });

  it('treats the query as plain text, not a pattern', () => {
    expect(collectFindRanges(build('<p>a.b*c and axbbc</p>'), '.b*')).toHaveLength(1);
  });

  it('stops at the cap', () => {
    expect(collectFindRanges(build(`<p>${'a '.repeat(MAX_FIND_RANGES + 500)}</p>`), 'a')).toHaveLength(MAX_FIND_RANGES);
  });

  it('does not search a text node whose lower-case form changes length', () => {
    expect(collectFindRanges(build('<p>\u0130 lisbon</p>'), 'lisbon')).toEqual([]);
  });
});

describe('normalizeFindQuery', () => {
  it('trims and lower-cases', () => {
    expect(normalizeFindQuery('  LisBon ')).toBe('lisbon');
  });
});

describe('highlights', () => {
  const registry = new Map<string, unknown>();

  class FakeHighlight {
    priority = 0;
    ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }

  beforeEach(() => {
    registry.clear();
    vi.stubGlobal('CSS', { highlights: { set: (name: string, value: unknown) => registry.set(name, value), delete: (name: string) => registry.delete(name) } });
    vi.stubGlobal('Highlight', FakeHighlight);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('paints all matches and the current one on top of them', () => {
    const ranges = collectFindRanges(build('<p>one one one</p>'), 'one');
    applyFindHighlights(ranges, 1);
    expect((registry.get(FIND_MATCH_HIGHLIGHT) as FakeHighlight).ranges).toHaveLength(3);
    const current = registry.get(FIND_CURRENT_HIGHLIGHT) as FakeHighlight;
    expect(current.ranges).toEqual([ranges[1]]);
    expect(current.priority).toBe(1);
  });

  it('removes both highlights when there are no matches or the search is cleared', () => {
    applyFindHighlights(collectFindRanges(build('<p>one</p>'), 'one'), 0);
    applyFindHighlights([], -1);
    expect(registry.size).toBe(0);
    applyFindHighlights(collectFindRanges(build('<p>one</p>'), 'one'), 0);
    clearFindHighlights();
    expect(registry.size).toBe(0);
  });

  it('does nothing, without throwing, where the highlight API is missing', () => {
    vi.stubGlobal('CSS', {});
    expect(() => applyFindHighlights(collectFindRanges(build('<p>one</p>'), 'one'), 0)).not.toThrow();
    expect(() => clearFindHighlights()).not.toThrow();
  });
});
