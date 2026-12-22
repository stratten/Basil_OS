import { CHECKLIST_SHORT_ID_CHARS, type ChecklistItemIndex, type ChecklistItemRef } from '../../store/checklistStore';

/** CSS class of the chip that stands in for an item id. The renderer's click handler looks for it. */
export const CHECKLIST_ITEM_REF_CLASS = 'checklist-item-ref';

// The shape of an item id as the agent is shown it: the first eight characters of a UUID, or the whole UUID. This only finds candidates in the text; a candidate is replaced only when the index knows it.
const ID_CANDIDATE = new RegExp(`\\b[0-9a-f]{${CHECKLIST_SHORT_ID_CHARS}}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\\b`, 'gi');
const SKIPPED_PARENTS = 'pre, code, a, button';

function lookup(index: ChecklistItemIndex, candidate: string): ChecklistItemRef | undefined {
  const found = index.get(candidate.slice(0, CHECKLIST_SHORT_ID_CHARS).toLowerCase());
  if (!found) return undefined;
  // A full id has to be the item's own id, so another task's id that happens to start the same way is left alone.
  if (candidate.length > CHECKLIST_SHORT_ID_CHARS && found.itemId.toLowerCase() !== candidate.toLowerCase()) return undefined;
  return found;
}

/** The most characters of an item title shown where a single line is all there is room for. */
export const CHECKLIST_REF_TEXT_TITLE_CHARS = 24;

/**
 * Plain-text counterpart of the chip replacement, for places that show one line of text (the suggested follow-up buttons). Each known item id becomes that item's title, cut to a short length with an ellipsis, so the line stays short. Unknown ids are left as they are.
 */
export function resolveChecklistItemRefsInText(text: string, index: ChecklistItemIndex, maxTitleChars = CHECKLIST_REF_TEXT_TITLE_CHARS): string {
  if (!text || index.size === 0) return text;
  return text.replace(ID_CANDIDATE, candidate => {
    const ref = lookup(index, candidate);
    if (!ref) return candidate;
    const title = ref.title.trim();
    if (!title) return candidate;
    return title.length > maxTitleChars ? `${title.slice(0, maxTitleChars - 1).trimEnd()}…` : title;
  });
}

function statusLabel(status: string): string {
  return status.replace(/_/g, ' ');
}

function chipFor(doc: Document, ref: ChecklistItemRef): HTMLElement {
  const chip = doc.createElement('button');
  chip.type = 'button';
  chip.className = CHECKLIST_ITEM_REF_CLASS;
  chip.dataset.rootId = ref.rootId;
  chip.dataset.itemId = ref.itemId;
  chip.title = `Checklist item (${statusLabel(ref.status)}). Open it in the checklist.`;
  chip.textContent = ref.title;
  return chip;
}

/**
 * Shows each checklist item id the agent wrote as that item's title, so a reader can tell which item is meant. Takes sanitized HTML and returns it with known ids replaced by title chips that open the item. Ids inside code blocks, links and buttons are left alone, and an inline code span that holds nothing but an id is replaced whole. An id the index does not know is never touched.
 */
export function resolveChecklistItemRefs(html: string, index: ChecklistItemIndex): string {
  if (!html || index.size === 0) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  const doc = template.content.ownerDocument;
  let changed = false;

  template.content.querySelectorAll(':not(pre) > code').forEach(code => {
    if (code.closest('a, button')) return;
    const ref = lookup(index, (code.textContent || '').trim());
    if (!ref) return;
    code.replaceWith(chipFor(doc, ref));
    changed = true;
  });

  const walker = doc.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (text.parentElement?.closest(SKIPPED_PARENTS)) continue;
    textNodes.push(text);
  }
  for (const text of textNodes) {
    const value = text.data;
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    let replaced = false;
    for (const match of value.matchAll(ID_CANDIDATE)) {
      const ref = lookup(index, match[0]);
      if (!ref) continue;
      const start = match.index ?? 0;
      fragment.append(value.slice(cursor, start), chipFor(doc, ref));
      cursor = start + match[0].length;
      replaced = true;
    }
    if (!replaced) continue;
    fragment.append(value.slice(cursor));
    text.replaceWith(fragment);
    changed = true;
  }

  return changed ? template.innerHTML : html;
}
