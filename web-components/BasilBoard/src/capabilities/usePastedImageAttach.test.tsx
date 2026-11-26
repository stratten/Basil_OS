import { createRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import RichTextComposer from '../../../shared/text/RichTextComposer';
import { PastedImageError, usePastedImageAttach } from '../../../shared/attachments/usePastedImageAttach';
import { MAX_PASTED_IMAGES } from '../../../shared/attachments/pastedImages';

function imageFile(name = 'shot.png'): File {
  return new File([new Uint8Array(4)], name, { type: 'image/png' });
}

function Harness({ save, onReady }: { save: (dataUrls: string[]) => void; onReady?: (reportError: (message: string | null) => void) => void }) {
  const { onPaste, error, reportError } = usePastedImageAttach(save);
  onReady?.(reportError);
  return (
    <div>
      <RichTextComposer
        editorRef={createRef<HTMLDivElement>()}
        disabled={false}
        placeholder="Write a message"
        submitDisabled={false}
        onDraftChange={vi.fn()}
        onSubmit={vi.fn()}
        onPaste={onPaste}
      />
      <PastedImageError message={error} />
    </div>
  );
}

function paste(editor: HTMLElement, files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, getData: () => '' } });
  act(() => {
    editor.dispatchEvent(event);
  });
  return event;
}

describe('usePastedImageAttach in a rich text box', () => {
  it('saves a pasted image as an attachment and keeps it out of the text', async () => {
    const save = vi.fn();
    render(<Harness save={save} />);
    const editor = screen.getByRole('textbox', { name: 'Message' });

    const event = paste(editor, [imageFile()]);

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toHaveLength(1);
    expect(save.mock.calls[0][0][0]).toMatch(/^data:image\/png;base64,/);
    expect(editor.querySelector('img')).toBeNull();
  });

  it('leaves a text paste to the editor', () => {
    const save = vi.fn();
    render(<Harness save={save} />);
    const editor = screen.getByRole('textbox', { name: 'Message' });

    const event = paste(editor, []);

    expect(event.defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it('shows a message instead of saving when there are too many images, and clears it after a good paste', async () => {
    const save = vi.fn();
    render(<Harness save={save} />);
    const editor = screen.getByRole('textbox', { name: 'Message' });

    paste(editor, Array.from({ length: MAX_PASTED_IMAGES + 1 }, () => imageFile()));
    expect(screen.getByRole('alert').textContent).toBe(`You can paste up to ${MAX_PASTED_IMAGES} images at once.`);
    expect(save).not.toHaveBeenCalled();

    paste(editor, [imageFile()]);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a failure the native side reports', () => {
    let reportError: ((message: string | null) => void) | undefined;
    render(<Harness save={vi.fn()} onReady={(report) => { reportError = report; }} />);

    act(() => reportError?.('The pasted image data is invalid.'));

    expect(screen.getByRole('alert').textContent).toBe('The pasted image data is invalid.');
  });
});

describe('PastedImageError', () => {
  it('draws nothing without a message', () => {
    const { container } = render(<PastedImageError message={null} />);
    expect(container.firstChild).toBeNull();
  });
});
