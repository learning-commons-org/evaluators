"""Where each adapter puts image and PDF attachments: on the final user turn, before or after its text.

The three vendors spell an inline image three ways — an OpenAI ``input_image`` data URL, an
Anthropic base64 ``image`` block, a Gemini inline-data part — and every one of them must
land in the same place, carry the same bytes and media type, and leave every other turn,
and every text-only request, exactly as it was.
"""

from __future__ import annotations

import base64
from dataclasses import replace
from typing import Any

import pytest

from learning_commons_evaluators.providers import (
    Attachment,
    ImageAttachment,
    Message,
    PdfAttachment,
)
from learning_commons_evaluators.providers._common import around_text, last_user_turn
from tests.unit.providers import test_anthropic_sdk, test_google_genai, test_openai_sdk

PNG = ImageAttachment(
    data=b"\x89PNG first image bytes", media_type="image/png", position="before_text"
)
JPEG = ImageAttachment(
    data=b"\xff\xd8\xff second image bytes", media_type="image/jpeg", position="before_text"
)
WEBP = ImageAttachment(
    data=b"RIFF third image bytes", media_type="image/webp", position="after_text"
)
PDF = PdfAttachment(
    data=b"%PDF-1.7 document bytes", media_type="application/pdf", position="after_text"
)
#: Out of position order, so a test sees array order kept within each side of the text.
MIXED = [replace(PNG, position="after_text"), JPEG, WEBP]
#: A PDF after the text listed before one ahead of it: names follow the order sent.
TWO_PDFS: list[Attachment] = [PDF, PNG, replace(PDF, position="before_text")]

CONVERSATION: list[Message] = [
    {"role": "system", "content": "You are a reviewer."},
    {"role": "user", "content": "first"},
    {"role": "assistant", "content": "reply"},
    {"role": "user", "content": "second"},
]

SYSTEM_ONLY: list[Message] = [{"role": "system", "content": "You are a reviewer."}]


def b64(attachment: Attachment) -> str:
    return base64.b64encode(attachment.data).decode("ascii")


def test_the_last_user_turn_is_found_behind_a_trailing_assistant_turn() -> None:
    # Every adapter places images through this index, so a conversation ending on an
    # assistant turn must still put them on the user turn before it, not on the reply.
    assert last_user_turn([*CONVERSATION[1:], {"role": "assistant", "content": "prefill"}]) == 2


def test_each_image_goes_before_or_after_the_text_as_its_position_says_in_array_order() -> None:
    # The one rule every adapter places through, as the TypeScript provider orders its parts.
    assert around_text("text", MIXED, lambda a, name: a.media_type) == [
        "image/jpeg",
        "text",
        "image/png",
        "image/webp",
    ]


def test_each_pdf_is_named_by_its_place_among_the_pdfs_sent() -> None:
    # Images have no name; the caller's file name is never sent (spec §4.3).
    assert around_text("text", TWO_PDFS, lambda a, name: name or a.media_type) == [
        "image/png",
        "attachment-1.pdf",
        "text",
        "attachment-2.pdf",
    ]


class TestOpenAI:
    def call(self, client: Any) -> dict[str, Any]:
        return dict(client.responses.with_raw_response.parse.await_args.kwargs)

    async def run(self, messages: list[Message], **kwargs: Any) -> dict[str, Any]:
        client = test_openai_sdk._client(parsed=test_openai_sdk._Verdict(score=1, reasoning="r"))
        await test_openai_sdk._adapter(client).generate_structured(
            messages, test_openai_sdk._Verdict, **kwargs
        )
        return self.call(client)

    def test_declares_attachment_support(self) -> None:
        assert test_openai_sdk._adapter(test_openai_sdk._client()).supports_attachments is True

    async def test_places_images_on_the_last_user_turn_ahead_of_its_text(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=[PNG, JPEG])
        assert kwargs["instructions"] == "You are a reviewer."
        assert kwargs["input"] == [
            {"role": "user", "content": "first"},
            {"role": "assistant", "content": "reply"},
            {
                "role": "user",
                "content": [
                    {
                        "type": "input_image",
                        "image_url": f"data:image/png;base64,{b64(PNG)}",
                        "detail": "auto",
                    },
                    {
                        "type": "input_image",
                        "image_url": f"data:image/jpeg;base64,{b64(JPEG)}",
                        "detail": "auto",
                    },
                    {"type": "input_text", "text": "second"},
                ],
            },
        ]

    async def test_places_each_image_before_or_after_the_text_as_its_position_says(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=MIXED)
        assert [part["type"] for part in kwargs["input"][-1]["content"]] == [
            "input_image",
            "input_text",
            "input_image",
            "input_image",
        ]
        assert [part.get("image_url", "")[:16] for part in kwargs["input"][-1]["content"]] == [
            "data:image/jpeg;",
            "",
            "data:image/png;b",
            "data:image/webp;",
        ]

    def test_declares_pdf_attachment_support(self) -> None:
        adapter = test_openai_sdk._adapter(test_openai_sdk._client())
        assert adapter.supports_pdf_attachments is True

    async def test_sends_a_pdf_as_an_input_file_where_its_position_says(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=[PNG, PDF])
        assert kwargs["input"][-1]["content"][1:] == [
            {"type": "input_text", "text": "second"},
            {
                "type": "input_file",
                "filename": "attachment-1.pdf",
                "file_data": f"data:application/pdf;base64,{b64(PDF)}",
            },
        ]

    async def test_names_pdfs_in_the_order_sent_whatever_their_positions(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=TWO_PDFS)
        content = kwargs["input"][-1]["content"]
        assert [part.get("filename", part["type"]) for part in content] == [
            "input_image",
            "attachment-1.pdf",
            "input_text",
            "attachment-2.pdf",
        ]

    async def test_sends_a_text_only_request_exactly_as_before(self) -> None:
        kwargs = await self.run(CONVERSATION)
        assert kwargs["input"][-1] == {"role": "user", "content": "second"}

    async def test_refuses_attachments_with_no_user_turn_to_carry_them(self) -> None:
        with pytest.raises(ValueError, match="need a user message"):
            await self.run(SYSTEM_ONLY, attachments=[PNG])


