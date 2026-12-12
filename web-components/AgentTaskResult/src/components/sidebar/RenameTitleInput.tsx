import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, MouseEvent } from 'react';

/** The longest title the server keeps, so the field stops accepting characters it would only cut off. */
export const RENAME_TITLE_MAX_LENGTH = 120;

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function keepToTheField(event: MouseEvent | KeyboardEvent): void {
  event.stopPropagation();
}

/**
 * The field that takes the place of a task row's title while the task is being renamed.
 * Enter saves, Escape and an unchanged title leave the title as it was, and leaving the field saves a changed title, as most renaming fields do. A blank title is never saved: Enter explains why and keeps editing, and leaving the field puts the old title back.
 * `onSubmit` resolves with null once the title is saved, or with the reason it was not, which is shown under the field while the title stays open for another try.
 */
export function RenameTitleInput({
  initialTitle,
  onSubmit,
  onCancel,
}: {
  initialTitle: string;
  onSubmit: (title: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set once a save or a cancel has begun, so Enter followed by the blur it causes does not send the title twice.
  const finishedRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const cancel = () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onCancel();
  };

  const save = async (leaving: boolean) => {
    if (finishedRef.current) return;
    const next = collapse(value);
    if (next === collapse(initialTitle)) {
      cancel();
      return;
    }
    if (!next) {
      if (leaving) cancel();
      else setError('Enter a name for this task.');
      return;
    }
    finishedRef.current = true;
    setSaving(true);
    setError(null);
    const failure = await onSubmit(next);
    if (failure === null) return;
    finishedRef.current = false;
    setSaving(false);
    setError(failure);
  };

  // A disabled field cannot take focus, so it returns to the field only once the field is enabled again after a failed save.
  useEffect(() => {
    if (!saving && error) inputRef.current?.focus();
  }, [saving, error]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      void save(false);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        className="agent-task-row__rename-input"
        type="text"
        value={value}
        maxLength={RENAME_TITLE_MAX_LENGTH}
        disabled={saving}
        aria-label="Task name"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'agent-task-row-rename-error' : undefined}
        spellCheck={false}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          setValue(event.target.value);
          if (error) setError(null);
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={keepToTheField}
        onClick={keepToTheField}
        onDoubleClick={keepToTheField}
        onMouseDown={keepToTheField}
        onContextMenu={keepToTheField}
        onBlur={() => void save(true)}
      />
      {error && (
        <span id="agent-task-row-rename-error" className="agent-task-row__rename-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
