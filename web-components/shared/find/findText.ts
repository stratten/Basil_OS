export const FIND_MATCH_HIGHLIGHT = 'find-match';
export const FIND_CURRENT_HIGHLIGHT = 'find-current';
export const MAX_FIND_RANGES = 2000;
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT']);

interface HighlightLike {
  priority: number;
}

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

type HighlightConstructor = new (...ranges: Range[]) => HighlightLike;

function highlightSupport(): { registry: HighlightRegistry; Highlight: HighlightConstructor } | null {
  if (typeof CSS === 'undefined') return null;
  const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightConstructor }).Highlight;
  return registry && typeof Highlight === 'function' ? { registry, Highlight } : null;
}

/** The text actually searched for: trimmed and lower-cased. An empty result means "no search". */
export function normalizeFindQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** One Range per case-insensitive occurrence of the query inside the rendered text of the container, in document order. Text in form fields, scripts, hidden elements and anything marked `data-find-ignore` is skipped. */
export function collectFindRanges(container: HTMLElement, query: string): Range[] {
  const needle = normalizeFindQuery(query);
  if (!needle) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || SKIPPED_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest('[data-find-ignore], [hidden]')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node && ranges.length < MAX_FIND_RANGES; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    const lowered = text.toLowerCase();
    // A character whose lower-case form has a different length would shift every later offset in the node, so such a node is not searched.
    if (lowered.length !== text.length) continue;
    let from = lowered.indexOf(needle);
    while (from !== -1 && ranges.length < MAX_FIND_RANGES) {
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, from + needle.length);
      ranges.push(range);
      from = lowered.indexOf(needle, from + needle.length);
    }
  }
  return ranges;
}

/** Paints every match with the `find-match` highlight and the current one with `find-current`. Does nothing where the CSS Custom Highlight API is missing: the count and the scrolling still work, only the painting is skipped. */
export function applyFindHighlights(ranges: readonly Range[], currentIndex: number): void {
  const support = highlightSupport();
  if (!support) return;
  if (ranges.length === 0) {
    clearFindHighlights();
    return;
  }
  support.registry.set(FIND_MATCH_HIGHLIGHT, new support.Highlight(...ranges));
  const current = ranges[currentIndex];
  if (!current) {
    support.registry.delete(FIND_CURRENT_HIGHLIGHT);
    return;
  }
  const currentHighlight = new support.Highlight(current);
  currentHighlight.priority = 1;
  support.registry.set(FIND_CURRENT_HIGHLIGHT, currentHighlight);
}

export function clearFindHighlights(): void {
  const support = highlightSupport();
  if (!support) return;
  support.registry.delete(FIND_MATCH_HIGHLIGHT);
  support.registry.delete(FIND_CURRENT_HIGHLIGHT);
}

export function scrollRangeIntoView(range: Range): void {
  const element = range.startContainer.parentElement;
  if (element && typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}
