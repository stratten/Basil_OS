import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import * as api from '../../services/api';
import ReasoningModelPicker from '../../../../shared/inputs/ReasoningModelPicker';
import TaskAutoApproveToggle from '../../../../shared/inputs/TaskAutoApproveToggle';
import TaskIndependenceSelect from '../../../../shared/inputs/TaskIndependenceSelect';
import { useTaskAutoApprove } from '../../store/taskAutoApproveStore';
import { useTaskIndependence } from '../../store/taskIndependenceStore';
import StandingRulesPill from '../rules/StandingRulesPill';
import { pickFiles } from '../../services/bridge';
import type { CheckpointData } from '../../types';
import { answerQuestionWithNote } from '../interaction/answerWithNote';
import { decisionsMessageSummary } from '../interaction/decisionsMessage';
import { useFilesPickedHandler } from '../../services/useFilesPickedHandler';
import { useAgentTaskPastedImages } from '../../services/useAgentTaskPastedImages';
import { PastedImageError } from '../../../../shared/attachments/usePastedImageAttach';
import { editorHtmlToDisplayMarkdown } from '../request/requestMarkdown';
import FollowUpReferences from './FollowUpReferences';
import RichTextComposer from '../../../../shared/text/RichTextComposer';
import AttachmentDropZone from '../../../../shared/attachments/AttachmentDropZone';
import CollapsiblePresence from '../../../../shared/disclosure/CollapsiblePresence';
import CollapsibleRegion from '../../../../shared/disclosure/CollapsibleRegion';
import { useListReorderAnimation } from '../../../../shared/motion/useListReorderAnimation';
import { PauseCircleIcon, StopCircleIcon } from '../../../../shared/windowChrome/CircleControlIcons';
import ExecutionDisclosureChevron from '../../../../shared/disclosure/ExecutionDisclosureChevron';
import { foldFollowUpComposerForRun, useFollowUpComposerCollapsed } from '../../store/followUpComposerViewStore';
import { chainKeyOf } from '../../store/chainKey';
import { sendNoteToRun } from '../../app/agents/sendNoteToRun';
import {
  cancelWaitingNote,
  dropDeliveredNotes,
  refreshQueuedNotes,
  useNoteLimits,
  useWaitingNotes,
  type WaitingNote,
} from '../../store/queuedNotesStore';
import {
  forgetComposerDraft,
  loadComposerDraft,
  moveComposerDraft,
  rememberComposerHtml,
  rememberComposerReferences,
  subscribeComposerDraftDiscarded,
  type ComposerDraft,
} from '../../store/composerDraftStore';
import { useComposerDraftHydration } from '../../store/useComposerDraftHydration';

const MAX_ATTACHMENTS = 20;
const COLLAPSED_DRAFT_PREVIEW_CHARS = 80;

interface Props {
  turnTaskId: string;
  /** The chain this turn belongs to. The fold state is kept per chain, shared with the follow-up box that replaces this one when the run finishes, so a folded box stays folded. Falls back to the turn when absent. */
  rootTaskId?: string;
  /** `awaiting` is a run parked on a question: nothing is running to pause or read a note, so what is typed answers the question in `awaitingCheckpoint`. */
  mode: 'running' | 'paused' | 'awaiting';
  /** The question a run in `awaiting` mode is waiting on. */
  awaitingCheckpoint?: CheckpointData;
  deliveredNoteIds: ReadonlySet<string>;
  /** The run paused because Basil lost its connection to the model, not because you paused it. */
  connectionLost?: boolean;
  /** Ends the running task, the same action as the Stop button in the window header. Stop appears next to Pause only when this is given. */
  onCancelRunning?: () => void;
  /** A stop has been requested and is taking effect. */
  isCanceling?: boolean;
}

/** Said when a note is longer than the model for this run can take. */
function tooLongText(length: number, maximum: number): string {
  return `This note is about ${length.toLocaleString('en-US')} characters, and this run's model can take about ${maximum.toLocaleString('en-US')} in one note. Shorten it, or attach the text as a file.`;
}

function plainError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : '';
  return message.replace(/\s*\(\d{3}\)$/, '').trim() || fallback;
}

