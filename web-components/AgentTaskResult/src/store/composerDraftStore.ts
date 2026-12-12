/** Which draft an entry is. Both boxes of a conversation, the one shown while a run is working and the one shown once it has finished, read and write the single `'follow-up'` draft, so feedback staged during a run is waiting when the run ends. `'note'` is the draft the first box used to keep apart; it is read only to carry an old one over, and nothing writes it. */
export type ComposerDraftKind = 'follow-up' | 'note';

export const COMPOSER_DRAFT_KINDS: readonly ComposerDraftKind[] = ['follow-up', 'note'];

/** What the reader has typed into a task's box and not yet sent. */
export interface ComposerDraft {
  /** The editor's own markup, so bold, lists and code blocks come back as they were typed. Empty when only attachments are held. */
  html: string;
  referencePaths: string[];
}

/** Where drafts are kept beyond this page. The backend stores them on the chain's root task, which is what lets a detached window, a closed window, and a relaunch all show what was typed. */
export interface ComposerDraftPersistence {
  load(taskKey: string): Promise<Partial<Record<ComposerDraftKind, ComposerDraft>>>;
  /** Resolves 'gone' when the task no longer exists or refuses the draft for good, so it is not retried. Rejects on any failure that may pass, such as the backend being down. */
  save(kind: ComposerDraftKind, taskKey: string, draft: ComposerDraft): Promise<'saved' | 'gone'>;
}

/** Typing is saved this long after the last keystroke, so a burst of typing is one write. */
export const COMPOSER_DRAFT_SAVE_DELAY_MS = 600;
/** A save that failed is tried again this long afterwards. */
export const COMPOSER_DRAFT_RETRY_DELAY_MS = 5000;
const MAX_SAVE_ATTEMPTS = 20;

/** This page's own copy. A box unmounts whenever its task is switched away from or a prompt takes its place, so the copy lives here and not in the box. With persistence configured it is a cache of what the backend holds. */
const draftsByTask = new Map<string, ComposerDraft>();

function entryKey(kind: ComposerDraftKind, taskKey: string): string {
  return `${kind}:${taskKey}`;
}

function sameDraft(left: ComposerDraft | undefined, right: ComposerDraft | undefined): boolean {
  const a = left ?? { html: '', referencePaths: [] };
  const b = right ?? { html: '', referencePaths: [] };
  return a.html === b.html
    && a.referencePaths.length === b.referencePaths.length
    && a.referencePaths.every((path, index) => path === b.referencePaths[index]);
}

// --- Persistence ---------------------------------------------------------

interface ChangedEntry {
  kind: ComposerDraftKind;
  taskKey: string;
}

let persistence: ComposerDraftPersistence | null = null;
/** Entries this page has changed. For these the page is the authority, so an older copy arriving from the backend must not replace them. That is what keeps a draft the reader just sent from coming back. */
const changedHere = new Set<string>();
/** Entries whose latest value has not been saved yet. */
const unsaved = new Map<string, ChangedEntry>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Set<string>();
const failedAttempts = new Map<string, number>();
const loading = new Map<string, Promise<void>>();

type DraftHydratedListener = (kind: ComposerDraftKind, taskKey: string) => void;
const hydratedListeners = new Set<DraftHydratedListener>();

function scheduleSave(key: string, delayMs: number): void {
  const existing = saveTimers.get(key);
  if (existing) clearTimeout(existing);
  saveTimers.set(key, setTimeout(() => {
    saveTimers.delete(key);
    void save(key);
  }, delayMs));
}

async function save(key: string): Promise<void> {
  const entry = unsaved.get(key);
  const adapter = persistence;
  if (!entry || !adapter || saving.has(key)) return;
  saving.add(key);
  unsaved.delete(key);
  const draft = draftsByTask.get(key) ?? { html: '', referencePaths: [] };
  try {
    await adapter.save(entry.kind, entry.taskKey, { html: draft.html, referencePaths: [...draft.referencePaths] });
    failedAttempts.delete(key);
  } catch {
    saving.delete(key);
    const attempts = (failedAttempts.get(key) ?? 0) + 1;
    failedAttempts.set(key, attempts);
    if (!unsaved.has(key)) unsaved.set(key, entry);
    if (attempts < MAX_SAVE_ATTEMPTS) scheduleSave(key, COMPOSER_DRAFT_RETRY_DELAY_MS);
    return;
  }
  saving.delete(key);
  // Typing that arrived while this save was out goes next, so the backend always ends on the latest text.
  if (unsaved.has(key)) scheduleSave(key, 0);
}

