import { useEffect, useRef, useState, type ReactNode } from 'react';
import AnimatedBubble from '../../../../shared/bubble/AnimatedBubble';
import CaptureProgressRing from '../../../../shared/bubble/CaptureProgressRing';
import EndOfSpeechRing from '../../../../shared/bubble/EndOfSpeechRing';
import { WindowControlButton } from '@shared/windowChrome/WindowControlButton';
import { WindowMoveHandle } from '@shared/windowChrome/WindowMoveHandle';
import paprikaIcon from '../../assets/paprika-icon.png';
import { BASIL_TEAM } from '../../copy/teamIdentity';
import { closeWidget, minimizeWidget } from '../../services/bridge';
import type { BubbleMode } from '../../types';
import { normalizeProgressStepText } from '../result/progressStepText';
import { PauseAction } from '../../../../shared/windowChrome/PauseAction';
import { StopAction } from '../../../../shared/windowChrome/StopAction';
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm';
import { TaskRemovalActions } from './TaskRemovalActions';
import { useNativeHeaderPointer } from './useNativeHeaderPointer';
import { plainMarkdownText } from '../../../../shared/text/plainMarkdownText';
import { useCaptureMeter } from '../../store/captureMeterStore';
import { useHeaderDragGeometry } from '../../app/sizing/headerDragGeometry';

/** Archive and Delete for the open task. Pass it only for a task that is not running; a running task has Pause and Stop in this place. */
export interface TaskRemovalControls {
  /** The open task, so a half-answered delete question never carries over to another task. */
  taskId: string;
  onArchive: () => void;
  onDelete: () => void;
  /** An archive or a delete is in flight. */
  busy: boolean;
  /** Why the last archive or delete did not happen, or null. */
  error: string | null;
  onDismissError: () => void;
}

interface Props {
  isProcessing: boolean;
  isCapturing: boolean;
  bubbleMode: BubbleMode;
  baseColor: string;
  accentColor: string;
  showCancelStop?: boolean;
  hideWindowControls?: boolean;
  embedded?: boolean;
  taskTitle?: string;
  isCanceling?: boolean;
  onCancelRunning?: () => void;
  /** What the pause control offers: pause while the task runs, resume while it is paused. Omit it while neither applies and the control is not drawn. */
  runPauseState?: 'running' | 'paused';
  /** A pause was accepted and takes effect after the current step. */
  isPausing?: boolean;
  onPauseRunning?: () => void;
  onResumeRunning?: () => void;
  removal?: TaskRemovalControls;
  canCollapse?: boolean;
  /** Whether the window is pinned to the desktop it is on. An unpinned window follows the person across every desktop. Pass it together with `onToggleWindowPinned` from a window that can be pinned; the pin button is drawn only then, and never in an embedded copy. */
  isWindowPinned?: boolean;
  onToggleWindowPinned?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  collapsedTaskTitle?: string;
  collapsedStatusText?: string;
  /** Task title kept under the window title while expanded, for windows that have no sidebar to say which task they show (a detached task window). */
  expandedTaskTitle?: string;
  isAwaitingInput?: boolean;
  /** The task is paused by the user or by a lost model connection. A pause is not a request for input, so the bubble shows it in neutral gray instead of the amber that means "your turn". Work in progress, a recording, or a real request for input still take precedence. */
  isPaused?: boolean;
  /** Seconds left in the end-of-speech countdown of a voice capture, or 0 when none is running. While it is above zero a ring around the bubble drains to show when the request will be taken. */
  endOfSpeechSecondsRemaining?: number;
  /** The capture just ended because the person finished speaking, and the new turn is not registered yet. The bubble shows the processing state with a full ring instead of falling back to the resting color. */
  handingOff?: boolean;
}

/** The ring sits just outside the 44px bubble, so the bubble's own size and position do not change. */
const BUBBLE_RING_SIZE = 52;
const BUBBLE_RING_OFFSET = -(BUBBLE_RING_SIZE - 44) / 2;

/** Places a ring just outside the bubble without moving it. The ring component positions its own SVG inside this box. */
function BubbleRing({ testId, className, children }: { testId: string; className?: string; children: ReactNode }) {
  return (
    <span
      className={`header-bubble-ring${className ? ` ${className}` : ''}`}
      data-testid={testId}
      style={{ left: BUBBLE_RING_OFFSET, top: BUBBLE_RING_OFFSET, width: BUBBLE_RING_SIZE, height: BUBBLE_RING_SIZE }}
    >
      {children}
    </span>
  );
}

