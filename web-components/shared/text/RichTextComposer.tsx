import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import './rich-text-followup.css';
import ComposerSendButton from './ComposerSendButton';
import {
  applyCodeBlockKey,
  editorSelectionRange,
  enclosingCodeBlock,
  unwrapCodeBlock,
  wrapSelectionInCodeBlock,
} from './richTextCodeBlock';
import { listTabAction, selectionListItem } from './richTextListIndent';
import { applyListShortcut, listShortcutBeforeCaret } from './richTextListShortcut';
import { formatPrimaryShortcut, hasPrimaryModifier } from '../input/platformShortcuts';

export interface RichTextComposerProps {
  editorRef: RefObject<HTMLDivElement>;
  disabled: boolean;
  placeholder: string;
  submitDisabled: boolean;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onHtmlChange?: (html: string) => void;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  toolbarEnd?: ReactNode;
  bottomStart?: ReactNode;
  bottomMiddle?: ReactNode;
  bottomEnd?: ReactNode;
  sendReplacement?: ReactNode;
  className?: string;
  editorClassName?: string;
  editorAriaLabel?: string;
  showActions?: boolean;
}

type FormatName = 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList';

function editorText(editorRef: RefObject<HTMLDivElement>): string {
  return editorRef.current?.innerText.trim() ?? '';
}

const NO_ACTIVE_FORMATS: Record<FormatName, boolean> = {
  bold: false,
  italic: false,
  underline: false,
  insertUnorderedList: false,
  insertOrderedList: false,
};

function sameFormats(a: Record<FormatName, boolean>, b: Record<FormatName, boolean>): boolean {
  return (Object.keys(a) as FormatName[]).every(format => a[format] === b[format]);
}

function computeActiveFormats(editorRef: RefObject<HTMLDivElement>): Record<FormatName, boolean> {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !editorRef.current?.contains(selection.anchorNode)) {
    return NO_ACTIVE_FORMATS;
  }
  const queryCommandState = typeof document.queryCommandState === 'function'
    ? (command: FormatName) => document.queryCommandState(command)
    : () => false;
  return {
    bold: queryCommandState('bold'),
    italic: queryCommandState('italic'),
    underline: queryCommandState('underline'),
    insertUnorderedList: queryCommandState('insertUnorderedList'),
    insertOrderedList: queryCommandState('insertOrderedList'),
  };
}

type FormatShortcutAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'inlineCode'
  | 'codeBlock'
  | 'bulletList'
  | 'numberedList'
  | 'clearFormatting';

// One shortcut for each button in the formatting bar, using the keys other editors share. They are shown in the button tooltips.
const FORMAT_SHORTCUT_LABELS: Record<FormatShortcutAction, string> = {
  bold: formatPrimaryShortcut('B'),
  italic: formatPrimaryShortcut('I'),
  underline: formatPrimaryShortcut('U'),
  inlineCode: formatPrimaryShortcut('E', { shift: true }),
  codeBlock: formatPrimaryShortcut('C', { alt: true }),
  bulletList: formatPrimaryShortcut('8', { shift: true }),
  numberedList: formatPrimaryShortcut('7', { shift: true }),
  clearFormatting: formatPrimaryShortcut('\\'),
};

// Letters follow the typed character so other keyboard layouts keep their usual shortcuts; the symbol keys follow the physical key, since Option/Alt and Shift change what they type. On macOS, Control moves the caret and is never used; on Windows and Linux, Ctrl is the primary command modifier.
function formatShortcutAction(event: KeyboardEvent<HTMLDivElement>): FormatShortcutAction | null {
  if (!hasPrimaryModifier(event) || event.nativeEvent.isComposing) return null;
  if (!event.altKey && !event.shiftKey) {
    switch (event.key.toLowerCase()) {
      case 'b': return 'bold';
      case 'i': return 'italic';
      case 'u': return 'underline';
      default: return event.code === 'Backslash' ? 'clearFormatting' : null;
    }
  }
  if (event.altKey && !event.shiftKey) return event.code === 'KeyC' ? 'codeBlock' : null;
  if (event.shiftKey && !event.altKey) {
    // Plain Command-E is never taken here: it collapses the window from anywhere, including with the caret in this editor, so inline code uses Command-Shift-E.
    if (event.key.toLowerCase() === 'e') return 'inlineCode';
    if (event.code === 'Digit8') return 'bulletList';
    if (event.code === 'Digit7') return 'numberedList';
  }
  return null;
}

