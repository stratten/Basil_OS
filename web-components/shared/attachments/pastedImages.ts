import type { ClipboardEvent } from 'react';

/** The most images one paste may attach. The native side enforces the same limit. */
export const MAX_PASTED_IMAGES = 10;

/** The largest single pasted image. The native side enforces the same limit. */
export const MAX_PASTED_IMAGE_BYTES = 20 * 1024 * 1024;

/** The image files on the clipboard, in order. Empty when the clipboard holds text or anything else. */
export function pastedImageFiles(clipboardData: Pick<DataTransfer, 'files'> | null | undefined): File[] {
  if (!clipboardData?.files) return [];
  return Array.from(clipboardData.files).filter((file) => file.type.startsWith('image/'));
}

/** The message to show when pasted images cannot be attached because of their number or size, or undefined when they can. */
export function pastedImageLimitMessage(files: readonly File[]): string | undefined {
  if (files.length > MAX_PASTED_IMAGES) return `You can paste up to ${MAX_PASTED_IMAGES} images at once.`;
  if (files.some((file) => file.size > MAX_PASTED_IMAGE_BYTES)) return 'Each pasted image must be 20 MiB or smaller.';
  return undefined;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error(`Could not read ${file.name || 'pasted image'}.`));
    };
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name || 'pasted image'}.`));
    reader.readAsDataURL(file);
  });
}

interface PastedImageHandlers {
  /** Receives the images as base64 data URLs, ready to hand to the native side to save as files. */
  onImages: (dataUrls: string[]) => void;
  /** Receives a message the reader should see when the images could not be attached. */
  onError: (message: string) => void;
}

/**
 * The paste handler for a rich text box whose surface takes attached files. When the clipboard holds images, the paste is claimed so the editor does not show them inline, and they are handed on as data URLs to be attached as files instead. Returns whether the paste was claimed; a text-only paste is left to the editor.
 */
export function handleImagePaste(event: Pick<ClipboardEvent<HTMLElement>, 'clipboardData' | 'preventDefault'>, { onImages, onError }: PastedImageHandlers): boolean {
  const images = pastedImageFiles(event.clipboardData);
  if (images.length === 0) return false;
  event.preventDefault();

  const limitMessage = pastedImageLimitMessage(images);
  if (limitMessage) {
    onError(limitMessage);
    return true;
  }

  Promise.all(images.map(readFileAsDataUrl))
    .then(onImages)
    .catch((error: unknown) => onError(error instanceof Error ? error.message : 'Could not read pasted image.'));
  return true;
}
