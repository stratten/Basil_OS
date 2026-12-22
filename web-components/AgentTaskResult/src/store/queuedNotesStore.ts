import { useMemo, useSyncExternalStore } from 'react';
import * as api from '../services/api';
import { revertChecklistDecisions } from '../services/checklistApi';
import { cancelHeldNote, forgetSentNote, getHeldNotes, subscribeHeldNotes, type HeldNote } from './lateNoteStore';

/** A note the run has not read yet, as the queued list shows it. */
export interface WaitingNote {
  id: string;
  text: string;
  attachmentCount: number;
  /** `queued` is held by the backend for the run's next step. `held` missed its run and is waiting for the task to finish, to go out as a follow-up. */
  kind: 'queued' | 'held';
}

export type CancelNoteOutcome =
  /** The note is taken back. For a held note the text comes with it, so the caller can put it back in the box. */
  | { status: 'canceled'; text: string }
  /** The run read the note before the cancel arrived, so it cannot be taken back. */
  | { status: 'already_read' }
  | { status: 'failed'; message: string };

/** How long a note may be for the model this run uses, as the backend last reported it. */
export interface NoteLimits {
  max: number;
  warn: number;
}

/** Used until the backend has said. It matches what the backend assumes for a run whose model it does not know. */
export const DEFAULT_NOTE_LIMITS: NoteLimits = { max: 22_500, warn: 9_000 };

const NO_NOTES: readonly WaitingNote[] = [];
const limitsByTask = new Map<string, NoteLimits>();

// The backend's queue for each task, as last heard. The backend is the authority: this is only what the page last saw of it.
const queuedByTask = new Map<string, readonly WaitingNote[]>();
// Bumped by this page's own sends and cancels, so an answer to a list request that left before them is not allowed to undo them.
const localChanges = new Map<string, number>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function noteLocalChange(taskId: string): void {
  localChanges.set(taskId, (localChanges.get(taskId) ?? 0) + 1);
}

function setQueued(taskId: string, notes: readonly WaitingNote[]): void {
  if (notes.length === 0) {
    if (!queuedByTask.has(taskId)) return;
    queuedByTask.delete(taskId);
  } else {
    queuedByTask.set(taskId, notes);
  }
  emit();
}

function sameNotes(left: readonly WaitingNote[], right: readonly WaitingNote[]): boolean {
  return left.length === right.length
    && left.every((note, index) => note.id === right[index].id && note.text === right[index].text && note.attachmentCount === right[index].attachmentCount);
}

/** Ask the backend which notes this run has not read yet and show exactly those. Failing quietly is right: the list simply stays as it was. */
export async function refreshQueuedNotes(taskId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const changesBefore = localChanges.get(taskId) ?? 0;
    let response: Awaited<ReturnType<typeof api.getQueuedNotes>>;
    try {
      response = await api.getQueuedNotes(taskId);
    } catch {
      return;
    }
    // This page sent or canceled a note while the request was out, so the answer may predate it. Ask again.
    if ((localChanges.get(taskId) ?? 0) !== changesBefore) continue;
    const known = limitsByTask.get(taskId);
    if (typeof response.max_note_chars === 'number' && typeof response.warn_note_chars === 'number'
      && (known?.max !== response.max_note_chars || known?.warn !== response.warn_note_chars)) {
      limitsByTask.set(taskId, { max: response.max_note_chars, warn: response.warn_note_chars });
      emit();
    }
    const notes: WaitingNote[] = response.notes.map(note => ({
      id: note.message_id,
      text: note.text,
      attachmentCount: note.attachment_count,
      kind: 'queued',
    }));
    if (!sameNotes(queuedByTask.get(taskId) ?? NO_NOTES, notes)) setQueued(taskId, notes);
    return;
  }
}

/** Show a note the backend has just accepted, without waiting for the next list. */
export function addQueuedNote(taskId: string, note: { id: string; text: string; attachmentCount: number }): void {
  noteLocalChange(taskId);
  const existing = queuedByTask.get(taskId) ?? NO_NOTES;
  if (existing.some(candidate => candidate.id === note.id)) return;
  setQueued(taskId, [...existing, { ...note, kind: 'queued' }]);
}

/** Stop showing notes the run has read. The timeline says which ones, and it arrives with the run's own events. */
export function dropDeliveredNotes(taskId: string, deliveredIds: ReadonlySet<string>): void {
  const existing = queuedByTask.get(taskId);
  if (!existing || deliveredIds.size === 0) return;
  const remaining = existing.filter(note => !deliveredIds.has(note.id));
  if (remaining.length !== existing.length) setQueued(taskId, remaining);
}

function failureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return message.replace(/\s*\(\d{3}\)$/, '').trim() || 'Basil could not take that note back.';
}

/** Take a waiting note back so the run never reads it. */
export async function cancelWaitingNote(taskId: string, rootId: string, note: WaitingNote): Promise<CancelNoteOutcome> {
  if (note.kind === 'held') {
    const held = cancelHeldNote(rootId, note.id);
    if (!held) return { status: 'already_read' };
    if (held.decisionItemIds && held.decisionItemIds.length > 0) {
      // The decisions in this note were never received by a run, so they go back to staged instead of staying marked as sent.
      try {
        await revertChecklistDecisions(rootId, held.decisionItemIds);
      } catch {
        return { status: 'failed', message: 'The note is taken back, but its decisions could not be returned to staged. Use Return to staged on each one.' };
      }
    }
    return { status: 'canceled', text: held.text };
  }
  try {
    await api.cancelQueuedNote(taskId, note.id);
  } catch (error) {
    if (error instanceof Error && /\(409\)\s*$/.test(error.message)) {
      void refreshQueuedNotes(taskId);
      return { status: 'already_read' };
    }
    return { status: 'failed', message: failureMessage(error) };
  }
  noteLocalChange(taskId);
  forgetSentNote(note.id);
  setQueued(taskId, (queuedByTask.get(taskId) ?? NO_NOTES).filter(candidate => candidate.id !== note.id));
  return { status: 'canceled', text: note.text };
}

function useQueuedNotes(taskId: string): readonly WaitingNote[] {
  return useSyncExternalStore(subscribe, () => queuedByTask.get(taskId) ?? NO_NOTES, () => NO_NOTES);
}

/** The longest note this run's model can take, and where a note starts to deserve a warning. */
export function useNoteLimits(taskId: string): NoteLimits {
  return useSyncExternalStore(subscribe, () => limitsByTask.get(taskId) ?? DEFAULT_NOTE_LIMITS, () => DEFAULT_NOTE_LIMITS);
}

function useHeldNotes(rootId: string): readonly HeldNote[] {
  return useSyncExternalStore(subscribeHeldNotes, () => getHeldNotes(rootId), () => getHeldNotes(rootId));
}

/** Every note that has been sent for this task and not yet read, oldest first: the backend's queue, then the notes waiting for the task to finish. */
export function useWaitingNotes(taskId: string, rootId: string): readonly WaitingNote[] {
  const queued = useQueuedNotes(taskId);
  const held = useHeldNotes(rootId);
  return useMemo(() => {
    if (queued.length === 0 && held.length === 0) return NO_NOTES;
    return [...queued, ...held.map((note): WaitingNote => ({ ...note, kind: 'held' }))];
  }, [queued, held]);
}

/** Test seam: forget everything this page knew about the backend's queues. */
export function resetQueuedNotes(): void {
  queuedByTask.clear();
  localChanges.clear();
  limitsByTask.clear();
  emit();
}
