"""What the shared cases in sdks/conformance/pdf cannot express: the error paths around the
checks. test_pdf_conformance.py runs those cases."""

from __future__ import annotations

import sys
from dataclasses import replace
from pathlib import Path

import pytest

from learning_commons_evaluators import InputValidationError, PdfAttachment
from learning_commons_evaluators.features.pdf_source import PdfBounds, load_pdf

BOUNDS = PdfBounds(
    formats=("application/pdf",),
    detect="signature",
    min_bytes=64,
    max_bytes=16 * 1024 * 1024,
    min_pages=1,
    max_pages=3,
)
FIXTURE = Path(__file__).resolve().parents[2] / "fixtures/pdfs/3-pages.pdf"


class TestLoadPdf:
    def file(self, tmp_path: Path, name: str, data: bytes) -> str:
        path = tmp_path / name
        path.write_bytes(data)
        return str(path)

    def test_refuses_every_file_when_the_bounds_accept_no_pdf_format(self, tmp_path: Path) -> None:
        path = self.file(tmp_path, "three.pdf", FIXTURE.read_bytes())
        load_pdf("f", path, BOUNDS, position="before_text")
        with pytest.raises(InputValidationError, match="not a readable PDF"):
            load_pdf("f", path, replace(BOUNDS, formats=()), position="before_text")

    def test_refuses_a_directory_or_a_missing_path_as_every_attachment_kind_does(
        self, tmp_path: Path
    ) -> None:
        # Windows refuses to open a directory at all, so it never reaches the file-type check.
        reason = "could not read file" if sys.platform == "win32" else "is not a regular file"
        with pytest.raises(InputValidationError, match=reason):
            load_pdf("f", str(tmp_path), BOUNDS, position="before_text")
        with pytest.raises(InputValidationError, match=r"^f: could not read file"):
            load_pdf("f", str(tmp_path / "missing.pdf"), BOUNDS, position="before_text")

    def test_returns_the_exact_bytes_it_read_where_the_contract_places_them(
        self, tmp_path: Path
    ) -> None:
        data = FIXTURE.read_bytes()
        path = self.file(tmp_path, "w.dat", data)
        assert load_pdf("f", path, BOUNDS, position="after_text") == PdfAttachment(
            data=data, media_type="application/pdf", position="after_text"
        )
