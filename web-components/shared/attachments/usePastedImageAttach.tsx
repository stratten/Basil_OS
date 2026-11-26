import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from 'react';
import './attachment-area.css';
import { handleImagePaste } from './pastedImages';

/**
 * Paste support for a rich text box whose surface takes attached files. A pasted image is saved by the native side and comes back through the surface's usual "files picked" channel as an ordinary attachment, instead of being drawn inline in the text.
 * `save` receives the images as base64 data URLs. `error` is the message to show beside the box; native failures arrive through `reportError`, and the next successful paste clears it.
 */
export function usePastedImageAttach(save: (dataUrls: string[]) => void) {
  const [error, setError] = useState<string | null>(null);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  const onPaste = useCallback((event: ClipboardEvent<HTMLElement>) => {
    handleImagePaste(event, {
      onImages: (dataUrls) => {
        setError(null);
        saveRef.current(dataUrls);
      },
      onError: setError,
    });
  }, []);

  return { onPaste, error, reportError: setError };
}

/** The line shown under a box when pasted images could not be attached. Draws nothing without a message. */
export function PastedImageError({ message }: { message: string | null }) {
  if (!message) return null;
  return <p className="attachment-area__error attachment-area__error--pasted" role="alert">{message}</p>;
}
