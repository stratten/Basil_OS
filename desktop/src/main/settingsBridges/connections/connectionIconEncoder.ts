/** Port of `ConnectionIconImageEncoder`: a picked image shrunk to the small inline PNG Basil stores as a connection's icon. The backend repeats its own checks (`server_icon.py`), so this only has to land under its 48 KiB limit. */
export const ICON_DIMENSION_STEPS = [128, 96, 64, 48, 32];
export const MAXIMUM_ICON_PNG_BYTES = 36 * 1024;
export const MAXIMUM_ICON_FILE_BYTES = 50 * 1024 * 1024;
export const SELECTABLE_ICON_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'tif', 'tiff', 'bmp', 'heic', 'webp'];

export const ICON_UNREADABLE_MESSAGE = 'Basil could not read that file as an image. Choose a PNG, JPEG, GIF, TIFF, HEIC or WebP image.';
export const ICON_FILE_TOO_LARGE_MESSAGE = 'That file is too large to use as an icon. Choose an image under 50 MB.';
export const ICON_TOO_DETAILED_MESSAGE = 'Basil could not shrink that image small enough to use as an icon. Choose a simpler image.';

/** A decoded image: its pixel size, and a PNG of it scaled so its longest side is `longestSide`. */
export interface DecodedIconImage {
  width: number;
  height: number;
  pngAtLongestSide(longestSide: number): Buffer | null;
}

export async function connectionIconDataUrl(fileBytes: number, decode: () => Promise<DecodedIconImage | null>): Promise<string> {
  if (fileBytes > MAXIMUM_ICON_FILE_BYTES) throw new Error(ICON_FILE_TOO_LARGE_MESSAGE);
  const image = await decode();
  const longestSide = image ? Math.max(image.width, image.height) : 0;
  if (!image || longestSide <= 0) throw new Error(ICON_UNREADABLE_MESSAGE);
  const tried = new Set<number>();
  for (const step of ICON_DIMENSION_STEPS) {
    const target = Math.min(step, longestSide);
    if (tried.has(target)) continue;
    tried.add(target);
    const png = image.pngAtLongestSide(target);
    if (!png) throw new Error(ICON_UNREADABLE_MESSAGE);
    if (png.length <= MAXIMUM_ICON_PNG_BYTES) return `data:image/png;base64,${png.toString('base64')}`;
  }
  throw new Error(ICON_TOO_DETAILED_MESSAGE);
}
