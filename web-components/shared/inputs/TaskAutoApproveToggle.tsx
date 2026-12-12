import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './task-auto-approve-toggle.css';
import TaskAutoApproveConfirmPopover from './TaskAutoApproveConfirmPopover';

export const TASK_AUTO_APPROVE_LABEL = 'Auto-approve';

const EXPLANATION_OFF = 'Run every command on this task without asking you first. Blocked commands, connected tools, and actions that grant Basil access still ask.';
const EXPLANATION_ON = 'Every command on this task runs without asking. Click to turn this off.';

interface TaskAutoApproveToggleProps {
  enabled: boolean;
  /** A change is waiting on the user's confirmation or on the backend. */
  pending?: boolean;
  /** Why the last change did not happen. Shown as the control's tooltip and marks it with an error border. */
  error?: string | null;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
  /** The question waiting on the user, drawn in a popover beside the switch while it is set. */
  confirmation?: { title: string; message: string } | null;
  /** The user's answer to the open question: true to turn the switch on, false to cancel. */
  onConfirmationAnswer?: (allow: boolean) => void;
}

/** A per-task switch that lets every command on the task run without asking. Sits beside the model picker. Turning it on has to be confirmed, so `enabled` follows what whoever handles `onChange` reports, not the click. The confirmation question is drawn here, in a popover anchored to the switch, from `confirmation`; while it is open a click on the switch cancels it, as a click anywhere else does. */
export default function TaskAutoApproveToggle({
  enabled,
  pending = false,
  error = null,
  disabled = false,
  onChange,
  confirmation = null,
  onConfirmationAnswer,
}: TaskAutoApproveToggleProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const refocusWhenSettled = useRef(false);
  // More than one switch for the same task can be mounted at once while one note box is handed over to another, or while a box is folded, and each of them reads the same open question. Whether a box is the one the reader can see is not for the box that holds the switch to say: a box on its way out, folded, or hidden has been made inert by whatever region holds it, so a switch draws the question only while it is not inside an inert region.
  const [reachable, setReachable] = useState(false);
  const asking = confirmation !== null && reachable;
  const confirming = asking;
  const className = [
    'task-auto-approve-toggle',
    enabled ? 'is-on' : null,
    pending ? 'is-pending' : null,
    confirming ? 'is-confirming' : null,
    error ? 'has-error' : null,
  ].filter(Boolean).join(' ');

  // The switch is disabled while the backend takes the answer, which drops focus from it. Once it is usable again focus goes back, so the keyboard user is not left without a place, unless they have already moved on to something else.
  useEffect(() => {
    if (pending || !refocusWhenSettled.current) return;
    refocusWhenSettled.current = false;
    if (!document.activeElement || document.activeElement === document.body) buttonRef.current?.focus();
  }, [pending]);

  // Checked after every render, which is when a box's region is made inert or reachable again, and watched while a question is open because a region can change without this switch rendering.
  useLayoutEffect(() => {
    const check = () => setReachable(buttonRef.current !== null && buttonRef.current.closest('[inert]') === null);
    check();
    if (confirmation === null) return undefined;
    const observer = new MutationObserver(check);
    observer.observe(document.body, { attributes: true, attributeFilter: ['inert'], subtree: true });
    return () => observer.disconnect();
  });

  function answer(allow: boolean): void {
    refocusWhenSettled.current = true;
    onConfirmationAnswer?.(allow);
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-busy={pending}
        aria-haspopup="dialog"
        className={className}
        disabled={disabled || (pending && !confirming)}
        title={confirming ? undefined : (error || (enabled ? EXPLANATION_ON : EXPLANATION_OFF))}
        onClick={() => (confirming ? answer(false) : onChange(!enabled))}
      >
        <span className="task-auto-approve-toggle__track" aria-hidden="true" />
        <span className="task-auto-approve-toggle__label">{TASK_AUTO_APPROVE_LABEL}</span>
      </button>
      {confirmation && asking ? (
        <TaskAutoApproveConfirmPopover anchorRef={buttonRef} title={confirmation.title} message={confirmation.message} onAnswer={answer} />
      ) : null}
    </>
  );
}
