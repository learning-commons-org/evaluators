import { imageSize } from 'image-size';
import { InputValidationError } from '../errors.js';
import { readAttachedFile } from './file-source.js';
import type { ImageAttachment, ImageMediaType } from '../providers/base.js';

/**
 * Loading an image input for a vision evaluator.
 *
 * A contract declares an attached input as an array of local file paths, and bounds each
 * file with an `x-image` block on the array's items. Each path is read here, in the
 * caller's environment, and its bytes leave only as part of the model request. Format and
 * dimensions are taken from the file's own bytes, never from its name, so a mislabelled or
 * oversized file is caught before a paid call. Reading the file itself, and its size
 * bounds, are shared with every attachment kind in `file-source.ts`.
 */

/** The per-file bounds a contract declares in `x-image`, as the SDK reads them. */
export interface ImageBounds {
  formats: readonly ImageMediaType[];
  detect: 'signature';
  min_bytes: number;
  max_bytes: number;
  min_edge: number;
  max_edge: number;
}

const MEDIA_TYPES: Record<string, ImageMediaType> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/**
 * Format and dimensions read from the image's own bytes — its signature and header, without
 * decoding pixels — or undefined when the bytes are not a PNG, JPEG or WebP with a readable
 * header, whatever the file is named.
 */
export function inspectImage(bytes: Uint8Array): { mediaType: ImageMediaType; width: number; height: number } | undefined {
  try {
    const { type, width, height } = imageSize(bytes);
    const mediaType = type ? MEDIA_TYPES[type] : undefined;
    return mediaType && width > 0 && height > 0 ? { mediaType, width, height } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read the image at `path` and return it as an attachment, enforcing every bound the
 * contract declares for it.
 *
 * @param field the input's name and position, for error messages (e.g. `image_paths[0]`)
 * @param path a local file path, absolute or relative to the working directory
 * @param bounds the contract's `x-image` block for this input
 * @throws {InputValidationError} if the file cannot be read, is not an accepted format with a
 * readable header by its bytes, or falls outside the declared size or edge bounds
 */
export async function loadImage(
  field: string,
  path: string,
  bounds: ImageBounds,
): Promise<Omit<ImageAttachment, 'position'>> {
  const data = await readAttachedFile(field, path, bounds);

  const image = inspectImage(data);
  if (!image || !bounds.formats.includes(image.mediaType)) {
    const accepted = bounds.formats.map((f) => f.replace('image/', '').toUpperCase()).join(', ');
    throw new InputValidationError(
      `${field}: "${path}" is not an accepted image (${accepted}), judged by its bytes, not its name.`,
    );
  }
  const { mediaType, width, height } = image;
  if (Math.min(width, height) < bounds.min_edge || Math.max(width, height) > bounds.max_edge) {
    throw new InputValidationError(
      `${field}: "${path}" is ${width}×${height} px; each edge must be ${bounds.min_edge} to ` +
        `${bounds.max_edge} px. Resize to ${bounds.max_edge} px on the long edge before submitting.`,
    );
  }

  return { type: 'image', data, mediaType };
}
