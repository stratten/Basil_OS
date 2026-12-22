import { agentStore } from './agentStore';
import { requestFollowUpLineAdded } from './followUpPrefillStore';
import { submitFollowUpTurn } from '../app/agents/submitFollowUpTurn';
import { userInteractionsFromTimeline } from '../components/interaction/userInteractions';

/** A note meant for a run, as it was sent. */
export interface NoteForRun {
  /** The note as sent to Basil, which is also how it reads in the conversation. */
  text: string;
  referencePaths: string[];
  /** The model the run was using, so the follow-up runs on the same one. */
  modelId?: string;
  /** The reader pressed a button to send exactly this, such as submitting checklist decisions, so it is sent as a follow-up even when the task ended in failure or was stopped. Without it a note typed while the run worked goes back into the follow-up box in that case, because the reader never asked for a new turn. */
  explicit?: boolean;
  /** The checklist items whose decisions this note carries. */
  decisionItemIds?: string[];
}

interface SentNote {
  note: NoteForRun;
  /** The task the note was sent to. The conversation is keyed by its root. */
  rootId: string;
  agentTaskId: string;
}

// Notes that Basil accepted for a running task and has not reported reading yet, by note id. They are watched until the run settles them.
const sentNotes = new Map<string, SentNote>();
// Notes that missed their run, by conversation, waiting for the task to finish so that they can go out as a follow-up.
const lateNotes = new Map<string, Array<{ id: string; note: NoteForRun; agentTaskId: string }>>();
let unsubscribe: (() => void) | null = null;
let nextHeldNoteId = 1;

/** A note that is waiting for its task to finish so that it can go out as a follow-up, as the queued list shows it. */
export interface HeldNote {
  id: string;
  text: string;
  attachmentCount: number;
}

const NO_HELD_NOTES: readonly HeldNote[] = [];
// What the queued list reads. Each conversation's array is replaced, never changed in place, so a reader can tell that nothing changed by comparing references.
const heldSnapshots = new Map<string, readonly HeldNote[]>();
const heldListeners = new Set<() => void>();

function publishHeldNotes(rootId: string): void {
  const waiting = lateNotes.get(rootId) ?? [];
  if (waiting.length === 0) heldSnapshots.delete(rootId);
  else heldSnapshots.set(rootId, waiting.map(entry => ({ id: entry.id, text: entry.note.text, attachmentCount: entry.note.referencePaths.length })));
  for (const listener of [...heldListeners]) listener();
}

/** The notes of this conversation that are waiting for the task to finish. */
export function getHeldNotes(rootId: string): readonly HeldNote[] {
  return heldSnapshots.get(rootId) ?? NO_HELD_NOTES;
}

/** Be told when a conversation's waiting notes change. Returns the unsubscribe function. */
export function subscribeHeldNotes(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => { heldListeners.delete(listener); };
}

/** Take a waiting note back. It will not go out as a follow-up. Returns the note, or nothing when it had already gone out. */
export function cancelHeldNote(rootId: string, noteId: string): NoteForRun | undefined {
  const waiting = lateNotes.get(rootId);
  const entry = waiting?.find(candidate => candidate.id === noteId);
  if (!waiting || !entry) return undefined;
  const remaining = waiting.filter(candidate => candidate !== entry);
  if (remaining.length === 0) lateNotes.delete(rootId);
  else lateNotes.set(rootId, remaining);
  publishHeldNotes(rootId);
  return entry.note;
}

/** The reader took this note back before the run read it, so nothing is left to watch for. */
export function forgetSentNote(noteId: string): void {
  sentNotes.delete(noteId);
}

function joinNotes(notes: NoteForRun[]): string {
  return notes.map(note => note.text).join('\n\n');
}

function deliverLateNotes(rootId: string): void {
  const waiting = lateNotes.get(rootId);
  if (!waiting || waiting.length === 0) return;
  const agent = agentStore.getAgent(rootId);
  // Wait until the task has finished: a follow-up started earlier would not see the run's final answer.
  if (agent && !agent.isCanceled && agent.status !== 'completed' && agent.status !== 'failed') return;
  lateNotes.delete(rootId);
  publishHeldNotes(rootId);
  const stopped = !agent || agent.isCanceled || agent.status === 'failed';
  // A task that was stopped, ended in failure, or is gone is not continued on the user's behalf for a note typed while it worked: the words go back into the follow-up box to be sent, or not, from there. What the reader submitted with a button, such as decisions, was asked for, so it is sent, as long as the conversation is still there to continue.
  const sending = stopped ? waiting.filter(entry => entry.note.explicit && agent) : waiting;
  if (stopped) {
    for (const entry of waiting) {
      if (!sending.includes(entry)) requestFollowUpLineAdded(rootId, entry.note.text);
    }
  }
  if (sending.length === 0) return;
  const notes = sending.map(entry => entry.note);
  const text = joinNotes(notes);
  submitFollowUpTurn({
    content: text,
    displayPromptMarkdown: text,
    referencePaths: [...new Set(notes.flatMap(note => note.referencePaths))],
    rootId,
    agentTaskId: sending[sending.length - 1].agentTaskId,
    modelId: notes[notes.length - 1].modelId,
  });
}

function settleSentNotes(): void {
  for (const [noteId, sent] of [...sentNotes]) {
    const agent = agentStore.getAgent(sent.rootId);
    if (!agent) continue;
    const entry = userInteractionsFromTimeline(agent.executionTimeline).find(
      interaction => interaction.kind === 'guidance' && interaction.id === noteId,
    );
    if (!entry || entry.status === 'waiting') continue;
    sentNotes.delete(noteId);
    // Read at its next step: nothing more to do. Not delivered because the run finished first: it goes out as a follow-up.
    if (entry.status === 'canceled') holdNoteForFollowUp(sent.rootId, sent.agentTaskId, sent.note);
  }
}

function react(): void {
  settleSentNotes();
  for (const rootId of [...lateNotes.keys()]) deliverLateNotes(rootId);
  if (sentNotes.size === 0 && lateNotes.size === 0 && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
}

function watchTheStore(): void {
  if (!unsubscribe) unsubscribe = agentStore.subscribe(react);
}

/** Basil accepted this note for a running task. If the run ends without reading it, the note goes out as a follow-up. */
export function trackSentNote(noteId: string, rootId: string, agentTaskId: string, note: NoteForRun): void {
  sentNotes.set(noteId, { note, rootId, agentTaskId });
  watchTheStore();
}

/** This note missed its run. It goes out as a follow-up on the same conversation as soon as the task has finished. */
export function holdNoteForFollowUp(rootId: string, agentTaskId: string, note: NoteForRun): void {
  const waiting = lateNotes.get(rootId) ?? [];
  lateNotes.set(rootId, [...waiting, { id: `held_${nextHeldNoteId++}`, note, agentTaskId }]);
  publishHeldNotes(rootId);
  watchTheStore();
  deliverLateNotes(rootId);
}

/** Test seam: forget every watched and waiting note. */
export function resetLateNotes(): void {
  sentNotes.clear();
  const roots = [...lateNotes.keys()];
  lateNotes.clear();
  for (const rootId of roots) publishHeldNotes(rootId);
  unsubscribe?.();
  unsubscribe = null;
}
