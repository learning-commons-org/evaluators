"""Reading an attached file the caller names by path, within the size bounds its contract declares.

Shared by every attachment kind, so each refuses an unreadable, irregular or out-of-bounds
file the same way before its own format checks run.

The SDK is therefore reading files the caller names. That is the intended posture — the
caller's own environment, the caller's own files — and callers relaying paths from
untrusted parties should resolve them to files they control first.
"""

from __future__ import annotations

import os
import stat

from learning_commons_evaluators.errors import InputValidationError


def size_text(count: int) -> str:
    """Exact bytes, with MB alongside for readability: a file one byte over must not read as equal."""
    return f"{count:,} bytes ({count / (1024 * 1024):.2f} MB)"


def _read_bounded(path: str, field: str, max_bytes: int) -> bytes:
    """The file's bytes, refusing anything that is not a regular file within ``max_bytes``.

    One descriptor serves the check and the read, so the file cannot be swapped between
    them. ``O_NONBLOCK`` keeps a FIFO from blocking the open; it is then refused as not a
    regular file. At most ``max_bytes + 1`` bytes are read, so a file that grew after the
    check is cut off rather than read whole and the caller's size check rejects it.
    """
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    try:
        descriptor = os.open(path, flags)
        try:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode):
                raise InputValidationError(f'{field}: "{path}" is not a regular file.')
            if info.st_size > max_bytes:
                raise InputValidationError(
                    f'{field}: "{path}" is {size_text(info.st_size)}; '
                    f"the maximum is {size_text(max_bytes)}."
                )
            chunks: list[bytes] = []
            remaining = max_bytes + 1
            while remaining > 0:
                chunk = os.read(descriptor, remaining)
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
            return b"".join(chunks)
        finally:
            os.close(descriptor)
    except InputValidationError:
        raise
    except (OSError, ValueError) as cause:
        # ValueError covers a path the OS cannot take at all, such as one with a NUL byte.
        raise InputValidationError(f'{field}: could not read file "{path}".', cause) from cause


def read_attached_file(field: str, path: str, *, min_bytes: int, max_bytes: int) -> bytes:
    """The bytes of the regular file at ``path``, which must be ``min_bytes`` to ``max_bytes`` long.

    Blocking file I/O; an evaluator runs it off the event loop.

    :param field: the input's name and position, for error messages (e.g. ``image_paths[0]``)
    :raises InputValidationError: if the file cannot be read, is not a regular file, or falls
        outside the size bounds
    """
    data = _read_bounded(path, field, max_bytes)
    if len(data) < min_bytes:
        raise InputValidationError(
            f'{field}: "{path}" is {size_text(len(data))}; the minimum is {size_text(min_bytes)}.'
        )
    if len(data) > max_bytes:
        raise InputValidationError(
            f'{field}: "{path}" is {size_text(len(data))}; the maximum is {size_text(max_bytes)}.'
        )
    return data


__all__ = ["read_attached_file", "size_text"]
