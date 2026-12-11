"""Loading a PDF input for a document evaluator, as SDK spec §4.3 lays out.

A contract declares an attached input as an array of local file paths, and bounds each file
with an ``x-pdf`` block on the array's items. Each path is read in the caller's environment,
and its bytes leave only as part of the model request. The format is taken from the file's
own bytes and the page count from the document itself, so a mislabelled or overlong file is
caught before a paid call. An encrypted PDF is refused: no model can read one that needs a
password, and some vendors refuse any encryption.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Literal, NamedTuple

from learning_commons_evaluators.errors import InputValidationError
from learning_commons_evaluators.features.file_source import read_attached_file
from learning_commons_evaluators.providers.base import (
    AttachmentPosition,
    PdfAttachment,
    PdfMediaType,
)


@dataclass(frozen=True)
class PdfBounds:
    """The per-file bounds a contract declares in ``x-pdf``, as the SDK reads them."""

    formats: tuple[PdfMediaType, ...]
    detect: Literal["signature"]
    min_bytes: int
    max_bytes: int
    min_pages: int
    max_pages: int


class PdfInspection(NamedTuple):
    """What :func:`inspect_pdf` finds in a PDF's bytes; ``pages`` is set only when readable."""

    status: Literal["readable", "encrypted", "unreadable"]
    pages: int | None = None


#: PDF readers accept the header anywhere in the first 1024 bytes, after junk such as a BOM.
_HEADER = b"%PDF-"
_HEADER_WINDOW = 1024
#: The trailer must end the file, within the same window: a file cut short is refused, not rebuilt.
_STARTXREF = b"startxref"
_EOF = b"%%EOF"


def inspect_pdf(data: bytes) -> PdfInspection:
    """What a PDF's bytes hold, whatever the file is named: its page count when it is a
    readable, unencrypted PDF with at least one page. No pages counts as unreadable."""
    if data.find(_HEADER, 0, _HEADER_WINDOW) == -1:
        return PdfInspection("unreadable")
    tail = data[-_HEADER_WINDOW:]
    startxref = tail.find(_STARTXREF)
    if startxref == -1 or tail.find(_EOF, startxref + len(_STARTXREF)) == -1:
        return PdfInspection("unreadable")

    from pypdf import PdfReader
    from pypdf.generic import DictionaryObject

    class _Reader(PdfReader):
        # pypdf sets up decryption while opening an encrypted file, and fails there for a
        # handler or cipher it lacks; whether the file is encrypted is read from its trailer.
        def _handle_encryption(self, password: str | bytes | None) -> None:
            pass

    try:
        reader = _Reader(io.BytesIO(data))
        # Encrypted only when /Encrypt resolves to a dictionary; null or a missing object is not.
        entry = reader.trailer.get("/Encrypt")
        if isinstance(entry.get_object() if entry is not None else None, DictionaryObject):
            return PdfInspection("encrypted")
        pages = len(reader.pages)
    except Exception:  # noqa: BLE001 — every way a document fails to parse means "not a PDF"
        return PdfInspection("unreadable")
    return PdfInspection("readable", pages) if pages > 0 else PdfInspection("unreadable")


def load_pdf(
    field: str,
    path: str,
    bounds: PdfBounds,
    *,
    position: AttachmentPosition,
) -> PdfAttachment:
    """Read the PDF at ``path`` and return it as an attachment, enforcing every bound the
    contract declares for it.

    Blocking file I/O; an evaluator runs it off the event loop.

    :param field: the input's name and position, for error messages (e.g.
        ``resource_pdf_paths[0]``)
    :param path: a local file path, absolute or relative to the working directory
    :param bounds: the contract's ``x-pdf`` block for this input
    :param position: where the PDF goes relative to the user turn's text, as the contract's
        attachment declares it
    :raises InputValidationError: if the file cannot be read, is not a readable PDF by its
        bytes, is encrypted, or falls outside the declared size or page bounds
    """
    data = read_attached_file(field, path, min_bytes=bounds.min_bytes, max_bytes=bounds.max_bytes)

    pdf = inspect_pdf(data) if "application/pdf" in bounds.formats else PdfInspection("unreadable")
    if pdf.status == "unreadable":
        raise InputValidationError(
            f'{field}: "{path}" is not a readable PDF, judged by its bytes, not its name.'
        )
    if pdf.status == "encrypted":
        raise InputValidationError(
            f'{field}: "{path}" is encrypted; send the PDF without a password or permission '
            "restrictions."
        )
    pages = pdf.pages or 0
    if pages < bounds.min_pages or pages > bounds.max_pages:
        raise InputValidationError(
            f'{field}: "{path}" has {pages} page{"" if pages == 1 else "s"}; it must have '
            f"{bounds.min_pages} to {bounds.max_pages}."
        )
    return PdfAttachment(data=data, media_type="application/pdf", position=position)


__all__ = ["PdfBounds", "PdfInspection", "inspect_pdf", "load_pdf"]