const FORMAT_COMMAND_TAGS: Partial<Record<string, string[]>> = {
  bold: ['B', 'STRONG'],
  italic: ['I', 'EM'],
  underline: ['U'],
};

function findEnclosingFormatElement(node: Node | null, editor: HTMLElement, tagNames: string[]): HTMLElement | null {
  let current: Node | null = node;
  while (current && current !== editor) {
    if (current.nodeType === Node.ELEMENT_NODE && tagNames.includes((current as HTMLElement).tagName)) {
      return current as HTMLElement;
    }
    current = current.parentNode;
  }
  return null;
}

// WebKit/Chromium contentEditable tracks a "typing style" for the caret that
// is separate from the actual DOM: document.queryCommandState('bold') (or
// italic/underline) can report true -- so the next typed character would
// render formatted -- even though no matching element actually encloses the
// caret. This phantom state gets stuck after certain caret placements, most
// commonly landing at the end of an existing plain-text line, with no
// toolbar click involved. Run this every time the caret moves (the point
// where the phantom state is introduced) and clear any format the browser
// claims is active but the real DOM doesn't back, so typing follows the
// document instead of the browser's stale internal guess.
function reconcilePhantomTypingStyle(editorRef: RefObject<HTMLDivElement>): void {
  const editor = editorRef.current;
  const selection = window.getSelection();
  if (!editor || !selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
  const caretNode = selection.getRangeAt(0).startContainer;
  if (!editor.contains(caretNode)) return;
  if (typeof document.queryCommandState !== 'function') return;
  for (const command of Object.keys(FORMAT_COMMAND_TAGS) as (keyof typeof FORMAT_COMMAND_TAGS)[]) {
    const tagNames = FORMAT_COMMAND_TAGS[command];
    if (!tagNames || !document.queryCommandState(command)) continue;
    if (findEnclosingFormatElement(caretNode, editor, tagNames)) continue;
    document.execCommand(command, false);
  }
}

function ToolbarButton({
  disabled,
  onClick,
  title,
  shortcut,
  active = false,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  title: string;
  shortcut?: string;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`rich-text-composer-toolbar-button${active ? ' is-active' : ''}`}
      title={shortcut ? `${title} (${shortcut})` : title}
      aria-label={title}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export default function RichTextComposer({
  editorRef,
  disabled,
  placeholder,
  submitDisabled,
  onDraftChange,
  onSubmit,
  onHtmlChange,
  onPaste,
  onKeyDown,
  toolbarEnd,
  bottomStart,
  bottomMiddle,
  bottomEnd,
  sendReplacement,
  className,
  editorClassName,
  editorAriaLabel = 'Message',
  showActions = true,
}: RichTextComposerProps) {
  const [activeFormats, setActiveFormats] = useState<Record<FormatName, boolean>>({
    bold: false,
    italic: false,
    underline: false,
    insertUnorderedList: false,
    insertOrderedList: false,
  });
  const [inCodeBlock, setInCodeBlock] = useState(false);
  const [resizedEditorHeight, setResizedEditorHeight] = useState<number>();
  const resizeStateRef = useRef<{ pointerId: number; startY: number; startHeight: number }>();

  // Every keystroke moves the selection, so the toolbar state is kept as it was unless a format actually changed. A new object each time would render the composer again on every key.
  const refreshActiveFormats = useCallback(() => {
    const next = computeActiveFormats(editorRef);
    setActiveFormats(previous => (sameFormats(previous, next) ? previous : next));
  }, [editorRef]);

  useEffect(() => {
    const updateActiveFormats = () => {
      reconcilePhantomTypingStyle(editorRef);
      refreshActiveFormats();
      setInCodeBlock(caretCodeBlock() !== null);
    };
    document.addEventListener('selectionchange', updateActiveFormats);
    return () => document.removeEventListener('selectionchange', updateActiveFormats);
  }, [editorRef, refreshActiveFormats]);

  const composerClassName = useMemo(
    () => ['rich-text-composer', className].filter(Boolean).join(' '),
    [className],
  );

  function focusEditor(): void {
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    const hasExistingSelectionInEditor = !!selection
      && selection.rangeCount > 0
      && editor.contains(selection.getRangeAt(0).commonAncestorContainer);
    editor.focus();
    if (hasExistingSelectionInEditor) {
      // A toolbar button's onMouseDown already calls event.preventDefault()
      // specifically to keep the user's text selection intact across the
      // click (see ToolbarButton above). Previously this function then
      // unconditionally collapsed that preserved selection to a caret at the
      // end of the editor's content before the format command ran, which is
      // why selecting existing text and clicking Italic/Underline silently
      // applied the toggle to an empty end-of-document caret instead of to
      // the selected text. When a valid selection already exists inside this
      // editor, leave it untouched so the format command below applies to it.
      return;
    }
    if (!selection) return;
    if (editor.childNodes.length === 0) {
      editor.appendChild(document.createTextNode(''));
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function executeCommand(command: string, value?: string): void {
    focusEditor();
    expandCollapsedCaretToEnclosingFormat(command);
    document.execCommand(command, false, value);
    // execCommand doesn't reliably fire `selectionchange` on its own (the
    // caret/selection range itself may not move), so the toolbar button's
    // pressed state would otherwise stay stale until the next keystroke.
    // Re-derive it synchronously here so clicking Bold/Italic/Underline (in
    // either direction) is reflected immediately.
    setActiveFormats(computeActiveFormats(editorRef));
    onDraftChange(editorText(editorRef));
    onHtmlChange?.(editorRef.current?.innerHTML ?? '');
  }

  // document.execCommand on a collapsed caret only affects the style of
  // future typed characters -- it cannot remove formatting from surrounding
  // text, so clicking a toolbar toggle while the caret sits inside an
  // already-styled run (no drag-selection) previously did nothing visible.
  // When the caret is collapsed and already inside a matching inline
  // element for this command, select that whole element first so the
  // subsequent execCommand call actually toggles the formatting off.
  function expandCollapsedCaretToEnclosingFormat(command: string): void {
    const tagNames = FORMAT_COMMAND_TAGS[command];
    if (!tagNames) return;
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
    if (typeof document.queryCommandState !== 'function' || !document.queryCommandState(command)) return;
    const caretNode = selection.getRangeAt(0).startContainer;
    if (!editor.contains(caretNode)) return;
    const enclosing = findEnclosingFormatElement(caretNode, editor, tagNames);
    if (!enclosing) return;
    const range = document.createRange();
    range.selectNodeContents(enclosing);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function caretCodeBlock(): { pre: HTMLElement; range: Range } | null {
    const editor = editorRef.current;
    if (!editor) return null;
    const range = editorSelectionRange(editor);
    const pre = range ? enclosingCodeBlock(range.startContainer, editor) : null;
    return range && pre ? { pre, range } : null;
  }

  function notifyEditorChanged(): void {
    refreshActiveFormats();
    setInCodeBlock(caretCodeBlock() !== null);
    onDraftChange(editorText(editorRef));
    onHtmlChange?.(editorRef.current?.innerHTML ?? '');
  }

  function toggleCodeBlock(): void {
    focusEditor();
    const editor = editorRef.current;
    if (!editor) return;
    const current = caretCodeBlock();
    if (current) unwrapCodeBlock(current.pre, current.range);
    else wrapSelectionInCodeBlock(editor, editorSelectionRange(editor));
    notifyEditorChanged();
  }

  function handleCodeBlockKey(event: KeyboardEvent<HTMLDivElement>): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return false;
    const current = caretCodeBlock();
    return current ? applyCodeBlockKey(event.key, current.pre, current.range) : false;
  }

  // Typing "*", "-" or "1." at the start of a line and pressing Space starts a bullet or numbered list, as in a Markdown editor.
  function handleListShortcutKey(event: KeyboardEvent<HTMLDivElement>): boolean {
    if (event.key !== ' ' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return false;
    const editor = editorRef.current;
    const range = editor ? editorSelectionRange(editor) : null;
    const match = editor && range ? listShortcutBeforeCaret(editor, range) : null;
    return match ? applyListShortcut(match) : false;
  }

  // Tab nests the current bullet or numbered item one level deeper and Shift-Tab brings it back out. Outside a list, and with any other modifier, Tab keeps moving focus.
  function handleListTabKey(event: KeyboardEvent<HTMLDivElement>): boolean {
    if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return false;
    const editor = editorRef.current;
    const range = editor ? editorSelectionRange(editor) : null;
    const item = editor && range ? selectionListItem(editor, range) : null;
    if (!editor || !item) return false;
    const action = listTabAction(editor, item, event.shiftKey);
    if (action !== 'none') executeCommand(action);
    return true;
  }

  function clearFormatting(): void {
    focusEditor();
    const current = caretCodeBlock();
    if (current) unwrapCodeBlock(current.pre, current.range);
    document.execCommand('removeFormat', false);
    setActiveFormats(computeActiveFormats(editorRef));
    onDraftChange(editorText(editorRef));
    onHtmlChange?.(editorRef.current?.innerHTML ?? '');
  }

  function toggleInlineCode(): void {
    focusEditor();
    const selection = window.getSelection();
    const editor = editorRef.current;
    if (!selection || !editor || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;
    const commonElement = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? range.commonAncestorContainer as Element
      : range.commonAncestorContainer.parentElement;
    const existingCode = commonElement?.closest('code');
    if (existingCode && editor.contains(existingCode)) {
      existingCode.replaceWith(document.createTextNode(existingCode.textContent ?? ''));
    } else {
      const code = document.createElement('code');
      code.append(range.extractContents());
      range.insertNode(code);
      selection.removeAllRanges();
      const nextRange = document.createRange();
      nextRange.selectNodeContents(code);
      selection.addRange(nextRange);
    }
    onDraftChange(editorText(editorRef));
    onHtmlChange?.(editorRef.current?.innerHTML ?? '');
  }

  // Each shortcut does exactly what its toolbar button does.
  function runFormatShortcut(action: FormatShortcutAction): void {
    switch (action) {
      case 'bold': executeCommand('bold'); break;
      case 'italic': executeCommand('italic'); break;
      case 'underline': executeCommand('underline'); break;
      case 'inlineCode': toggleInlineCode(); break;
      case 'codeBlock': toggleCodeBlock(); break;
      case 'bulletList': executeCommand('insertUnorderedList'); break;
      case 'numberedList': executeCommand('insertOrderedList'); break;
      case 'clearFormatting': clearFormatting(); break;
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!submitDisabled) onSubmit();
      return;
    }
    if (handleListTabKey(event)) {
      event.preventDefault();
      return;
    }
    const shortcut = formatShortcutAction(event);
    if (shortcut) {
      event.preventDefault();
      runFormatShortcut(shortcut);
      return;
    }
    if (handleCodeBlockKey(event) || handleListShortcutKey(event)) {
      event.preventDefault();
      notifyEditorChanged();
    }
  }

  function beginEditorResize(event: PointerEvent<HTMLDivElement>): void {
    const editor = editorRef.current;
    if (!editor || disabled) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: editor.getBoundingClientRect().height,
    };
  }

  function resizeEditor(event: PointerEvent<HTMLDivElement>): void {
    const resizeState = resizeStateRef.current;
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    setResizedEditorHeight(Math.max(60, resizeState.startHeight + resizeState.startY - event.clientY));
  }

  function endEditorResize(event: PointerEvent<HTMLDivElement>): void {
    const resizeState = resizeStateRef.current;
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeStateRef.current = undefined;
  }

  return (
    <div className={composerClassName}>
      <div className="rich-text-composer-toolbar" aria-label="Formatting">
        <ToolbarButton disabled={disabled} onClick={() => executeCommand('bold')} title="Bold" shortcut={FORMAT_SHORTCUT_LABELS.bold} active={activeFormats.bold}>
          <strong>B</strong>
        </ToolbarButton>
        <ToolbarButton disabled={disabled} onClick={() => executeCommand('italic')} title="Italic" shortcut={FORMAT_SHORTCUT_LABELS.italic} active={activeFormats.italic}>
          <em>I</em>
        </ToolbarButton>
        <ToolbarButton disabled={disabled} onClick={() => executeCommand('underline')} title="Underline" shortcut={FORMAT_SHORTCUT_LABELS.underline} active={activeFormats.underline}>
          <u>U</u>
        </ToolbarButton>
        <div className="rich-text-composer-toolbar-divider" />
        <ToolbarButton disabled={disabled} onClick={toggleInlineCode} title="Inline code" shortcut={FORMAT_SHORTCUT_LABELS.inlineCode}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="4,4 1,8 4,12" />
            <polyline points="12,4 15,8 12,12" />
          </svg>
        </ToolbarButton>
        <ToolbarButton disabled={disabled} onClick={toggleCodeBlock} title="Code block" shortcut={FORMAT_SHORTCUT_LABELS.codeBlock} active={inCodeBlock}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="1" y="1" width="14" height="14" rx="2" />
            <polyline points="5,5 3,8 5,11" />
            <polyline points="11,5 13,8 11,11" />
          </svg>
        </ToolbarButton>
        <div className="rich-text-composer-toolbar-divider" />
        <ToolbarButton disabled={disabled} onClick={() => executeCommand('insertUnorderedList')} title="Bullet list" shortcut={FORMAT_SHORTCUT_LABELS.bulletList} active={activeFormats.insertUnorderedList}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="2" cy="4" r="1.2" />
            <rect x="5" y="3" width="10" height="2" rx="0.5" />
            <circle cx="2" cy="8" r="1.2" />
            <rect x="5" y="7" width="10" height="2" rx="0.5" />
            <circle cx="2" cy="12" r="1.2" />
            <rect x="5" y="11" width="10" height="2" rx="0.5" />
          </svg>
        </ToolbarButton>
        <ToolbarButton disabled={disabled} onClick={() => executeCommand('insertOrderedList')} title="Numbered list" shortcut={FORMAT_SHORTCUT_LABELS.numberedList} active={activeFormats.insertOrderedList}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <text x="0.5" y="5.5" fontSize="5" fontFamily="var(--font-family-medium)">1.</text>
            <rect x="5" y="3" width="10" height="2" rx="0.5" />
            <text x="0.5" y="9.5" fontSize="5" fontFamily="var(--font-family-medium)">2.</text>
            <rect x="5" y="7" width="10" height="2" rx="0.5" />
            <text x="0.5" y="13.5" fontSize="5" fontFamily="var(--font-family-medium)">3.</text>
            <rect x="5" y="11" width="10" height="2" rx="0.5" />
          </svg>
        </ToolbarButton>
        <div className="rich-text-composer-toolbar-divider" />
        <ToolbarButton disabled={disabled} onClick={clearFormatting} title="Clear formatting" shortcut={FORMAT_SHORTCUT_LABELS.clearFormatting}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m4 11.5 6.8-6.8 2.3 2.3-6.8 6.8H4v-2.3Z" />
            <path d="m9.8 5.7 1.5-1.5a1.2 1.2 0 0 1 1.7 0l.8.8a1.2 1.2 0 0 1 0 1.7l-1.5 1.5" />
            <path d="M2 14h12" />
          </svg>
        </ToolbarButton>
        {toolbarEnd ? <span className="rich-text-composer-toolbar-end">{toolbarEnd}</span> : null}
      </div>
      <div
        className="rich-text-composer-editor-shell"
        // A click inside the editor must never be forwarded by an ancestor <label> to the first labelable
        // descendant (the Bold button). Caret placement happens on mousedown, so this does not affect typing.
        onClick={(event) => event.preventDefault()}
      >
        <div
          ref={editorRef}
          className={['rich-text-composer-editor', editorClassName].filter(Boolean).join(' ')}
          style={resizedEditorHeight ? { height: `${resizedEditorHeight}px`, maxHeight: '80vh' } : undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-label={editorAriaLabel}
          aria-multiline="true"
          data-placeholder={placeholder}
          onInput={() => {
            onDraftChange(editorText(editorRef));
            onHtmlChange?.(editorRef.current?.innerHTML ?? '');
          }}
          onPaste={onPaste}
          onKeyDown={handleKeyDown}
        />
        <div
          className="rich-text-composer-resize-handle"
          onPointerDown={beginEditorResize}
          onPointerMove={resizeEditor}
          onPointerUp={endEditorResize}
          onPointerCancel={endEditorResize}
          aria-hidden="true"
        />
      </div>
      {showActions && (
        <div className="rich-text-composer-actions">
        <div className="rich-text-composer-actions-start">{bottomStart}</div>
        <div className="rich-text-composer-actions-middle">{bottomMiddle}</div>
        <div className="rich-text-composer-actions-end">
          {bottomEnd}
          {sendReplacement ?? (
            <div className="rich-text-composer-send-control">
              <ComposerSendButton onClick={onSubmit} disabled={submitDisabled} title="Send message (⌘↩)" />
              <span className="rich-text-composer-send-shortcut chats-send-shortcut" title="Command-Return sends" aria-label="Command-Return sends">
                <span>⌘</span>
                <span>↩</span>
              </span>
            </div>
          )}
        </div>
        </div>
      )}
    </div>
  );
}
