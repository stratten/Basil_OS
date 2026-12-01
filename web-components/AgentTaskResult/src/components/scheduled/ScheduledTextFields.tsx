import { useId } from 'react';
import ScheduledField from './ScheduledField';
import MarkdownRichTextField from '../richText/MarkdownRichTextField';

interface Props {
  title: string;
  onTitleChange: (value: string) => void;
  /** The task, as Markdown. */
  taskText: string;
  onTaskTextChange: (markdown: string) => void;
}

/** The labeled Title and Task rows that open the create and edit forms. The task is the text the person reads and edits most, so it is set at the form's full text size, and it takes formatting (bold, lists, code) the same way a follow-up does. It is kept and shown as Markdown. */
export default function ScheduledTextFields({ title, onTitleChange, taskText, onTaskTextChange }: Props) {
  const titleId = useId();
  return (
    <>
      <ScheduledField label="Title" htmlFor={titleId}>
        <input
          id={titleId}
          className="scheduled-input"
          placeholder="Title (optional — derived from the task if left blank)"
          value={title}
          onChange={e => onTitleChange(e.target.value)}
        />
      </ScheduledField>
      <ScheduledField label="Task">
        <MarkdownRichTextField
          value={taskText}
          onChange={onTaskTextChange}
          placeholder="Task text"
          ariaLabel="Task"
          editorClassName="scheduled-task-editor"
        />
      </ScheduledField>
    </>
  );
}
