// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_PASTED_IMAGES,
  MAX_PASTED_IMAGE_BYTES,
  handleImagePaste,
  pastedImageFiles,
  pastedImageLimitMessage,
} from '@shared/attachments/pastedImages';

function imageFile(name = 'shot.png', type = 'image/png', bytes = 4): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

function pasteEvent(files: File[]) {
  return { clipboardData: { files } as unknown as DataTransfer, preventDefault: vi.fn() };
}

describe('pastedImageFiles', () => {
  it('keeps only the image files, in order', () => {
    const png = imageFile('a.png');
    const jpeg = imageFile('b.jpg', 'image/jpeg');
    const text = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    expect(pastedImageFiles({ files: [png, text, jpeg] as unknown as FileList })).toEqual([png, jpeg]);
  });

  it('returns nothing for an empty or missing clipboard', () => {
    expect(pastedImageFiles(null)).toEqual([]);
    expect(pastedImageFiles(undefined)).toEqual([]);
    expect(pastedImageFiles({ files: [] as unknown as FileList })).toEqual([]);
  });
});

describe('pastedImageLimitMessage', () => {
  it('accepts images within the limits', () => {
    expect(pastedImageLimitMessage([imageFile(), imageFile()])).toBeUndefined();
    expect(pastedImageLimitMessage(Array.from({ length: MAX_PASTED_IMAGES }, () => imageFile()))).toBeUndefined();
  });

  it('rejects too many images', () => {
    expect(pastedImageLimitMessage(Array.from({ length: MAX_PASTED_IMAGES + 1 }, () => imageFile()))).toBe(`You can paste up to ${MAX_PASTED_IMAGES} images at once.`);
  });

  it('rejects an image over the size limit', () => {
    const oversized = imageFile('big.png', 'image/png', 1);
    Object.defineProperty(oversized, 'size', { value: MAX_PASTED_IMAGE_BYTES + 1 });
    expect(pastedImageLimitMessage([oversized])).toBe('Each pasted image must be 20 MiB or smaller.');
  });
});

describe('handleImagePaste', () => {
  it('leaves a text-only paste to the editor', () => {
    const event = pasteEvent([]);
    const onImages = vi.fn();
    const onError = vi.fn();

    expect(handleImagePaste(event, { onImages, onError })).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onImages).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('claims an image paste and hands the images on as data URLs', async () => {
    const event = pasteEvent([imageFile('a.png'), imageFile('b.png')]);
    const onError = vi.fn();
    const received = new Promise<string[]>((resolve) => {
      expect(handleImagePaste(event, { onImages: resolve, onError })).toBe(true);
    });

    const dataUrls = await received;
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(dataUrls).toHaveLength(2);
    for (const dataUrl of dataUrls) expect(dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(onError).not.toHaveBeenCalled();
  });

  it('claims the paste but reports an error when there are too many images', () => {
    const event = pasteEvent(Array.from({ length: MAX_PASTED_IMAGES + 1 }, () => imageFile()));
    const onImages = vi.fn();
    const onError = vi.fn();

    expect(handleImagePaste(event, { onImages, onError })).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onImages).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(`You can paste up to ${MAX_PASTED_IMAGES} images at once.`);
  });

  it('reports an error when an image cannot be read', async () => {
    const unreadable = imageFile('bad.png');
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function mockRead(this: FileReader) {
      queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>));
    });
    const onImages = vi.fn();
    const failed = new Promise<string>((resolve) => {
      handleImagePaste(pasteEvent([unreadable]), { onImages, onError: resolve });
    });

    expect(await failed).toMatch(/Could not read/);
    expect(onImages).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