function markChanged(kind: ComposerDraftKind, taskKey: string, immediately: boolean): void {
  const key = entryKey(kind, taskKey);
  changedHere.add(key);
  if (!persistence) return;
  unsaved.set(key, { kind, taskKey });
  scheduleSave(key, immediately ? 0 : COMPOSER_DRAFT_SAVE_DELAY_MS);
}

/** Save every change that is still waiting for its delay, right now. Called when the page is hidden or closed, so the last few keystrokes are not lost. */
export function flushComposerDrafts(): void {
  for (const key of [...unsaved.keys()]) {
    const timer = saveTimers.get(key);
    if (timer) clearTimeout(timer);
    saveTimers.delete(key);
    void save(key);
  }
}

let flushListenersInstalled = false;

function installFlushListeners(): void {
  if (flushListenersInstalled || typeof window === 'undefined') return;
  flushListenersInstalled = true;
  window.addEventListener('pagehide', flushComposerDrafts);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushComposerDrafts();
  });
}

/** Keep drafts beyond this page, or stop doing so with `null`. Called once at startup; until then drafts live only in this page. */
export function configureComposerDraftPersistence(adapter: ComposerDraftPersistence | null): void {
  persistence = adapter;
  if (adapter) installFlushListeners();
}

/** Be told when a draft arrives from the backend, so a box that is already showing and still empty can take it. Returns the unsubscribe function. */
export function subscribeComposerDraftHydrated(listener: DraftHydratedListener): () => void {
  hydratedListeners.add(listener);
  return () => { hydratedListeners.delete(listener); };
}

/**
 * A chain used to keep a separate `'note'` draft for the box shown while a run was working, which no box reads any more: both boxes now share the chain's `'follow-up'` draft. A note saved that way is moved into the shared draft when the shared draft is empty, so nothing the reader typed is lost, and is then removed from the backend so it cannot come back later as a ghost. When the shared draft already has content the old note is only removed, because the shared draft is the newer of the two.
 */
function retireLegacyNoteDraft(taskKey: string, saved: Partial<Record<ComposerDraftKind, ComposerDraft>>): void {
  const legacy = saved.note;
  if (!legacy) return;
  const noteKey = entryKey('note', taskKey);
  const sharedKey = entryKey('follow-up', taskKey);
  const sharedIsEmpty = !saved['follow-up'] && !draftsByTask.has(sharedKey) && !changedHere.has(sharedKey);
  const hasContent = legacy.html !== '' || legacy.referencePaths.length > 0;
  if (sharedIsEmpty && hasContent) {
    draftsByTask.set(sharedKey, { html: legacy.html, referencePaths: [...legacy.referencePaths] });
    markChanged('follow-up', taskKey, true);
    // The loop in the caller skips entries this page has changed, so a box that is already showing is told here.
    for (const listener of [...hydratedListeners]) listener('follow-up', taskKey);
  }
  // Saved empty, which removes it on the backend. The entry is never written again, so this runs once per stored note.
  draftsByTask.delete(noteKey);
  markChanged('note', taskKey, true);
}

/** Fetch the chain's saved drafts and adopt each one this page has not changed itself. Safe to call every time a box appears: a draft this page has typed, sent, or discarded is never replaced by an older saved copy. */
export function hydrateComposerDrafts(taskKey: string): Promise<void> {
  const adapter = persistence;
  if (!adapter) return Promise.resolve();
  const running = loading.get(taskKey);
  if (running) return running;
  const run = adapter.load(taskKey)
    .then(saved => {
      retireLegacyNoteDraft(taskKey, saved);
      for (const kind of COMPOSER_DRAFT_KINDS) {
        const key = entryKey(kind, taskKey);
        const incoming = saved[kind];
        if (!incoming || changedHere.has(key) || sameDraft(draftsByTask.get(key), incoming)) continue;
        draftsByTask.set(key, { html: incoming.html, referencePaths: [...incoming.referencePaths] });
        for (const listener of [...hydratedListeners]) listener(kind, taskKey);
      }
    })
    .catch(() => undefined)
    .finally(() => { loading.delete(taskKey); });
  loading.set(taskKey, run);
  return run;
}

