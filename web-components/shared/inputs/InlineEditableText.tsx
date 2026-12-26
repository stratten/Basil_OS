import { useEffect, useRef, useState, type ElementType, type KeyboardEvent } from 'react';
import './inline-editable-text.css';

export interface InlineEditableTextProps {
  value: string;
  /** Saves the new text. Throw to refuse it: the message is shown under the field and the field stays open with what was typed. */
  onCommit: (next: string) => Promise<void>;
  /** When false the text is plain and not interactive. */
  editable?: boolean;
  /** The element that shows the text while it is not being edited. */
  as?: ElementType;
  className?: string;
  /** Classes for the wrapper and the input that replace the text while it is being edited, for a host whose layout or type styles are tied to its own class. */
  editorClassName?: string;
  inputClassName?: string;
  /** Names the field for assistive technology and for the tooltip. */
  ariaLabel: string;
  maxLength?: number;
  /** A blank value is refused when false, which is how a title behaves. */
  allowEmpty?: boolean;
  placeholder?: string;
  /** Data attributes to put on the text while it can be edited and on the input while it is being edited, so a host can mark the control (for example with the capability it stands for) without this component knowing about it. */
  dataAttributes?: Record<`data-${string}`, string>;
}

/** Text that becomes a one-line input on double-click, or on Enter or F2 when it has keyboard focus. Enter or leaving the field saves, Escape puts back what was there. A blank or unchanged value saves nothing. */
export default function InlineEditableText({
  value,
  onCommit,
  editable = true,
  as: Tag = 'span',
  className,
  editorClassName,
  inputClassName,
  ariaLabel,
  maxLength,
  allowEmpty = false,
  placeholder,
  dataAttributes,
}: InlineEditableTextProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const finishedRef = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const begin = () => {
    if (!editable || busy) return;
    finishedRef.current = false;
    setDraft(value);
    setError(null);
    setEditing(true);
  };

  const cancel = () => {
    finishedRef.current = true;
    setDraft(value);
    setError(null);
    setEditing(false);
  };

  const commit = async () => {
    if (finishedRef.current || busy) return;
    const next = draft.trim();
    if (next === value || (!allowEmpty && !next)) {
      cancel();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCommit(next);
      finishedRef.current = true;
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : 'That change could not be saved.');
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  if (!editing) {
    return (
      <Tag
        className={['inline-editable-text', editable ? 'is-editable' : '', className ?? ''].filter(Boolean).join(' ')}
        {...(editable
          ? {
              ...dataAttributes,
              tabIndex: 0,
              title: `${ariaLabel}: double-click to edit`,
              onDoubleClick: begin,
              onKeyDown: (event: KeyboardEvent) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === 'F2') {
                  event.preventDefault();
                  begin();
                }
              },
            }
          : {})}
      >
        {value || placeholder}
      </Tag>
    );
  }

  return (
    <div className={['inline-editable-text__editor', editorClassName ?? ''].filter(Boolean).join(' ')}>
      <input
        ref={inputRef}
        className={['inline-editable-text__input', inputClassName ?? ''].filter(Boolean).join(' ')}
        {...dataAttributes}
        type="text"
        aria-label={ariaLabel}
        aria-invalid={error ? true : undefined}
        value={draft}
        maxLength={maxLength}
        disabled={busy}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onInputKeyDown}
        onBlur={() => void commit()}
      />
      {error && <p className="inline-editable-text__error" role="alert">{error}</p>}
    </div>
  );
}
