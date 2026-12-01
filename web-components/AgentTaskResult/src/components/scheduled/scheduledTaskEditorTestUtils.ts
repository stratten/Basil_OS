import { act } from 'react';

/** The Task box of the scheduled-task form: a rich text editor, found by its accessible name. */
export function taskEditor(root: ParentNode = document.body): HTMLElement {
  return root.querySelector<HTMLElement>('[role="textbox"][aria-label="Task"]')!;
}

/** jsdom has no innerText, which the composer reads in browsers, so the editor reports its text content. */
function giveEditorInnerText(editor: HTMLElement): void {
  if (!Object.getOwnPropertyDescriptor(editor, 'innerText')) {
    Object.defineProperty(editor, 'innerText', { configurable: true, get: () => editor.textContent ?? '' });
  }
}

/** Types plain text into the Task box the way a browser reports it: the editor's content changes, then an input event fires. */
export async function typeTaskText(value: string, root: ParentNode = document.body): Promise<void> {
  const editor = taskEditor(root);
  giveEditorInnerText(editor);
  await act(async () => {
    editor.textContent = value;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
