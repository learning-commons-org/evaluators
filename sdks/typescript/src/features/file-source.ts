import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { InputValidationError } from '../errors.js';

/**
 * Reading an attached file the caller names by path, within the size bounds its contract
 * declares. Shared by every attachment kind, so each refuses an unreadable, irregular or
 * out-of-bounds file the same way before its own format checks run.
 *
 * The SDK is therefore reading files the caller names. That is the intended posture — the
 * caller's own environment, the caller's own files — and callers relaying paths from
 * untrusted parties should resolve them to files they control first.
 */

/**
 * Read at most `limit` bytes from an open file. A file that grew after `stat` is cut off here
 * rather than read whole; the caller's size check then rejects it. The result is a right-sized
 * copy, so an attachment does not hold the `limit`-sized read buffer.
 */
async function readBounded(file: FileHandle, limit: number): Promise<Uint8Array> {
  const buffer = new Uint8Array(limit);
  let total = 0;
  while (total < limit) {
    const { bytesRead } = await file.read(buffer, total, limit - total, total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buffer.slice(0, total);
}

/** Exact bytes, with MB alongside for readability: a file one byte over must not read as equal. */
const size = (bytes: number) => `${bytes.toLocaleString('en-US')} bytes (${(bytes / (1024 * 1024)).toFixed(2)} MB)`;

/**
 * The bytes of the regular file at `path`, which must be `min_bytes` to `max_bytes` long.
 *
 * @param field the input's name and position, for error messages (e.g. `image_paths[0]`)
 * @throws {InputValidationError} if the file cannot be read, is not a regular file, or falls
 * outside the size bounds
 */
export async function readAttachedFile(
  field: string,
  path: string,
  bounds: { min_bytes: number; max_bytes: number },
): Promise<Uint8Array> {
  let data: Uint8Array;
  let file: FileHandle | undefined;
  try {
    // One handle for the check and the read, so the file cannot be swapped between them.
    // O_NONBLOCK keeps a FIFO from blocking the open; it is then refused as not a regular file.
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile()) {
      throw new InputValidationError(`${field}: "${path}" is not a regular file.`);
    }
    if (info.size > bounds.max_bytes) {
      throw new InputValidationError(`${field}: "${path}" is ${size(info.size)}; the maximum is ${size(bounds.max_bytes)}.`);
    }
    data = await readBounded(file, bounds.max_bytes + 1);
  } catch (cause) {
    if (cause instanceof InputValidationError) throw cause;
    throw new InputValidationError(`${field}: could not read file "${path}".`, cause);
  } finally {
    await file?.close();
  }

  if (data.length < bounds.min_bytes) {
    throw new InputValidationError(
      `${field}: "${path}" is ${size(data.length)}; the minimum is ${size(bounds.min_bytes)}.`,
    );
  }
  if (data.length > bounds.max_bytes) {
    throw new InputValidationError(`${field}: "${path}" is ${size(data.length)}; the maximum is ${size(bounds.max_bytes)}.`);
  }
  return data;
}