// --- The page's own drafts -----------------------------------------------

function store(kind: ComposerDraftKind, taskKey: string, draft: ComposerDraft): void {
  const key = entryKey(kind, taskKey);
  const empty = draft.html === '' && draft.referencePaths.length === 0;
  const previous = draftsByTask.get(key);
  // A box writes its current content when it appears, which for a box that has not been filled yet is the empty draft. That is not a change, and treating it as one would wipe the saved draft before it has been read.
  if (sameDraft(previous, empty ? undefined : draft)) return;
  if (empty) draftsByTask.delete(key);
  else draftsByTask.set(key, draft);
  markChanged(kind, taskKey, false);
}

/** The unsent draft for this task's box, or nothing when there is none. The result is a copy, so changing it does not change what is stored. */
export function loadComposerDraft(kind: ComposerDraftKind, taskKey: string): ComposerDraft | undefined {
  const draft = draftsByTask.get(entryKey(kind, taskKey));
  return draft ? { html: draft.html, referencePaths: [...draft.referencePaths] } : undefined;
}

/** Keep the box's current markup. `hasText` is false for an editor that only holds empty markup such as a lone line break, which is not a draft. */
export function rememberComposerHtml(kind: ComposerDraftKind, taskKey: string, html: string, hasText: boolean): void {
  const existing = draftsByTask.get(entryKey(kind, taskKey));
  store(kind, taskKey, { html: hasText ? html : '', referencePaths: existing?.referencePaths ?? [] });
}

/** Keep the files attached to the box. */
export function rememberComposerReferences(kind: ComposerDraftKind, taskKey: string, referencePaths: readonly string[]): void {
  const existing = draftsByTask.get(entryKey(kind, taskKey));
  store(kind, taskKey, { html: existing?.html ?? '', referencePaths: [...referencePaths] });
}

/** Drop the draft once it has been sent or the reader has emptied the box. */
export function forgetComposerDraft(kind: ComposerDraftKind, taskKey: string): void {
  draftsByTask.delete(entryKey(kind, taskKey));
  // Saved at once: a draft that was just sent must not be waiting out a delay while the page closes.
  markChanged(kind, taskKey, true);
}

type DraftDiscardListener = (kind: ComposerDraftKind, taskKey: string) => void;

const discardListeners = new Set<DraftDiscardListener>();

/** Drop a draft because something other than the box itself made it obsolete, such as a follow-up sent by voice, and tell any box that is still showing it to empty itself. Dropping it silently would leave a mounted box displaying text that is no longer stored, which then reappears on the next keystroke. */
export function discardComposerDraft(kind: ComposerDraftKind, taskKey: string): void {
  const had = draftsByTask.delete(entryKey(kind, taskKey));
  // A draft this page never saw can still be saved on the backend, so the discard always reaches it.
  if (had || persistence) markChanged(kind, taskKey, true);
  for (const listener of [...discardListeners]) listener(kind, taskKey);
}

/** Be told when a draft is discarded from outside its box. Returns the unsubscribe function. */
export function subscribeComposerDraftDiscarded(listener: DraftDiscardListener): () => void {
  discardListeners.add(listener);
  return () => { discardListeners.delete(listener); };
}

/** Carry a draft to a new key when the same chain starts to be identified differently, so it neither stays behind nor comes back later as a ghost. */
export function moveComposerDraft(kind: ComposerDraftKind, fromTaskKey: string, toTaskKey: string): void {
  if (fromTaskKey === toTaskKey) return;
  const draft = draftsByTask.get(entryKey(kind, fromTaskKey));
  if (!draft) return;
  draftsByTask.delete(entryKey(kind, fromTaskKey));
  draftsByTask.set(entryKey(kind, toTaskKey), draft);
  markChanged(kind, fromTaskKey, true);
  markChanged(kind, toTaskKey, false);
}

/** Test seam: forget every stored draft and everything the persistence layer was tracking. */
export function resetComposerDrafts(): void {
  draftsByTask.clear();
  for (const timer of saveTimers.values()) clearTimeout(timer);
  saveTimers.clear();
  unsaved.clear();
  saving.clear();
  failedAttempts.clear();
  changedHere.clear();
  loading.clear();
  hydratedListeners.clear();
  persistence = null;
}
