"""The provider protocol every LLM adapter implements (D10), mirroring the TypeScript SDK's ``providers/base.ts``.

An evaluator talks to a model through :class:`LLMProvider` and nothing else. The three
built-in adapters (:mod:`.openai_sdk`, :mod:`.anthropic_sdk`, :mod:`.google_genai`) each
own their vendor's structured-output mechanism behind this one interface, and a caller may
inject any object satisfying it.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum
from typing import Generic, Literal, Protocol, TypedDict, TypeVar, runtime_checkable

from pydantic import BaseModel

from learning_commons_evaluators.errors import PROVIDER_DEPENDENCIES, DependencyId

T = TypeVar("T", bound=BaseModel)


class Provider(str, Enum):
    """The closed set of supported LLM providers (SDK spec §3.3).

    A ``str`` subclass so it compares and serialises as the canonical value, which is also
    what a contract's ``model.provider`` declares.
    """

    OPENAI = "openai"
    GOOGLE = "google"
    ANTHROPIC = "anthropic"


class Message(TypedDict):
    """One turn of an LLM conversation."""

    role: Literal["system", "user", "assistant"]
    content: str


#: Image formats every supported vendor accepts natively.
ImageMediaType = Literal["image/png", "image/jpeg", "image/webp"]

#: Where an attachment goes on the final user turn, relative to its text; the contract declares it.
AttachmentPosition = Literal["before_text", "after_text"]


@dataclass(frozen=True)
class ImageAttachment:
    """An image the model is asked to read alongside the prompt text.

    Passed to :meth:`LLMProvider.generate_structured` as ``attachments`` rather than inside a
    message, so that text-only providers, including caller-supplied ones, keep their
    ``content: str`` contract unchanged. A provider that can attach images says so with a
    ``supports_attachments = True`` attribute; one that does not is refused before any call
    rather than silently sent text alone.
    """

    data: bytes
    media_type: ImageMediaType
    position: AttachmentPosition


#: A PDF's media type.
PdfMediaType = Literal["application/pdf"]


@dataclass(frozen=True)
class PdfAttachment:
    """A PDF the model is asked to read alongside the prompt text.

    Passed only to a provider with a ``supports_pdf_attachments = True`` attribute, so one
    built for images alone is never handed a document it would drop.
    """

    data: bytes
    media_type: PdfMediaType
    position: AttachmentPosition


#: A file attached to the final user turn.
Attachment = ImageAttachment | PdfAttachment


@dataclass(frozen=True)
class TokenUsage:
    """Token counts for one model call."""

    input_tokens: int
    output_tokens: int


@dataclass(frozen=True)
class LLMResponse(Generic[T]):
    """A structured completion: the parsed payload plus what it cost."""

    data: T
    #: The model id the adapter was configured with.
    model: str
    usage: TokenUsage
    latency_ms: int


@dataclass(frozen=True)
class TextGenerationResponse:
    """A plain-text completion plus what it cost."""

    text: str
    usage: TokenUsage
    latency_ms: int


@runtime_checkable
class LLMProvider(Protocol):
    """What an evaluator needs from a model.

    ``temperature`` is sent only when given: ``None`` omits the parameter, for models that
    reject an explicit value (the contract schema's ``generation.temperature: null``).

    Attaching files is an opt-in capability outside this signature, so a text-only
    implementation conforms unchanged. A provider that attaches images sets
    ``supports_attachments = True``, and one that also attaches PDFs sets
    ``supports_pdf_attachments = True``. Either accepts an ``attachments`` keyword on
    :meth:`generate_structured`: a sequence of :class:`ImageAttachment` and, only for a
    provider declaring PDF support, :class:`PdfAttachment`, placed on the final user turn in
    order, each before or after its text as its ``position`` says. Both attributes are
    optional and absent means no; an evaluator that attaches a kind refuses a provider not
    declaring it at construction, and passes ``attachments`` only to one that does, and only
    when there are some.

    Reasoning effort is opt-in the same way. The built-in adapters accept a
    ``reasoning_effort`` keyword on :meth:`generate_structured` and :meth:`generate_text`,
    the value a contract step declares in its provider's own terms, and send it as that
    vendor's parameter. An evaluator passes it only for a step that declares one, and only to
    the adapter for the model the contract declares: not under ``model_override``, and never
    to an injected ``llm_provider``. So an implementation without the keyword conforms
    unchanged.

    ``max_tokens`` is the per-call output cap a contract step declares as
    ``generation.max_output_tokens``, passed the same way: only for a step that declares one,
    and only to the adapter for the declared model. The built-in adapters raise
    ``LLMOutputProcessingError`` for a completion that stopped at the output limit, from
    both methods, rather than return the cut-off output.

    The built-in adapters build a vendor client for each call and close it before the call
    returns, so an adapter holds no connection between calls and has nothing to release.
    A vendor client pools connections on the event loop that opened them, and
    ``evaluate_sync`` runs each evaluation on a loop of its own: a client kept across calls
    hands the next one a connection whose loop is gone, and a client nobody closes leaves
    its sockets open until garbage collection. The price is a connection set up per model
    call, small beside the call itself. A client injected into an adapter is the caller's
    to close, and is used as given.
    """

    @property
    def label(self) -> str:
        """Canonical label for the provider and model in use, e.g. ``"openai:gpt-4o-2024-11-20"``."""
        ...

    async def generate_structured(
        self,
        messages: Sequence[Message],
        schema: type[T],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> LLMResponse[T]:
        """Generate output validated against a pydantic model.

        A response the schema rejects raises ``LLMOutputProcessingError`` (possibly via
        ``wrap_provider_error`` at the evaluator boundary); it is never silently coerced.
        """
        ...

    async def generate_text(
        self,
        messages: Sequence[Message],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> TextGenerationResponse:
        """Generate plain text."""
        ...


@dataclass(frozen=True)
class ProviderConfig:
    """What it takes to build a built-in adapter.

    ``max_retries`` is handed to the vendor SDK, which owns dependency backoff (§6.3): the
    SDK retries its own 408/409/429/5xx and connection failures, honouring ``Retry-After``,
    so the evaluator layer never re-implements that loop. ``0`` disables it.
    """

    type: Provider
    model: str
    api_key: str | None = None
    max_retries: int = 0


def provider_label(provider: Provider | str, model: str) -> str:
    """The canonical ``provider:model`` label (SDK spec §3.4)."""
    value = provider.value if isinstance(provider, Provider) else provider
    return f"{value}:{model}"


def provider_context(provider: LLMProvider) -> tuple[DependencyId, str]:
    """Dependency attribution for errors raised while calling ``provider``.

    The label is ``provider:model``, and its prefix is a :class:`Provider` value on both the
    default and ``model_override`` paths, so those report their real vendor. A label with
    any other prefix reports ``custom`` rather than guessing a vendor we never called, and
    is kept whole as ``model``. An evaluator attributes an injected ``llm_provider`` as
    ``custom`` before reaching this, whatever its label (§6).
    """
    label = provider.label
    prefix, separator, rest = label.partition(":")
    if prefix not in PROVIDER_DEPENDENCIES:
        return "custom", label
    # ``prefix`` is one of the three provider ids by the membership test above.
    dependency: DependencyId = prefix  # type: ignore[assignment]
    return dependency, rest if separator and rest else label


__all__ = [
    "Attachment",
    "AttachmentPosition",
    "ImageAttachment",
    "ImageMediaType",
    "PdfAttachment",
    "PdfMediaType",
    "LLMProvider",
    "LLMResponse",
    "Message",
    "Provider",
    "ProviderConfig",
    "TextGenerationResponse",
    "TokenUsage",
    "provider_context",
    "provider_label",
]
