"""Google adapter over the native ``google-genai`` SDK (D10).

Structured output sends the pydantic model's JSON Schema as ``response_json_schema`` with a
JSON MIME type, so Gemini constrains decoding server-side. The raw schema is used rather
than the SDK's ``response_schema`` conversion because that conversion only admits string
enums, and the registry's feedback contracts score with ``enum: [0, 1]``. The completion is
validated here with the same pydantic model, so a payload the schema rejects surfaces as a
pydantic ``ValidationError`` (classified as ``LLMOutputProcessingError`` by
``wrap_provider_error``) rather than as a silently coerced object.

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

from learning_commons_evaluators.errors import ConfigurationError
from learning_commons_evaluators.providers._common import (
    around_text,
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
    Provider,
    ProviderConfig,
    TextGenerationResponse,
    TokenUsage,
    provider_label,
)

if TYPE_CHECKING:
    from google.genai import Client

T = TypeVar("T", bound=BaseModel)

# Gemini's turn roles; the protocol's ``assistant`` is Gemini's ``model``.
_ROLES = {"user": "user", "assistant": "model"}

#: The first google-genai whose ``ThinkingLevel`` has every level config.schema.json admits
#: for Google. 1.51.0 added ``thinking_level`` with LOW and HIGH; 1.56.0 added MINIMAL and
#: MEDIUM.
THINKING_LEVEL_SINCE = "1.56.0"


def check_reasoning_effort(effort: str) -> None:
    """Refuse an effort the installed google-genai cannot send, naming the release that can.

    The package's floor predates ``thinking_level``, and its config models reject a key
    they do not declare, so an older install would fail every call. Checked against the
    installed ``ThinkingLevel`` rather than a version number, so it holds for any release.
    """
    from google.genai import types

    levels = getattr(types, "ThinkingLevel", None)
    if levels is not None and effort.upper() in levels.__members__:
        return
    from importlib.metadata import version

    raise ConfigurationError(
        f'Reasoning effort "{effort}" cannot be sent as thinking_level by the installed '
        f"google-genai {version('google-genai')}. Upgrade to google-genai "
        f"{THINKING_LEVEL_SINCE} or later, the first release with every thinking level: "
        f'pip install "google-genai>={THINKING_LEVEL_SINCE}"'
    )


def _finish_reason(response: Any) -> str | None:
    """The first candidate's finish reason as its name (``"MAX_TOKENS"``), or ``None``."""
    candidates = getattr(response, "candidates", None) or []
    finish = getattr(candidates[0], "finish_reason", None) if candidates else None
    return None if finish is None else str(getattr(finish, "value", finish))


class GoogleProvider:
    """``LLMProvider`` for Google Gemini models."""

    supports_attachments = True
    supports_pdf_attachments = True

    def __init__(self, config: ProviderConfig, *, client: Client | None = None) -> None:
        model, api_key = require_config(config, Provider.GOOGLE)
        self._model = model
        self.label = provider_label(Provider.GOOGLE, model)
        #: A client the caller handed in, used for every call and never closed: its owner
        #: decides its lifetime.
        self._client = client
        self._new_client: Callable[[], Client] | None = None
        if client is None:
            from google.genai import Client, types

            # ``attempts`` counts the original request, so ``max_retries`` retries is one
            # more; 1 disables retrying, matching the other SDKs' ``max_retries=0``.
            self._new_client = partial(
                Client,
                api_key=api_key,
                http_options=types.HttpOptions(
                    retry_options=types.HttpRetryOptions(attempts=config.max_retries + 1)
                ),
            )

    @asynccontextmanager
    async def _session(self) -> AsyncIterator[Client]:
        """The client for one call: the injected one, or a new one closed on the way out."""
        if self._new_client is None:
            assert self._client is not None
            yield self._client
            return
        client = self._new_client()
        try:
            yield client
        finally:
            # A client holds a pool per transport, and closing the async one leaves the
            # sync one open, so both are closed, the sync one even if the async one fails.
            try:
                await client.aio.aclose()
            finally:
                client.close()

    def _request(
        self,
        messages: Sequence[Message],
        temperature: float | None,
        max_tokens: int | None,
        schema: type[BaseModel] | None,
        attachments: Sequence[Attachment] = (),
        reasoning_effort: str | None = None,
    ) -> dict[str, Any]:
        from google.genai import types

        system, rest = split_system(messages)
        config: dict[str, Any] = {}
        if system is not None:
            config["system_instruction"] = system
        # A None temperature means "send nothing" — see config.schema.json.
        if temperature is not None:
            config["temperature"] = temperature
        if max_tokens is not None:
            config["max_output_tokens"] = max_tokens
        # Unset sends nothing, which leaves the model at its default thinking.
        if reasoning_effort is not None:
            check_reasoning_effort(reasoning_effort)
            config["thinking_config"] = {"thinking_level": reasoning_effort}
        if schema is not None:
            config["response_mime_type"] = "application/json"
            config["response_json_schema"] = schema.model_json_schema()
        contents = [
            types.Content(role=_ROLES[m["role"]], parts=[types.Part.from_text(text=m["content"])])
            for m in rest
        ]
        if attachments:
            # Each file, image or PDF, is an inline-data part: the bytes plus their media type.
            index = last_user_turn(rest)
            contents[index] = types.Content(
                role="user",
                parts=around_text(
                    types.Part.from_text(text=rest[index]["content"]),
                    attachments,
                    lambda a, _name: types.Part.from_bytes(data=a.data, mime_type=a.media_type),
                ),
            )
        return {
            "model": self._model,
            "contents": contents,
            "config": types.GenerateContentConfig(**config),
        }

    @staticmethod
    def _usage(response: Any) -> TokenUsage:
        usage = getattr(response, "usage_metadata", None)
        return TokenUsage(
            input_tokens=getattr(usage, "prompt_token_count", 0) or 0,
            output_tokens=getattr(usage, "candidates_token_count", 0) or 0,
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
        request = self._request(
            messages, temperature, max_tokens, schema, attachments, reasoning_effort
        )
        async with self._session() as client:
            response = await client.aio.models.generate_content(**request)
        # The SDK only populates ``parsed`` for its own ``response_schema`` path; with a raw
        # JSON schema the text is the payload, and the model validates it.
        parsed = response.parsed
        if not isinstance(parsed, schema):
            # Checked before the text is validated, so cut-off JSON is reported as
            # truncated rather than as a schema error.
            if _finish_reason(response) == "MAX_TOKENS":
                raise truncated_output(self.label, temperature=temperature, max_tokens=max_tokens)
            text = response.text
            if text is None or not text.strip():
                # Safety blocks and empty candidates end with no text; the finish reason
                # of the first candidate says which, when there is one.
                candidates = getattr(response, "candidates", None) or []
                reason = getattr(candidates[0], "finish_reason", None) if candidates else None
                raise no_structured_output(self.label, str(reason) if reason else None)
            parsed = schema.model_validate_json(text)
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
        request = self._request(
            messages, temperature, max_tokens, None, reasoning_effort=reasoning_effort
        )
        async with self._session() as client:
            response = await client.aio.models.generate_content(**request)
        # A completion cut off at the output limit would otherwise read as the whole answer.
        if _finish_reason(response) == "MAX_TOKENS":
            raise truncated_output(self.label, temperature=temperature, max_tokens=max_tokens)
        return TextGenerationResponse(
            text=response.text or "",
            usage=self._usage(response),
            latency_ms=elapsed_ms(start),
        )


__all__ = ["GoogleProvider", "THINKING_LEVEL_SINCE", "check_reasoning_effort"]