export default function Header({
  isProcessing,
  isCapturing,
  bubbleMode,
  // baseColor / accentColor are kept on the Props interface for source
  // compatibility with existing callers (App.tsx still supplies them) but
  // are intentionally unconsumed now: every bubble state resolves to a
  // CSS variable below. Aliased to underscore-prefixed names so
  // tsconfig's `noUnusedParameters` is satisfied without changing the
  // public prop shape.
  baseColor: _baseColor,
  accentColor: _accentColor,
  showCancelStop = false,
  hideWindowControls = false,
  embedded = false,
  taskTitle,
  isCanceling = false,
  onCancelRunning,
  runPauseState,
  isPausing = false,
  onPauseRunning,
  onResumeRunning,
  removal,
  canCollapse = false,
  isWindowPinned,
  onToggleWindowPinned,
  isCollapsed = false,
  onToggleCollapse,
  collapsedTaskTitle,
  collapsedStatusText,
  expandedTaskTitle,
  isAwaitingInput = false,
  isPaused = false,
  endOfSpeechSecondsRemaining = 0,
  handingOff = false,
}: Props) {
  const audioLevel = useCaptureMeter();
  // A hand-off is the moment between the end of the recording and the new turn showing as running, so it reads as processing and never outranks a live recording.
  const showsProcessing = isProcessing || (handingOff && !isCapturing);
  const showEndOfSpeechRing = isCapturing && endOfSpeechSecondsRemaining > 0;
  const headerRef = useRef<HTMLDivElement>(null);
  const pointerOverHeader = useNativeHeaderPointer(headerRef);
  const hasStopAction = showCancelStop && Boolean(onCancelRunning);
  const showPauseAction = hasStopAction && runPauseState !== undefined && Boolean(onPauseRunning) && Boolean(onResumeRunning);
  const hasRemovalActions = !hasStopAction && Boolean(removal);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const removalTaskId = removal?.taskId;
  useEffect(() => setConfirmingDelete(false), [removalTaskId]);
  useHeaderDragGeometry(headerRef, {
    enabled: !embedded,
    isCollapsed,
    layoutKey: `${hasStopAction}:${showPauseAction}:${hasRemovalActions}`,
  });
  const removalActions = hasRemovalActions && removal ? (
    <TaskRemovalActions
      busy={removal.busy}
      onArchive={removal.onArchive}
      onDelete={() => setConfirmingDelete(true)}
    />
  ) : null;
  // The delete question and a failure to archive or delete take the title's place, so they sit where the person is already looking.
  const removalNotice = hasRemovalActions && removal ? (
    confirmingDelete ? (
      <InlineDeleteConfirm
        className="header-removal-confirm"
        label="Delete this task and its follow-ups?"
        ariaLabel="Delete task"
        busy={removal.busy}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => {
          setConfirmingDelete(false);
          removal.onDelete();
        }}
      />
    ) : removal.error ? (
      <span className="header-removal-error" role="alert">
        {removal.error}
        <button type="button" className="header-removal-error__close" aria-label="Dismiss message" onClick={removal.onDismissError}>×</button>
      </span>
    ) : null
  ) : null;
  const effectiveMode: BubbleMode = isCapturing
    ? 'audioResponsive'
    : isAwaitingInput || showsProcessing
      ? 'processing'
      : bubbleMode;

  // Pull state colors from CSS variables so they stay in sync with the
  // centralized AestheticSystem palette:
  //   - red for recording
  //   - yellow for user input requests
  //   - gray for a paused task (never yellow: a pause is not waiting on the user)
  //   - Royal Purple for processing
  //   - ready green for the non-capturing/non-processing resting state
  // The variables are defined in theme.css and overridden by App.tsx when
  // the Swift host pushes a new theme payload (only --recording-* and
  // --processing-* are forwarded; --ready-* is fixed and lives in CSS).
  //
  // The `baseColor` / `accentColor` props are retained for source
  // compatibility with callers but are no longer consumed here; every
  // branch now resolves to a CSS variable so the three bubble states stay
  // semantically aligned across React and native surfaces.
  const effectiveBase = isCapturing
    ? 'var(--recording-base)'
    : isAwaitingInput
      ? 'var(--warning-base)'
      : showsProcessing
      ? 'var(--processing-base)'
      : isPaused
      ? 'var(--text-tertiary)'
      : 'var(--ready-base)';

  const effectiveAccent = isCapturing
    ? 'var(--recording-accent)'
    : isAwaitingInput
      ? '#FFFFFF'
      : showsProcessing
      ? 'var(--processing-accent)'
      : isPaused
      ? '#FFFFFF'
      : 'var(--ready-accent)';
  const effectiveTitle = isCapturing
    ? 'Recording: your microphone is open'
    : isAwaitingInput
      ? 'Needs your input'
      : showsProcessing
        ? 'Working on it'
        : isPaused
          ? 'Paused'
          : 'Ready';
  // Deepen every processing-mode accent toward its semantic base color so purple and amber retain their hue; this stays in JS because WebKit does not resolve color-mix through the getComputedStyle probe.
  const accentDeepenTowardBase = effectiveMode === 'processing' ? 0.55 : 0;
  const normalizedCollapsedStatus = isCollapsed && collapsedStatusText?.trim()
    ? normalizeProgressStepText(collapsedStatusText).trim()
    : null;
  const normalizedCollapsedTaskTitle = isCollapsed
    ? plainMarkdownText(collapsedTaskTitle) || null
    : null;
  const normalizedExpandedTaskTitle = !isCollapsed
    ? plainMarkdownText(expandedTaskTitle) || null
    : null;
  const embeddedTaskTitle = plainMarkdownText(taskTitle);
  if (embedded) {
    return (
      <div className="embedded-task-toolbar">
        {removalNotice ?? <span className="embedded-task-toolbar-title">{embeddedTaskTitle || BASIL_TEAM.agentTask.displayName}</span>}
        {removalActions && !removalNotice ? <div className="header-run-actions header-run-actions--embedded">{removalActions}</div> : null}
        {showCancelStop && onCancelRunning ? (
          <StopAction
            className="agent-task-stop-action"
            isStopping={isCanceling}
            onStop={onCancelRunning}
            title="Stop the running request"
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className={`widget-header window-move-host${pointerOverHeader ? ' is-pointer-over' : ''}`} ref={headerRef}>
      <WindowMoveHandle />
      <div className="header-left">
        <div className="header-controls" data-agent-task-header-controls>
          {!hideWindowControls && (
            <>
              <WindowControlButton kind="close" label="Close" className="header-btn" onClick={closeWidget} />
              <WindowControlButton kind="minimize" label="Minimize" className="header-btn" onClick={minimizeWidget} />
            </>
          )}
          {canCollapse && onToggleCollapse && (
            <WindowControlButton
              kind="collapse"
              label={isCollapsed ? 'Expand results' : 'Collapse results'}
              className="header-btn"
              collapsed={isCollapsed}
              onClick={onToggleCollapse}
            />
          )}
          {!hideWindowControls && onToggleWindowPinned && isWindowPinned !== undefined && (
            <WindowControlButton
              kind="pin"
              label={isWindowPinned ? 'Unpin from this desktop' : 'Pin to this desktop'}
              className="header-btn"
              pressed={isWindowPinned}
              onClick={onToggleWindowPinned}
            />
          )}
          <img className="header-team-icon" src={paprikaIcon} alt="" aria-hidden="true" />
        </div>
        <div className="header-identity" data-agent-task-header-identity>
          {removalNotice ?? (
            <>
              <span className="header-title">{BASIL_TEAM.agentTask.displayName}</span>
              {normalizedCollapsedTaskTitle && (
                <span className="header-collapsed-task-title">{normalizedCollapsedTaskTitle}</span>
              )}
              {normalizedExpandedTaskTitle && (
                <span className="header-task-title" title={normalizedExpandedTaskTitle}>{normalizedExpandedTaskTitle}</span>
              )}
              {normalizedCollapsedStatus && (
                <span className="header-collapsed-status">{normalizedCollapsedStatus}</span>
              )}
            </>
          )}
        </div>
      </div>
      <div
        className={`header-right${hasStopAction ? ' has-stop-action' : ''}${showPauseAction ? ' has-pause-action' : ''}${hasRemovalActions ? ' has-removal-actions' : ''}${isCanceling ? ' is-stopping' : ''}`}
        data-agent-task-header-bubble
      >
        {hasStopAction && onCancelRunning && (
          <div className="header-run-actions">
            {showPauseAction && runPauseState && onPauseRunning && onResumeRunning && (
              <PauseAction
                state={runPauseState}
                isPending={isPausing}
                onPause={onPauseRunning}
                onResume={onResumeRunning}
              />
            )}
            <StopAction
              variant="icon"
              className="agent-task-stop-action"
              isStopping={isCanceling}
              onStop={onCancelRunning}
              title="Stop the running request"
            />
          </div>
        )}
        {removalActions && (
          <div className="header-run-actions">{removalActions}</div>
        )}
        <div className="header-bubble">
          <AnimatedBubble
            size={44}
            mode={effectiveMode}
            title={effectiveTitle}
            baseColor={effectiveBase}
            accentColor={effectiveAccent}
            accentDeepen={accentDeepenTowardBase}
            audioLevel={audioLevel}
          />
          {showEndOfSpeechRing ? (
            <BubbleRing testId="header-end-of-speech-ring">
              <EndOfSpeechRing size={BUBBLE_RING_SIZE} secondsRemaining={endOfSpeechSecondsRemaining} />
            </BubbleRing>
          ) : handingOff && !isCapturing ? (
            <BubbleRing testId="header-handoff-ring" className="header-bubble-ring--handoff">
              <CaptureProgressRing size={BUBBLE_RING_SIZE} progress={1} color="#7C3AED" strokeWidth={3} />
            </BubbleRing>
          ) : null}
        </div>
      </div>
    </div>
  );
}