class TestAnthropic:
    async def run(self, messages: list[Message], **kwargs: Any) -> dict[str, Any]:
        client = test_anthropic_sdk._client(parsed=test_anthropic_sdk._Verdict(aligned=True))
        await test_anthropic_sdk._adapter(client).generate_structured(
            messages, test_anthropic_sdk._Verdict, **kwargs
        )
        return dict(client.messages.create.await_args.kwargs)

    def test_declares_attachment_support(self) -> None:
        adapter = test_anthropic_sdk._adapter(test_anthropic_sdk._client())
        assert adapter.supports_attachments is True

    async def test_places_images_on_the_last_user_turn_ahead_of_its_text(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=[PNG, JPEG])
        assert kwargs["system"] == "You are a reviewer."
        assert kwargs["messages"] == [
            {"role": "user", "content": "first"},
            {"role": "assistant", "content": "reply"},
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": "image/png", "data": b64(PNG)},
                    },
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": "image/jpeg", "data": b64(JPEG)},
                    },
                    {"type": "text", "text": "second"},
                ],
            },
        ]

    async def test_places_each_image_before_or_after_the_text_as_its_position_says(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=MIXED)
        content = kwargs["messages"][-1]["content"]
        assert [part.get("source", {}).get("media_type", part["type"]) for part in content] == [
            "image/jpeg",
            "text",
            "image/png",
            "image/webp",
        ]

    def test_declares_pdf_attachment_support(self) -> None:
        adapter = test_anthropic_sdk._adapter(test_anthropic_sdk._client())
        assert adapter.supports_pdf_attachments is True

    async def test_sends_a_pdf_as_a_document_block_where_its_position_says(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=[PNG, PDF])
        assert kwargs["messages"][-1]["content"][1:] == [
            {"type": "text", "text": "second"},
            {
                "type": "document",
                "source": {"type": "base64", "media_type": "application/pdf", "data": b64(PDF)},
                "title": "attachment-1.pdf",
            },
        ]

    async def test_titles_pdfs_in_the_order_sent_whatever_their_positions(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=TWO_PDFS)
        content = kwargs["messages"][-1]["content"]
        assert [part.get("title", part["type"]) for part in content] == [
            "image",
            "attachment-1.pdf",
            "text",
            "attachment-2.pdf",
        ]

    async def test_sends_a_text_only_request_exactly_as_before(self) -> None:
        kwargs = await self.run(CONVERSATION)
        assert kwargs["messages"][-1] == {"role": "user", "content": "second"}

    async def test_refuses_attachments_with_no_user_turn_to_carry_them(self) -> None:
        with pytest.raises(ValueError, match="need a user message"):
            await self.run(SYSTEM_ONLY, attachments=[PNG])


class TestGoogle:
    async def run(self, messages: list[Message], **kwargs: Any) -> Any:
        client = test_google_genai._client(text='{"grade_band": "2-3", "met": 0}')
        await test_google_genai._adapter(client).generate_structured(
            messages, test_google_genai._Verdict, **kwargs
        )
        return client.aio.models.generate_content.await_args.kwargs

    def test_declares_attachment_support(self) -> None:
        adapter = test_google_genai._adapter(test_google_genai._client())
        assert adapter.supports_attachments is True

    async def test_places_images_on_the_last_user_turn_ahead_of_its_text(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=[PNG, JPEG])
        assert kwargs["config"].system_instruction == "You are a reviewer."
        first, reply, last = kwargs["contents"]
        assert (first.role, [p.text for p in first.parts]) == ("user", ["first"])
        assert (reply.role, [p.text for p in reply.parts]) == ("model", ["reply"])
        assert last.role == "user"
        images, text = last.parts[:2], last.parts[2]
        assert [(p.inline_data.data, p.inline_data.mime_type) for p in images] == [
            (PNG.data, "image/png"),
            (JPEG.data, "image/jpeg"),
        ]
        assert text.text == "second"
        assert len(last.parts) == 3

    async def test_places_each_image_before_or_after_the_text_as_its_position_says(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=MIXED)
        parts = kwargs["contents"][-1].parts
        assert [p.inline_data.mime_type if p.inline_data else p.text for p in parts] == [
            "image/jpeg",
            "second",
            "image/png",
            "image/webp",
        ]

    def test_declares_pdf_attachment_support(self) -> None:
        adapter = test_google_genai._adapter(test_google_genai._client())
        assert adapter.supports_pdf_attachments is True

    async def test_sends_a_pdf_as_inline_data_where_its_position_says(self) -> None:
        kwargs = await self.run(CONVERSATION, attachments=[PNG, PDF])
        image, text, pdf = kwargs["contents"][-1].parts
        assert (image.inline_data.mime_type, text.text) == ("image/png", "second")
        assert (pdf.inline_data.data, pdf.inline_data.mime_type) == (PDF.data, "application/pdf")

    async def test_sends_a_text_only_request_exactly_as_before(self) -> None:
        kwargs = await self.run(CONVERSATION)
        [part] = kwargs["contents"][-1].parts
        assert part.text == "second"
        assert part.inline_data is None

    async def test_refuses_attachments_with_no_user_turn_to_carry_them(self) -> None:
        with pytest.raises(ValueError, match="need a user message"):
            await self.run(SYSTEM_ONLY, attachments=[PNG])
