"""Write the PDF conformance corpus: every file ``cases.json`` names.

Most files are written byte by byte, so the bytes are the same on every run. The encrypted
ones come from pypdf, whose encryption salts each file, so those bytes change whenever they
are regenerated; their outcome does not.

    sdks/python/.venv/bin/python -I sdks/conformance/pdf/generate.py

pypdf, and ``cryptography`` for AES, come from the Python SDK's development environment.
The encrypted files are written only when missing, so a run leaves them as they are;
delete one to write it afresh.
"""

from __future__ import annotations

import io
import json
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILES = HERE / "files"

MAX_BYTES: int = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))["bounds"][
    "max_bytes"
]


def pdf(objects: list[bytes], *, prefix: bytes = b"", trailer: bytes = b"") -> bytes:
    """A PDF of ``objects``, numbered from 1, object 1 its catalog, with a classic
    cross-reference table whose offsets count ``prefix``."""
    out = bytearray(prefix + b"%PDF-1.7\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R%s >>\n" % (len(objects) + 1, trailer)
    out += b"startxref\n%d\n%%%%EOF\n" % xref
    return bytes(out)


def stream(dictionary: bytes, data: bytes) -> bytes:
    return b"<< %s /Length %d >>\nstream\n" % (dictionary, len(data)) + data + b"\nendstream"


def pages(count: int) -> list[bytes]:
    """A catalog and a page tree of ``count`` pages."""
    listed = b" ".join(b"%d 0 R" % (3 + i) for i in range(count))
    return [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [%s] /Count %d >>" % (listed, count),
        *[b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"] * count,
    ]


TWO_PAGES = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
]


def object_stream(held: list[tuple[int, bytes]]) -> bytes:
    """An object stream holding ``held``, (number, object) pairs, Flate-compressed."""
    offsets, body = [], b""
    for _, item in held:
        offsets.append(len(body))
        body += item + b"\n"
    index = b" ".join(b"%d %d" % (n, o) for (n, _), o in zip(held, offsets)) + b"\n"
    return stream(
        b"/Type /ObjStm /N %d /First %d /Filter /FlateDecode" % (len(held), len(index)),
        zlib.compress(index + body),
    )


def with_xref_stream(top: bytes, number: int, compressed: dict[int, tuple[int, int]]) -> bytes:
    """A PDF whose one top-level object, ``number``, is ``top``, and whose other objects
    are ``compressed``, each mapped to (object stream, index), through a cross-reference stream."""
    out = bytearray(b"%PDF-1.7\n")
    top_at = len(out)
    out += b"%d 0 obj\n" % number + top + b"\nendobj\n"
    xref_number = number + 1
    xref_at = len(out)
    rows = [struct.pack(">BIH", 0, 0, 65535)]
    for n in range(1, xref_number + 1):
        if n in compressed:
            rows.append(struct.pack(">BIH", 2, *compressed[n]))
        else:
            rows.append(struct.pack(">BIH", 1, top_at if n == number else xref_at, 0))
    xref = stream(
        b"/Type /XRef /Size %d /W [1 4 2] /Root 1 0 R /Filter /FlateDecode" % (xref_number + 1),
        zlib.compress(b"".join(rows)),
    )
    out += b"%d 0 obj\n" % xref_number + xref + b"\nendobj\n"
    out += b"startxref\n%d\n%%%%EOF\n" % xref_at
    return bytes(out)


def object_streams() -> bytes:
    """Two pages whose page tree lives in a compressed object stream, indexed by a
    cross-reference stream, as PDF 1.5+ writers save it."""
    held = list(enumerate(TWO_PAGES, start=1))
    return with_xref_stream(object_stream(held), 5, {n: (5, i) for i, (n, _) in enumerate(held)})


def png() -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    header = struct.pack(">IIBBBBB", 4, 4, 8, 2, 0, 0, 0)
    pixels = zlib.compress(b"".join(b"\x00" + b"\x80\x80\x80" * 4 for _ in range(4)))
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")
    )


def encrypted(user_password: str, algorithm: str) -> bytes:
    """A one-page PDF encrypted by pypdf."""
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(612, 792)
    writer.encrypt(user_password=user_password, owner_password="owner", algorithm=algorithm)
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


#: Written by pypdf, only when missing: (user password, algorithm).
ENCRYPTED = {
    "encrypted-rc4-no-password.pdf": ("", "RC4-128"),
    "encrypted-aes-no-password.pdf": ("", "AES-256"),
    "encrypted-aes-with-password.pdf": ("secret", "AES-128"),
}


def trailer_at(data: bytes, from_end: int) -> bytes:
    """``data`` with bytes after ``%%EOF``, so that ``startxref`` starts ``from_end`` bytes
    before the end of the file."""
    tail = len(data) - data.rindex(b"startxref")
    return data + b" " * (from_end - tail - 1) + b"\n"


def build() -> dict[str, bytes]:
    three = pdf(pages(3))
    one = pdf(pages(1))
    return {
        # Accepted.
        "one-page.pdf": one,
        "three-pages.pdf": three,
        "object-streams.pdf": object_streams(),
        "header-at-1019.pdf": pdf(pages(1), prefix=b" " * 1019),
        "lying-count.pdf": pdf(pages(2)).replace(b"/Count 2", b"/Count 1"),
        "trailer-at-1024-from-end.pdf": trailer_at(one, 1024),
        "encrypt-null.pdf": pdf(pages(1), trailer=b" /Encrypt null"),
        "encrypt-missing-object.pdf": pdf(pages(1), trailer=b" /Encrypt 9 0 R"),
        # Size and page bounds.
        "too-small.pdf": b"%PDF-1.7\n%%EOF\n",
        "too-large.pdf": one + b"%" + b" " * (MAX_BYTES - len(one)) + b"\n",
        "four-pages.pdf": pdf(pages(4)),
        "no-pages.pdf": pdf(pages(0)),
        # Not a PDF.
        "header-at-1020.pdf": pdf(pages(1), prefix=b" " * 1020),
        "image-named-pdf.pdf": png(),
        "bare-header.pdf": b"%PDF-1.7\n%" + b" " * 64 + b"\n",
        "trailer-at-1025-from-end.pdf": trailer_at(one, 1025),
        "truncated.pdf": one[: one.index(b"xref")],
        # Encrypted, besides the pypdf-written ones.
        "encrypted-certificate.pdf": pdf(
            [
                *pages(1),
                b"<< /Filter /Adobe.PubSec /SubFilter /adbe.pkcs7.s5 /V 4 /Recipients [<00>] >>",
            ],
            trailer=b" /Encrypt 4 0 R /ID [<01> <01>]",
        ),
    }


def main() -> None:
    FILES.mkdir(exist_ok=True)
    files = build()
    for stale in FILES.glob("*.pdf"):
        if stale.name not in files and stale.name not in ENCRYPTED:
            stale.unlink()
    for name, data in files.items():
        (FILES / name).write_bytes(data)
    for name, (user_password, algorithm) in ENCRYPTED.items():
        if not (FILES / name).exists():
            (FILES / name).write_bytes(encrypted(user_password, algorithm))
    print(f"{len(list(FILES.glob('*.pdf')))} files in {FILES}")


if __name__ == "__main__":
    main()
