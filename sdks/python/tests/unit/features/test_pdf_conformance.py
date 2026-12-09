"""The cross-SDK PDF cases (SDK spec §4.3): every file accepted with the page count the
manifest gives, or refused with exactly its message. The TypeScript SDK runs the same cases."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from learning_commons_evaluators import InputValidationError, PdfAttachment
from learning_commons_evaluators.features.pdf_source import (
    PdfBounds,
    PdfInspection,
    inspect_pdf,
    load_pdf,
)

ROOT = Path(__file__).resolve().parents[4] / "conformance/pdf"
MANIFEST: dict[str, Any] = json.loads((ROOT / "cases.json").read_text(encoding="utf-8"))
BOUNDS = PdfBounds(**{**MANIFEST["bounds"], "formats": tuple(MANIFEST["bounds"]["formats"])})
FIELD: str = MANIFEST["field"]


@pytest.mark.parametrize("case", MANIFEST["cases"], ids=[c["file"] for c in MANIFEST["cases"]])
def test_conformance(case: dict[str, Any]) -> None:
    path = str(ROOT / "files" / case["file"])
    if "error" not in case:
        data = Path(path).read_bytes()
        assert load_pdf(FIELD, path, BOUNDS, position="before_text") == PdfAttachment(
            data=data, media_type="application/pdf", position="before_text"
        )
        assert inspect_pdf(data) == PdfInspection("readable", case["pages"])
    else:
        message = case["error"].replace("{field}", FIELD).replace("{path}", path)
        with pytest.raises(InputValidationError) as raised:
            load_pdf(FIELD, path, BOUNDS, position="before_text")
        assert str(raised.value) == message
