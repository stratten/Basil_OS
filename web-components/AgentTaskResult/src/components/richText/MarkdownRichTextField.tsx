import { useCallback, useLayoutEffect, useRef } from 'react';
import RichTextComposer from '@shared/text/RichTextComposer';
import { editorHtmlToDisplayMarkdown } from '@shared/text/editorMarkdown';
import { markdownToEditorHtml } from './markdownToEditorHtml';

interface Props {
  /** The text, as Markdown. */
  value: string;
  /** Called with the new Markdown each time the person edits. It is not called for a change the parent made to `value`. */
  onChange: (markdown: string) => void;
  placeholder: string;
  /** Names the box for assistive technology. */
  ariaLabel: string;
  disabled?: boolean;
  /** Added to the box's outer element, for placing it in a form. */
  className?: string;
  /** Added to the editable area, for sizing it. */
  editorClassName?: string;
}

const NO_DRAFT_TEXT = (): void => undefined;
const NEVER_SUBMIT = (): void => undefined;

/**
 * A formatted text box that holds Markdown: the formatting bar and shortcuts of the rich text editor used for follow-ups, without its send button.
 *
 * The parent keeps the Markdown and the box shows it. What the person types is turned back into Markdown and handed to `onChange`, so the same text reads the same way when it is shown with the Markdown renderer. A `value` that did not come from the person's own typing, such as a draft filled in by the smart prompt or a form that was reset, replaces what the box shows. Text the person typed is never rewritten under their caret, and text they have not touched is handed back exactly as it was given.
 */
export default function MarkdownRichTextField({ value, onChange, placeholder, ariaLabel, disabled = false, className, editorClassName }: Props) {
  const editorRef = useRef<HTMLDivElement>(null);
  // The Markdown last read out of the box. A `value` equal to it is the box's own text coming back, which must not be written into the box again.
  const lastEmittedRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor || lastEmittedRef.current === value) return;
    editor.innerHTML = markdownToEditorHtml(value);
    lastEmittedRef.current = value;
  }, [value]);

  const handleHtmlChange = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const markdown = editorHtmlToDisplayMarkdown(editor);
    lastEmittedRef.current = markdown;
    onChange(markdown);
  }, [onChange]);

  return (
    <RichTextComposer
      editorRef={editorRef}
      className={className}
      editorClassName={editorClassName}
      disabled={disabled}
      placeholder={placeholder}
      editorAriaLabel={ariaLabel}
      showActions={false}
      submitDisabled
      onDraftChange={NO_DRAFT_TEXT}
      onHtmlChange={handleHtmlChange}
      onSubmit={NEVER_SUBMIT}
    />
  );
}