function readNote(editor: HTMLDivElement | null): string {
  if (!editor) return '';
  const plain = editor.innerText.trim();
  if (!plain) return '';
  return editorHtmlToDisplayMarkdown(editor).trim() || plain;
}

function AttachGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 7.5l-6.3 6.3a3.5 3.5 0 0 1-5-5l6.3-6.3a2.3 2.3 0 0 1 3.3 3.3L6.5 12a1.2 1.2 0 0 1-1.7-1.7l5.8-5.8" />
    </svg>
  );
}

function ResumeGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M4.5 2.6v10.8a.6.6 0 0 0 .92.5l8.4-5.4a.6.6 0 0 0 0-1L5.42 2.1a.6.6 0 0 0-.92.5Z" />
    </svg>
  );
}

/** The regular rich follow-up box, wired to steer a run that is still working or to resume one that is paused. */
export default function RunControlComposer({ turnTaskId, rootTaskId, mode, awaitingCheckpoint, deliveredNoteIds, connectionLost = false, onCancelRunning, isCanceling = false }: Props) {
  const editorRef = useRef<HTMLDivElement>(null);
  const draftKey = chainKeyOf({ rootTaskId, agentTaskId: turnTaskId });
  const autoApprove = useTaskAutoApprove(draftKey);
  const independence = useTaskIndependence(draftKey);
  const [folded, setFolded] = useFollowUpComposerCollapsed(draftKey);
  // Only a running box folds. Paused, the box carries the Resume control and the note for resuming, so it always opens.
  const collapsed = folded && mode === 'running';
  const bodyId = useId();
  const barRef = useRef<HTMLButtonElement>(null);
  const queuedRef = useRef<HTMLUListElement>(null);
  const wasFoldedRef = useRef(folded);
  const [draft, setDraft] = useState('');
  const [cancelingNoteId, setCancelingNoteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pauseRequested, setPauseRequested] = useState(false);
  const [resumeRequested, setResumeRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An unsent note comes back with the box. It unmounts when an approval or checkpoint prompt takes its place and when its task is switched away from, and a fresh one starts empty. The text and attachments are the conversation's one draft, shared with the follow-up box that takes this box's place when the run finishes, so what is staged during a run is waiting there.
  const [referencePaths, setReferencePaths] = useState<string[]>(
    () => loadComposerDraft('follow-up', draftKey)?.referencePaths ?? [],
  );
  const [switching, setSwitching] = useState(false);
  const [switchModelId, setSwitchModelId] = useState<string | undefined>(undefined);
  const [models, setModels] = useState<api.ReasoningModel[]>([]);

  useEffect(() => {
    setPauseRequested(false);
    setResumeRequested(false);
    setError(null);
    setSwitching(false);
    setSwitchModelId(undefined);
  }, [mode, turnTaskId, connectionLost]);

  // Continuing with another model is an explicit choice, so the list is only fetched once the user asks for it.
  useEffect(() => {
    if (!switching || models.length > 0) return undefined;
    let canceled = false;
    api.getReasoningModels()
      .then(data => {
        if (!canceled) setModels(data.models);
      })
      .catch(() => {
        if (!canceled) setError('Basil could not load the list of models.');
      });
    return () => {
      canceled = true;
    };
  }, [switching, models.length]);

  useFilesPickedHandler((paths) => {
    setReferencePaths(previous => [...new Set([...previous, ...paths])].slice(0, MAX_ATTACHMENTS));
  });
  const pastedImages = useAgentTaskPastedImages();

  // A run that starts folds the box so the working surface gets the room. It happens once per turn, and the fold is the run's, not the reader's: it must not take focus, and the box opens again when the run finishes.
  const foldedByRunRef = useRef(false);
  useEffect(() => {
    if (mode !== 'running') return;
    if (foldFollowUpComposerForRun(draftKey, turnTaskId)) foldedByRunRef.current = true;
  }, [mode, draftKey, turnTaskId]);

  // Follows the reader's own fold and unfold only. A run pausing unfolds the box by itself and must not pull focus into it. The fold control sits inside the region that just became inert, so focus moves to the bar that replaces it.
  useEffect(() => {
    if (wasFoldedRef.current === folded) return;
    const foldedByRun = foldedByRunRef.current;
    foldedByRunRef.current = false;
    if (wasFoldedRef.current && !folded) editorRef.current?.focus();
    if (!wasFoldedRef.current && folded && mode === 'running' && !foldedByRun) barRef.current?.focus();
    wasFoldedRef.current = folded;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folded]);

  // Put the saved text back before the first paint.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    const saved = loadComposerDraft('follow-up', draftKey);
    if (!editor || !saved?.html) return;
    editor.innerHTML = saved.html;
    setDraft((editor.innerText ?? editor.textContent ?? '').trim());
    // Mount only: later key changes are handled by the move below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The same chain can start to be identified differently while the box stays open. The draft goes with it instead of staying behind under the old key.
  const draftKeyRef = useRef(draftKey);
  useEffect(() => {
    if (draftKeyRef.current === draftKey) return;
    moveComposerDraft('follow-up', draftKeyRef.current, draftKey);
    draftKeyRef.current = draftKey;
  }, [draftKey]);

  // A follow-up sent some other way, such as by voice, answers whatever was staged here. The store drops the shared draft; a box that stays mounted through that must empty itself too, or it would show the old text and save it again on the next keystroke.
  useEffect(() => subscribeComposerDraftDiscarded((kind, taskKey) => {
    if (kind !== 'follow-up' || taskKey !== draftKey) return;
    if (editorRef.current) editorRef.current.innerHTML = '';
    setDraft('');
    setReferencePaths([]);
  }), [draftKey]);

  // The saved note can arrive after the box is showing, for example in a window opened after it was typed in another. An empty box takes it. A box the reader has already typed into keeps what is there.
  useComposerDraftHydration('follow-up', draftKey, useCallback((saved: ComposerDraft) => {
    const editor = editorRef.current;
    if (!editor) return;
    if (saved.html && (editor.innerText ?? editor.textContent ?? '').trim() === '') {
      editor.innerHTML = saved.html;
      setDraft((editor.innerText ?? editor.textContent ?? '').trim());
    }
    setReferencePaths(previous => (previous.length === 0 ? [...saved.referencePaths] : previous));
  }, []));

  useEffect(() => {
    rememberComposerReferences('follow-up', draftKey, referencePaths);
  }, [referencePaths, draftKey]);

  const rememberDraftHtml = useCallback((html: string) => {
    const editor = editorRef.current;
    const hasText = (editor?.innerText ?? editor?.textContent ?? '').trim() !== '';
    rememberComposerHtml('follow-up', draftKey, html, hasText);
  }, [draftKey]);

  // The queue belongs to the run, not to this box: the box unmounts when its task is switched away from or a prompt takes its place, and the notes are still waiting. The backend keeps them, so they are read from there each time the box appears, and a note the run has read drops off as soon as the run's own events say so.
  const waitingNotes = useWaitingNotes(turnTaskId, draftKey);
  useListReorderAnimation(queuedRef, waitingNotes.map(pending => pending.id));
  useEffect(() => {
    void refreshQueuedNotes(turnTaskId);
  }, [turnTaskId]);
  useEffect(() => {
    dropDeliveredNotes(turnTaskId, deliveredNoteIds);
    if (deliveredNoteIds.size > 0) void refreshQueuedNotes(turnTaskId);
  }, [turnTaskId, deliveredNoteIds]);
  const hasNote = draft.trim().length > 0;
  const noteLimits = useNoteLimits(turnTaskId);
  const noteIsLong = draft.length > noteLimits.warn && draft.length <= noteLimits.max;

  const clearEditor = () => {
    if (editorRef.current) editorRef.current.innerHTML = '';
    forgetComposerDraft('follow-up', draftKey);
    setDraft('');
    setReferencePaths([]);
  };

  const sendNote = async () => {
    const note = readNote(editorRef.current);
    if (!note || busy) return;
    if (note.length > noteLimits.max) {
      setError(tooLongText(note.length, noteLimits.max));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === 'awaiting') {
        if (!awaitingCheckpoint) throw new Error('Basil has no question open to answer.');
        await answerQuestionWithNote(turnTaskId, awaitingCheckpoint, note);
        clearEditor();
        return;
      }
      await sendNoteToRun({ text: note, referencePaths, rootId: draftKey, turnTaskId });
      clearEditor();
    } catch (sendError) {
      setError(plainError(sendError, 'Basil could not take your note.'));
    } finally {
      setBusy(false);
    }
  };

  const cancelNote = async (waiting: WaitingNote) => {
    if (cancelingNoteId) return;
    setCancelingNoteId(waiting.id);
    setError(null);
    try {
      const outcome = await cancelWaitingNote(turnTaskId, draftKey, waiting);
      if (outcome.status === 'already_read') {
        setError('Basil had already read that note, so it could not be taken back.');
      } else if (outcome.status === 'failed') {
        setError(outcome.message);
      } else {
        // The text goes back into the box, when the box is empty, so taking a note back never costs what was written.
        const editor = editorRef.current;
        if (editor && (editor.innerText ?? editor.textContent ?? '').trim() === '') {
          editor.textContent = outcome.text;
          editor.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    } finally {
      setCancelingNoteId(null);
    }
  };

  const pause = async () => {
    if (busy || pauseRequested) return;
    setBusy(true);
    setError(null);
    try {
      await api.pauseSession(turnTaskId);
      setPauseRequested(true);
    } catch (pauseError) {
      setError(plainError(pauseError, 'Basil could not pause.'));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    if (busy || resumeRequested) return;
    const note = readNote(editorRef.current);
    if (note.length > noteLimits.max) {
      setError(tooLongText(note.length, noteLimits.max));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const modelId = connectionLost && switching ? switchModelId : undefined;
      if (modelId) await api.resumeSession(turnTaskId, note || undefined, referencePaths, modelId);
      else await api.resumeSession(turnTaskId, note || undefined, referencePaths);
      setResumeRequested(true);
      clearEditor();
    } catch (resumeError) {
      setError(plainError(resumeError, 'Basil could not resume.'));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (mode === 'paused') void resume();
    else void sendNote();
  };

  const isPaused = mode === 'paused';
  const isAwaiting = mode === 'awaiting';
  const needsModelChoice = connectionLost && switching && !switchModelId;
  const resumeTitle = needsModelChoice
    ? 'Choose a model to continue with'
    : hasNote || referencePaths.length > 0 ? 'Resume with your note (⌘↩)' : 'Resume (⌘↩)';
  const pausedPlaceholder = connectionLost
    ? 'Basil lost its connection. Your progress is saved. Add a note if you like, then resume…'
    : 'Paused. Add a note if you like, then resume…';
  const attachDisabled = busy || resumeRequested || referencePaths.length >= MAX_ATTACHMENTS;
  const draftPreview = draft.trim().replace(/\s+/g, ' ');
  const draftPreviewText = draftPreview.length > COLLAPSED_DRAFT_PREVIEW_CHARS
    ? `${draftPreview.slice(0, COLLAPSED_DRAFT_PREVIEW_CHARS)}...`
    : draftPreview;

  // The same control lives in the box's bottom row and, folded, under the bar, so a run can always be paused.
  const pauseButton = (
    <button
      type="button"
      className={`text-followup-action-btn run-control-pause${pauseRequested ? ' is-pending' : ''}`}
      onClick={() => void pause()}
      disabled={pauseRequested || busy}
      title={pauseRequested ? 'Pausing after this step' : 'Pause after the current step'}
      aria-label={pauseRequested ? 'Pausing after this step' : 'Pause'}
    >
      <PauseCircleIcon />
    </button>
  );
  // Stop sits immediately left of Pause. It is the same action as the header's Stop, so a run can be ended from the bottom without scrolling back up.
  const stopButton = onCancelRunning ? (
    <button
      type="button"
      className="text-followup-action-btn run-control-stop"
      onClick={onCancelRunning}
      disabled={isCanceling}
      title="Stop the running request"
      aria-label={isCanceling ? 'Stopping' : 'Stop'}
    >
      <StopCircleIcon />
    </button>
  ) : null;
  // Beside where the follow-up box keeps its model picker, and under the bar when the box is folded, because a run held up by an approval card is exactly when someone reaches for it.
  // The folded body stays mounted, so two switches exist at once. Both read the same store, and a switch that drew the question while hidden would put a second popover where the open box keeps its switch, and cancel the visible one the moment it was clicked. Only the switch the user can see may ask.
  const renderAutoApproveToggle = (visible: boolean) => (
    <TaskAutoApproveToggle
      enabled={autoApprove.enabled}
      pending={autoApprove.pending}
      error={autoApprove.error}
      onChange={autoApprove.setEnabled}
      confirmation={visible ? autoApprove.confirmation : null}
      onConfirmationAnswer={autoApprove.answerConfirmation}
    />
  );
  const autoApproveToggle = renderAutoApproveToggle(!collapsed);
  const independenceSelect = (
    <TaskIndependenceSelect
      level={independence.level}
      defaultLevel={independence.defaultLevel}
      pending={independence.pending}
      error={independence.error}
      disabled={!independence.loaded || resumeRequested}
      onChange={independence.setLevel}
    />
  );
  const runControls = (
    <span className="run-control-buttons">
      {stopButton}
      {pauseButton}
    </span>
  );

  return (
    <div className="text-followup-collapsible run-control-collapsible">
      {/* The bar exists only while folded. Open, the box is just the text area and the fold arrow rides in its toolbar. Pause stays under the bar so the run can still be paused. */}
      {collapsed && (
        <>
          <button
            ref={barRef}
            type="button"
            className="text-followup-bar"
            aria-expanded={false}
            aria-controls={bodyId}
            aria-label="Open the note box"
            onClick={() => setFolded(false)}
          >
            <ExecutionDisclosureChevron expanded={false} color="var(--text-primary)" />
            <span className="text-followup-bar-title">Note for Basil</span>
            {waitingNotes.length > 0 && (
              <span className="run-control-bar-queued">{waitingNotes.length === 1 ? '1 note queued' : `${waitingNotes.length} notes queued`}</span>
            )}
            {draftPreviewText !== '' && <span className="text-followup-bar-draft">Draft: {draftPreviewText}</span>}
          </button>
          <div className="run-control-collapsed-actions">{renderAutoApproveToggle(true)}{independenceSelect}{runControls}</div>
        </>
      )}
      <CollapsibleRegion expanded={!collapsed} id={bodyId}>
        <div className="text-followup-collapsible-body">
            <AttachmentDropZone className={`text-followup run-control-composer is-${mode}`} data-run-control-mode={mode} disabled={attachDisabled}>
              <CollapsiblePresence visible={waitingNotes.length > 0}>
                <ul className="run-control-queued" aria-label="Notes waiting for Basil" ref={queuedRef}>
                  {waitingNotes.map(pending => (
                    <li key={pending.id} data-flip-key={pending.id} title={pending.kind === 'held' ? `${pending.text}\n\nWaiting for the task to finish, then sent as a follow-up.` : pending.text}>
                      <span className="run-control-queued-label">Queued</span>
                      <span className="run-control-queued-text">{decisionsMessageSummary(pending.text) ?? pending.text}</span>
                      {pending.attachmentCount > 0 && (
                        <span className="run-control-queued-files">
                          {pending.attachmentCount === 1 ? '1 file' : `${pending.attachmentCount} files`}
                        </span>
                      )}
                      <button
                        type="button"
                        className="run-control-queued-cancel"
                        onClick={() => void cancelNote(pending)}
                        disabled={cancelingNoteId !== null}
                        aria-label={`Cancel queued note: ${decisionsMessageSummary(pending.text) ?? pending.text}`}
                        title="Take this note back so Basil never reads it"
                      >
                        {cancelingNoteId === pending.id ? 'Canceling…' : 'Cancel'}
                      </button>
                    </li>
                  ))}
                </ul>
              </CollapsiblePresence>
              <RichTextComposer
                editorRef={editorRef}
                editorClassName="text-followup-editor"
                editorAriaLabel={isPaused ? 'Note for when Basil resumes' : isAwaiting ? 'Answer to the question Basil asked' : 'Note for Basil'}
                disabled={resumeRequested}
                placeholder={isPaused ? pausedPlaceholder : isAwaiting ? 'Basil asked a question. Type your answer here, or use Stop to end the task…' : 'Send Basil a note while it works…'}
                submitDisabled={isPaused ? busy || resumeRequested || needsModelChoice : busy || !hasNote}
                onDraftChange={setDraft}
                onHtmlChange={rememberDraftHtml}
                onSubmit={submit}
                onPaste={pastedImages.onPaste}
                toolbarEnd={(
                  <>
                    <button
                      type="button"
                      className="text-followup-action-btn"
                      onClick={() => pickFiles()}
                      disabled={attachDisabled}
                      title="Attach files or folders"
                      aria-label="Attach files or folders"
                    >
                      <AttachGlyph />
                    </button>
                    {mode === 'running' && (
                      <button
                        type="button"
                        className="text-followup-action-btn text-followup-collapse-btn"
                        aria-expanded
                        aria-controls={bodyId}
                        onClick={() => setFolded(true)}
                        title="Collapse the note box"
                        aria-label="Collapse the note box"
                      >
                        <ExecutionDisclosureChevron expanded color="currentColor" />
                      </button>
                    )}
                  </>
                )}
                bottomStart={isPaused ? (
                  <>
                    <span className={`run-control-status${connectionLost ? ' run-control-status--connection-lost' : ''}`} role="status">{connectionLost ? 'Connection lost' : 'Paused'}</span>
                    {connectionLost && (
                      <button
                        type="button"
                        className="run-control-switch-toggle"
                        aria-pressed={switching}
                        disabled={busy || resumeRequested}
                        onClick={() => {
                          setSwitching(current => !current);
                          setSwitchModelId(undefined);
                        }}
                      >
                        {switching ? 'Use the same model' : 'Continue with a different model…'}
                      </button>
                    )}
                    {autoApproveToggle}
                    {independenceSelect}
                    <StandingRulesPill rootTaskId={draftKey} disabled={resumeRequested} />
                  </>
                ) : isAwaiting ? (
                  <>
                    <span className="run-control-status" role="status">Waiting for your answer</span>
                    {autoApproveToggle}
                    {independenceSelect}
                    <StandingRulesPill rootTaskId={draftKey} disabled={resumeRequested} />
                  </>
                ) : (
                  <>
                    {autoApproveToggle}
                    {independenceSelect}
                    <StandingRulesPill rootTaskId={draftKey} disabled={resumeRequested} />
                  </>
                )}
                bottomEnd={isPaused ? (connectionLost && switching ? (
                  <ReasoningModelPicker
                    models={models}
                    selectedModelId={switchModelId}
                    disabled={busy || resumeRequested}
                    onModelChange={setSwitchModelId}
                    ariaLabel="Model to continue with"
                    placeholder="Choose model"
                  />
                ) : undefined) : isAwaiting ? undefined : runControls}
                sendReplacement={isPaused ? (
                  <div className="rich-text-composer-send-control">
                    <button
                      type="button"
                      className="rich-text-composer-send-button"
                      onClick={() => void resume()}
                      disabled={busy || resumeRequested || needsModelChoice}
                      title={resumeTitle}
                      aria-label="Resume"
                    >
                      <ResumeGlyph />
                    </button>
                    <span className="rich-text-composer-send-shortcut chats-send-shortcut" title="Command-Return resumes" aria-label="Command-Return resumes">
                      <span>⌘</span>
                      <span>↩</span>
                    </span>
                  </div>
                ) : undefined}
              />
              <FollowUpReferences
                paths={referencePaths}
                onRemove={(index) => setReferencePaths(previous => previous.filter((_, itemIndex) => itemIndex !== index))}
              />
              {connectionLost && switching && (
                <p className="run-control-switch-note">
                  Basil carries your saved progress into a new, more limited run with the model you choose. The model is not
                  swapped inside the interrupted run, and Basil will check the current state before repeating anything.
                </p>
              )}
              {noteIsLong && !error && (
                <p className="run-control-limit" role="status">
                  This note is about {draft.length.toLocaleString('en-US')} characters, a large share of the {noteLimits.max.toLocaleString('en-US')} this run's model can take in one note. Basil keeps it in mind for the rest of the run, so the more room it takes the less is left for Basil's work.
                </p>
              )}
              <PastedImageError message={pastedImages.error} />
              {error && <p className="run-control-error" role="alert">{error}</p>}
            </AttachmentDropZone>
        </div>
      </CollapsibleRegion>
    </div>
  );
}
