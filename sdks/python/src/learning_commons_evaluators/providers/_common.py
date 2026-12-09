"""Helpers shared by the built-in adapters."""

from __future__ import annotations

import base64
import time
from collections.abc import Callable, Sequence
from typing import TypeVar

from learning_commons_evaluators.errors import (
    ISSUES_URL,
    ConfigurationError,
    DependencyId,
    LLMOutputProcessingError,
    LLMRefusalError,
)
from learning_commons_evaluators.providers.base import (
    Attachment,
    Message,
    PdfAttachment,
    Provider,
    ProviderConfig,
)

PartT = TypeVar("PartT")


def require_config(config: ProviderConfig, expected: Provider) -> tuple[str, str]:
    """The model id and API key an adapter needs, or the ``ConfigurationError`` explaining why not.

    The key is demanded here rather than left to the vendor SDK, which would otherwise fall
    back to reading its environment variable: the spec forbids implicit credential reads
    (§3.1), so a missing key must fail with the canonical message before any client exists.
    """
    if config.type is not expected:
        raise ConfigurationError(
            f"{expected.value} adapter received a config for provider {config.type.value!r}."
        )
    if not config.model or not config.model.strip():
        raise ConfigurationError(
            f"model is required for the {expected.value} provider. No default is assumed."
        )
    if config.api_key is None or not config.api_key.strip():
        raise ConfigurationError(f"Missing required credential: {expected.value}_api_key")
    return config.model, config.api_key


def split_system(messages: Sequence[Message]) -> tuple[str | None, list[Message]]:
    """The system prompt, if any, and every other message in order.

    Every vendor takes the system prompt out of band, so the adapters all split the same
    way: the first ``system`` message is it, and any further ``system`` message is dropped
    rather than sent as a user turn.
    """
    system: str | None = None
    rest: list[Message] = []
    for message in messages:
        if message["role"] == "system":
            if system is None:
                system = message["content"]
            continue
        rest.append(message)
    return system, rest


def last_user_turn(messages: Sequence[Message]) -> int:
    """The index of the final user turn, which is where every adapter places attachments.

    Turns before it pass through unchanged, matching the TypeScript SDK.
    """
    for index in range(len(messages) - 1, -1, -1):
        if messages[index]["role"] == "user":
            return index
    raise ValueError("Attachments need a user message to be attached to.")


def around_text(
    text: PartT,
    attachments: Sequence[Attachment],
    part: Callable[[Attachment, str | None], PartT],
) -> list[PartT]:
    """The final user turn's content: each attachment, in array order, before or after the text
    part as its ``position`` says. ``part`` spells one file the way the vendor's API takes it,
    given its name: ``attachment-{n}.pdf`` for a PDF, ``n`` counting PDFs from 1 in the order
    sent (spec §4.3), and None for an image. The caller's file name is never sent.
    """
    before = [a for a in attachments if a.position == "before_text"]
    after = [a for a in attachments if a.position == "after_text"]
    parts: list[PartT] = []
    pdfs = 0
    for attachment in [*before, None, *after]:
        if attachment is None:
            parts.append(text)
            continue
        name = None
        if isinstance(attachment, PdfAttachment):
            pdfs += 1
            name = f"attachment-{pdfs}.pdf"
        parts.append(part(attachment, name))
    return parts


def base64_data(attachment: Attachment) -> str:
    """The attachment's bytes as base64 text, the inline form every vendor's JSON API takes."""
    return base64.b64encode(attachment.data).decode("ascii")


def elapsed_ms(start: float) -> int:
    return int((time.perf_counter() - start) * 1000)


def truncated_output(
    label: str, *, temperature: float | None, max_tokens: int | None
) -> LLMOutputProcessingError:
    """The error for a completion that stopped at the output limit before it was complete.

    At temperature 0 the same request stops at the same place, so resampling it would only
    repeat the cost; it is raised as not retryable. At any other temperature, or with none
    sent (the model's default), a resample may come back shorter, so it is retryable as
    before. Each adapter raises this from the vendor's own stop signal: for structured
    output before it parses the text, because cut-off JSON would otherwise surface as a
    schema error, and for prose because cut-off text would otherwise be returned as if it
    were the whole answer.
    """
    limit = f"max_tokens={max_tokens}" if max_tokens is not None else "its output limit"
    return LLMOutputProcessingError(
        f"{label} stopped at {limit} before its output was complete.",
        retryable=temperature != 0,
    )


def no_structured_output(label: str, detail: str | None) -> LLMOutputProcessingError:
    """The error for a call that completed without a parseable structured payload.

    Refusals and empty completions land here: the dependency answered, so this is the
    model's output failing our contract, which resamples rather than backs off. A cut-off
    completion is :func:`truncated_output` instead, which can name the limit.
    """
    suffix = f" ({detail})" if detail else ""
    return LLMOutputProcessingError(f"{label} returned no structured output{suffix}.")


def refused(
    *,
    dependency: DependencyId,
    model: str | None,
    category: str | None = None,
    explanation: str | None = None,
    request_id: str | None = None,
) -> LLMRefusalError:
    """The error for a call the provider answered by declining to serve it.

    Raised from the vendor's own refusal signal, before the text is read: a refusal is the
    provider's decision about the request, so it must not surface as an empty or malformed
    completion, which would be resampled and billed again. ``category`` and ``explanation``
    are the provider's, passed through unchanged; the message names the provider, model and
    category so the failure is diagnosable without reading the attributes, and leaves out
    whichever of the last two is unknown.
    """
    details = [f"provider: {dependency}"]
    if model:
        details.append(f"model: {model}")
    if category:
        details.append(f"reason reported: {category}")
    return LLMRefusalError(
        f"The model declined this request ({', '.join(details)}). Retrying with the same "
        "input won't change the result. If you believe this input should be accepted, please "
        f"report it at {ISSUES_URL} and include the evaluator name, the category, and the "
        "request ID.",
        dependency=dependency,
        model=model,
        category=category,
        explanation=explanation,
        request_id=request_id,
    )
