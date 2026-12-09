"""A PDF attachment, sent to a real model of each provider.

The unit wire tests show where each adapter puts a PDF; these show each vendor reads it as
a document. The fixture's pages each say "Page N", so a model that answers without reading
the file cannot get both fields right.

    RUN_INTEGRATION_TESTS=1 pytest tests/integration/test_pdf_attachment.py

A provider whose key is not set is skipped.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel

from learning_commons_evaluators.providers import (
    PdfAttachment,
    Provider,
    ProviderConfig,
    create_provider,
)

pytestmark = pytest.mark.integration

PDF = (Path(__file__).resolve().parents[1] / "fixtures/pdfs/3-pages.pdf").read_bytes()


class Answer(BaseModel):
    page_count: int
    page_two_text: str


@pytest.mark.parametrize(
    ("provider", "model", "key"),
    [
        (Provider.OPENAI, "gpt-5.5", "OPENAI_API_KEY"),
        (Provider.ANTHROPIC, "claude-haiku-5-5", "ANTHROPIC_API_KEY"),
        (Provider.GOOGLE, "gemini-3.8-flash", "GOOGLE_API_KEY"),
    ],
)
async def test_reads_the_attached_document(provider: Provider, model: str, key: str) -> None:
    api_key = os.environ.get(key)
    if not api_key:
        pytest.skip(f"{key} is not set")
    # Passed as single_step passes it: the protocol leaves the parameter to the adapters
    # that declare support, so a custom provider written before attachments still conforms.
    attached: dict[str, Any] = {
        "attachments": [
            PdfAttachment(data=PDF, media_type="application/pdf", position="before_text")
        ]
    }
    adapter = create_provider(ProviderConfig(type=provider, model=model, api_key=api_key))
    response = await adapter.generate_structured(
        [
            {
                "role": "system",
                "content": "Answer in the JSON shape requested, from the attached document only.",
            },
            {
                "role": "user",
                "content": "How many pages does the attached PDF have, and what text is on "
                "its second page?",
            },
        ],
        Answer,
        **attached,
    )
    assert response.data.page_count == 3
    assert "Page 2" in response.data.page_two_text
