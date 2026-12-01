import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import './task-auto-approve-confirm-popover.css';

export const TASK_AUTO_APPROVE_CONFIRM_LABEL = 'Turn on auto-approve';

/** The theme tokens the popover uses. It is drawn in the document body, outside the element a host's theme may be scoped to, so it copies their current values from the switch it belongs to, the way the model picker's menu does. */
const THEME_TOKENS = [
  '--background-primary',
  '--text-primary',
  '--text-secondary',
  '--separator-color',
  '--border-thin',
  '--corner-radius-small',
  '--corner-radius-medium',
  '--font-family-light',
  '--font-family-medium',
  '--font-family-bold',
  '--font-size-callout',
  '--font-size-footnote',
  '--font-size-status-tiny',
  '--notice-base',
  '--error-base',
  '--padding-xs',
  '--padding-s',
  '--padding-m',
] as const;

const GAP = 6;
const EDGE = 4;

function readThemeTokens(source: Element | null): Record<string, string> {
  if (!source) return {};
  const computed = getComputedStyle(source);
  const tokens: Record<string, string> = {};
  for (const name of THEME_TOKENS) {
    const value = computed.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  return tokens;
}

interface TaskAutoApproveConfirmPopoverProps {
  /** The switch the question is about. The popover opens beside it and a click on it is left for the switch to handle. */
  anchorRef: RefObject<HTMLElement | null>;
  title: string;
  /** The question's detail. A blank line starts a new paragraph. */
  message: string;
  /** The user's answer: true to turn auto-approve on, false to cancel. Called once for each way of closing the popover. */
  onAnswer: (allow: boolean) => void;
}

/** The question that turning a task's auto-approve switch on has to ask, drawn beside the switch like the model picker's menu instead of in a separate native window. Cancel is focused first, so pressing Enter right away cannot turn on a standing risk; Escape, a click anywhere else, and Cancel all cancel. */
export default function TaskAutoApproveConfirmPopover({ anchorRef, title, message, onAnswer }: TaskAutoApproveConfirmPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const allowRef = useRef<HTMLButtonElement>(null);
  const answeredRef = useRef(false);
  const titleId = useId();
  const messageId = useId();
  const [position, setPosition] = useState({ left: EDGE, top: EDGE });
  const [theme, setTheme] = useState<Record<string, string>>({});
  const paragraphs = message.split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean);

  function answer(allow: boolean): void {
    if (answeredRef.current) return;
    answeredRef.current = true;
    onAnswer(allow);
  }

  function place(): void {
    const anchor = anchorRef.current?.getBoundingClientRect();
    const popover = popoverRef.current?.getBoundingClientRect();
    if (!anchor || !popover) return;
    const opensDownward = window.innerHeight - anchor.bottom >= popover.height + GAP + EDGE;
    setPosition({
      left: Math.max(EDGE, Math.min(anchor.left, window.innerWidth - popover.width - EDGE)),
      top: opensDownward ? anchor.bottom + GAP : Math.max(EDGE, anchor.top - popover.height - GAP),
    });
  }

  useLayoutEffect(() => {
    setTheme(readThemeTokens(anchorRef.current));
    place();
    // The anchor and the theme are read once, as the popover opens; `place` is rerun by the listeners below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    place();
    // Content or theme changed the popover's size, so it is placed again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, message, theme]);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const cancelOnOutsidePointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      answer(false);
    };
    const reposition = () => place();
    document.addEventListener('mousedown', cancelOnOutsidePointer);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('mousedown', cancelOnOutsidePointer);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      // The page behind may close or collapse on Escape, which is not what the user meant while a question is open.
      event.preventDefault();
      event.stopPropagation();
      answer(false);
      return;
    }
    if (event.key === 'Tab') {
      // Two buttons and nothing else to reach: keep Tab inside them.
      event.preventDefault();
      const next = document.activeElement === cancelRef.current ? allowRef.current : cancelRef.current;
      next?.focus();
    }
  }

  return createPortal(
    <div
      ref={popoverRef}
      className="task-auto-approve-popover"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      style={{ position: 'fixed', left: position.left, top: position.top, ...theme } as CSSProperties}
      onKeyDown={handleKeyDown}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="task-auto-approve-popover__header">
        <span className="task-auto-approve-popover__icon" aria-hidden="true">!</span>
        <h4 className="task-auto-approve-popover__title" id={titleId}>{title}</h4>
      </div>
      <div className="task-auto-approve-popover__message" id={messageId}>
        {paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      </div>
      <div className="task-auto-approve-popover__actions">
        <button ref={cancelRef} type="button" className="task-auto-approve-popover__btn" onClick={() => answer(false)}>
          Cancel
        </button>
        <button ref={allowRef} type="button" className="task-auto-approve-popover__btn task-auto-approve-popover__btn--allow" onClick={() => answer(true)}>
          {TASK_AUTO_APPROVE_CONFIRM_LABEL}
        </button>
      </div>
    </div>,
    document.body,
  );
}
