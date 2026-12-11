"""OpenAI adapter over the native ``openai`` SDK (D10).

Structured output uses the Responses API's ``parse`` with a pydantic model as
``text_format``: the SDK sends the model's JSON schema in strict mode and validates the
completion against it, so a payload the schema rejects surfaces as a typed failure rather
than a coerced object.

Each call builds its own client and closes it before returning; see
:class:`~learning_commons_evaluators.providers.base.LLMProvider` for why.
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from functools import partial
from typing import TYPE_CHECKING, Any, TypeVar

from pydantic import BaseModel

from learning_commons_evaluators.providers._common import (
    around_text,
    base64_data,
    elapsed_ms,
    last_user_turn,
    no_structured_output,
    require_config,
    split_system,
    truncated_output,
)
from learning_commons_evaluators.providers.base import (
    Attachment,
    LLMResponse,
    Message,
    PdfAttachment,
    Provider,
    ProviderConfig,
    TextGenerationResponse,
    TokenUsage,
    provider_label,
)

if TYPE_CHECKING:
    from openai import AsyncOpenAI

T = TypeVar("T", bound=BaseModel)


def _part(attachment: Attachment, name: str | None) -> dict[str, Any]:
    """One attachment as a Responses API content part, its bytes inline as a base64 data URL.

    An image is an ``input_image``, with ``detail`` the API's own default, written out because
    the SDK's type requires it; the TypeScript SDK sends none and so gets the same. A PDF is an
    ``input_file``, which the API reads as text plus page images; it requires a filename.
    """
    data_url = f"data:{attachment.media_type};base64,{base64_data(attachment)}"
    if isinstance(attachment, PdfAttachment):
        return {"type": "input_file", "filename": name, "file_data": data_url}
    return {"type": "input_image", "image_url": data_url, "detail": "auto"}


class OpenAIProvider:
    """``LLMProvider`` for OpenAI models."""

    supports_attachments = True
    supports_pdf_attachments = True

    def __init__(self, config: ProviderConfig, *, client: AsyncOpenAI | None = None) -> None:
        model, api_key = require_config(config, Provider.OPENAI)
        self._model = model
        self.label = provider_label(Provider.OPENAI, model)
        #: A client the caller handed in, used for every call and never closed: its owner
        #: decides its lifetime.
        self._client = client
        self._new_client: Callable[[], AsyncOpenAI] | None = None
        if client is None:
            from openai import AsyncOpenAI

            self._new_client = partial(AsyncOpenAI, api_key=api_key, max_retries=config.max_retries)

    @asynccontextmanager
    async def _session(self) -> AsyncIterator[AsyncOpenAI]:
        """The client for one call: the injected one, or a new one closed on the way out."""
        if self._new_client is None:
            assert self._client is not None
            yield self._client
            return
        async with self._new_client() as client:
            yield client

    def _request(
        self,
        messages: Sequence[Message],
        temperature: float | None,
        max_tokens: int | None,
        attachments: Sequence[Attachment] = (),
        reasoning_effort: str | None = None,
    ) -> dict[str, Any]:
        from openai import omit

        system, rest = split_system(messages)
        turns: list[dict[str, Any]] = [{"role": m["role"], "content": m["content"]} for m in rest]
        if attachments:
            index = last_user_turn(rest)
            turns[index]["content"] = around_text(
                {"type": "input_text", "text": rest[index]["content"]}, attachments, _part
            )
        return {
            "model": self._model,
            "input": turns,
            "instructions": system if system is not None else omit,
            # A None temperature means "send nothing" — see config.schema.json for which
            # models require that.
            "temperature": temperature if temperature is not None else omit,
            "max_output_tokens": max_tokens if max_tokens is not None else omit,
            # Omitted when unset, which leaves a reasoning model at its default; a model that
            # does not reason rejects the parameter.
            "reasoning": {"effort": reasoning_effort} if reasoning_effort is not None else omit,
        }

    @staticmethod
    def _usage(response: Any) -> TokenUsage:
        usage = getattr(response, "usage", None)
        return TokenUsage(
            input_tokens=getattr(usage, "input_tokens", 0) or 0,
            output_tokens=getattr(usage, "output_tokens", 0) or 0,
        )

    async def generate_structured(
        self,
        messages: Sequence[Message],
        schema: type[T],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        attachments: Sequence[Attachment] = (),
        reasoning_effort: str | None = None,
    ) -> LLMResponse[T]:
        start = time.perf_counter()
        async with self._session() as client:
            # The raw response first, so a completion cut off at the output limit is caught
            # from its status before ``parse`` validates the cut-off JSON, which would
            # surface as a schema error instead.
            raw = await client.responses.with_raw_response.parse(
                text_format=schema,
                **self._request(messages, temperature, max_tokens, attachments, reasoning_effort),
            )
            # The async client's raw form is a LegacyAPIResponse: the body is already read,
            # and ``parse`` is synchronous.
            body = raw.http_response.json()
            details = body.get("incomplete_details") if isinstance(body, dict) else None
            if isinstance(details, dict) and details.get("reason") == "max_output_tokens":
                raise truncated_output(self.label, temperature=temperature, max_tokens=max_tokens)
            response = raw.parse()
        parsed = response.output_parsed
        if parsed is None:
            # A refusal or an incomplete completion leaves nothing to parse; the SDK reports
            # why on ``incomplete_details`` when it knows.
            details = getattr(response, "incomplete_details", None)
            reason = getattr(details, "reason", None)
            raise no_structured_output(self.label, reason or getattr(response, "status", None))
        return LLMResponse(
            data=parsed,
            model=self._model,
            usage=self._usage(response),
            latency_ms=elapsed_ms(start),
        )

    async def generate_text(
        self,
        messages: Sequence[Message],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        reasoning_effort: str | None = None,
    ) -> TextGenerationResponse:
        start = time.perf_counter()
        async with self._session() as client:
            response = await client.responses.create(
                **self._request(
                    messages, temperature, max_tokens, reasoning_effort=reasoning_effort
                )
            )
        # A completion cut off at the output limit is incomplete, and its text would read as
        # the whole answer.
        details = getattr(response, "incomplete_details", None)
        if getattr(details, "reason", None) == "max_output_tokens":
            raise truncated_output(self.label, temperature=temperature, max_tokens=max_tokens)
        return TextGenerationResponse(
            text=response.output_text,
            usage=self._usage(response),
            latency_ms=elapsed_ms(start),
        )


__all__ = ["OpenAIProvider"]
