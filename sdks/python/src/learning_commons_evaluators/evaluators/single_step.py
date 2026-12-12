"""The evaluator for a contract with one model call.

The flow — validate, preprocess, render, call, envelope, error wrap — is written once
here. A concrete evaluator is a declaration::

    class PurposeClarityEvaluator(SingleStepEvaluator[PurposeClarityInput, PurposeClarityOutput]):
        contract = load_contract("text_complexity.ela_reading.purpose_clarity")
        input_model = PurposeClarityInput
        output_model = PurposeClarityOutput

A contract that marks output properties ``x-model-only`` also declares ``response_model``,
the generated ``<Class>Response``: the model is asked for that, and the caller receives
``output_model``, its fields without the marked ones.

Everything that varies is read from the contract at class creation, so an evaluator
cannot drift from what its contract declares, and a contract this class cannot run fails
at import rather than on the first evaluation. This is the Python form of the TypeScript
SDK's ``defineSingleStepEvaluator`` factory.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any, ClassVar, Generic, Literal, NoReturn, TypeGuard, TypeVar, cast, get_args

from pydantic import BaseModel

from learning_commons_evaluators.contracts.loader import Contract, Preprocessing, Step
from learning_commons_evaluators.errors import ConfigurationError, LLMOutputProcessingError
from learning_commons_evaluators.evaluators.base import BaseEvaluator
from learning_commons_evaluators.evaluators.inputs import (
    InputValue,
    primary_text_field,
    text_inputs,
    validate_inputs,
)
from learning_commons_evaluators.evaluators.source_passages import (
    render_source_passages,
    source_passage_fields,
)
from learning_commons_evaluators.features.image_source import ImageBounds, load_image
from learning_commons_evaluators.features.pdf_source import PdfBounds, load_pdf
from learning_commons_evaluators.features.preprocessing import (
    check_implementation,
    format_number,
    run_preprocessing_step,
)
from learning_commons_evaluators.prompts.render import render_prompt
from learning_commons_evaluators.providers import (
    Attachment,
    AttachmentPosition,
    ImageMediaType,
    LLMProvider,
    Message,
    PdfMediaType,
    Provider,
    call_with_resampling,
)
from learning_commons_evaluators.schemas.evaluator import (
    EvaluationMetadata,
    EvaluationResult,
    EvaluationTokenUsage,
)
from learning_commons_evaluators.schemas.metadata import EvaluatorMetadata
from learning_commons_evaluators.telemetry.utils import utf16_length

InputT = TypeVar("InputT", bound=BaseModel)
OutputT = TypeVar("OutputT", bound=BaseModel)


def step_for(contract: Contract) -> Step:
    """The step the convention names: ``evaluate_{slug}``, where slug is the id's last segment."""
    return contract.step(f"evaluate_{contract.evaluator.slug}")


#: Read off the ``ImageMediaType`` literal, so a format added there is accepted here too.
_SUPPORTED_FORMATS: tuple[ImageMediaType, ...] = get_args(ImageMediaType)

#: Read off the ``AttachmentPosition`` literal for the same reason.
_SUPPORTED_POSITIONS: tuple[AttachmentPosition, ...] = get_args(AttachmentPosition)


@dataclass(frozen=True)
class _Kind:
    block: str
    formats: tuple[str, ...]
    pairs: tuple[tuple[str, str], ...]
    bounds: type[ImageBounds] | type[PdfBounds]


#: Each attachment kind this SDK sends: the block bounding its items, the formats that block
#: may list, and the bounds that come in min/max pairs.
_KINDS: Mapping[str, _Kind] = {
    "image": _Kind(
        "x-image",
        _SUPPORTED_FORMATS,
        (("min_bytes", "max_bytes"), ("min_edge", "max_edge")),
        ImageBounds,
    ),
    "pdf": _Kind(
        "x-pdf",
        get_args(PdfMediaType),
        (("min_bytes", "max_bytes"), ("min_pages", "max_pages")),
        PdfBounds,
    ),
}


def _is_number(value: object) -> TypeGuard[int | float]:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


@dataclass(frozen=True)
class AttachedInput:
    """An input whose files the step attaches, where they go, and the bounds its kind declares on its items."""

    input: str
    kind: Literal["image", "pdf"]
    position: AttachmentPosition
    bounds: ImageBounds | PdfBounds


def attachments_of(
    step: Step, input_schema: Mapping[str, Any], evaluator_name: str
) -> tuple[AttachedInput, ...]:
    """The step's attached inputs, each paired with the bounds its kind declares on its items:
    ``x-image`` for an image, ``x-pdf`` for a PDF.

    Read from the contract, and refused at class creation if a declaration cannot be
    honoured: an attached input without complete bounds, or of a kind this SDK cannot send,
    would otherwise reach the model unchecked or not at all. A missing or misspelled bound
    would compare against nothing and silently pass, so every field is checked here.

    An attached input is ``required``, or one alternative of the input schema's root
    ``oneOf``, which ``validate_inputs`` holds to exactly one present: a PDF or images, say.
    Anything else optional would let a request through with no file at all.
    """
    properties: Mapping[str, Any] = input_schema.get("properties", {})
    required = input_schema.get("required", [])
    one_of = input_schema.get("oneOf", [])
    attached: list[AttachedInput] = []
    for entry in step.attachments:

        def refuse(why: str, name: str = entry.input) -> NoReturn:
            raise ValueError(f'{evaluator_name} config.json attaches "{name}": {why}')

        kind = _KINDS.get(entry.kind) if isinstance(entry.kind, str) else None
        if kind is None:
            refuse(f'kind "{entry.kind}" is not supported; expected {" or ".join(_KINDS)}.')
        if entry.position not in _SUPPORTED_POSITIONS:
            refuse(
                f'position "{entry.position}" is not supported; '
                f"expected {' or '.join(_SUPPORTED_POSITIONS)}."
            )
        spec = properties.get(entry.input)
        # Non-array, or optional outside a `oneOf`, a request could omit the files and be sent without them.
        if not isinstance(spec, Mapping) or spec.get("type") != "array":
            refuse("it must be an array input.")
        alternative = any(
            isinstance(alt, Mapping) and alt.get("required") == [entry.input] for alt in one_of
        )
        if entry.input not in required and not alternative:
            refuse(
                "it must be listed in `required`, or be an alternative of the input schema's "
                "root `oneOf`."
            )
        least, most = spec.get("minItems"), spec.get("maxItems")
        if not _is_number(least) or least < 1:
            refuse("it must declare `minItems` of at least 1.")
        if not _is_number(most) or most < least:
            refuse("it must declare `maxItems` of at least `minItems`.")
        items = spec.get("items")
        if not isinstance(items, Mapping) or items.get("type") != "string":
            refuse("its items must be strings (file paths).")
        block = kind.block
        declared = items.get(block)
        if not isinstance(declared, Mapping):
            refuse(f"its items need an `{block}` block.")
        formats = declared.get("formats")
        if (
            not isinstance(formats, list)
            or not formats
            or not all(isinstance(f, str) and f in kind.formats for f in formats)
        ):
            refuse(
                f"`{block}.formats` must be a non-empty list drawn from {', '.join(kind.formats)}."
            )
        if declared.get("detect") != "signature":
            refuse(f'`{block}.detect` must be "signature".')
        for lo, hi in kind.pairs:
            for key in (lo, hi):
                if not _is_number(declared.get(key)):
                    refuse(f"`{block}.{key}` must be a number.")
            if declared[lo] > declared[hi]:
                refuse(f"`{block}.{lo}` exceeds `{hi}`.")
        bounds = kind.bounds(
            formats=tuple(formats),
            detect="signature",
            # Whole numbers may be written as floats (1048576.0); file reads need ints.
            **{key: int(declared[key]) for pair in kind.pairs for key in pair},
        )
        attached.append(
            AttachedInput(
                entry.input,
                cast(Literal["image", "pdf"], entry.kind),
                cast(AttachmentPosition, entry.position),
                bounds,
            )
        )
    return tuple(attached)


def _wire_names(model: type[BaseModel]) -> list[str]:
    """A model's fields as the JSON property names they stand for, in declared order."""
    return [info.alias or name for name, info in model.model_fields.items()]


def _check_response_model(cls: type[SingleStepEvaluator[Any, Any]]) -> None:
    """Refuse a class that would return an ``x-model-only`` field or drop a returned one.

    ``config.schema.json`` requires an SDK to strip every marked property or refuse the
    contract, so a contract with marked fields needs a ``response_model`` holding every
    output property and an ``output_model`` holding exactly the unmarked ones.
    """
    name = cls.contract.evaluator.name
    declared = list(cls.contract.output_schema.get("properties", {}))
    model_only = set(cls.contract.model_only_fields)
    if not model_only:
        if cls.response_model is not None:
            raise ValueError(
                f"{name} declares a response_model, but its output schema marks no property "
                "x-model-only; there is nothing to strip."
            )
        return
    if cls.response_model is None:
        raise ValueError(
            f"{name} output schema marks {', '.join(sorted(model_only))} x-model-only; declare "
            "a response_model that asks the model for them, or they would be returned."
        )
    if _wire_names(cls.response_model) != declared:
        raise ValueError(
            f"{name} response_model {cls.response_model.__name__} must hold every output "
            f"property, in order: {', '.join(declared)}."
        )
    returned = [p for p in declared if p not in model_only]
    if _wire_names(cls.output_model) != returned:
        raise ValueError(
            f"{name} output_model {cls.output_model.__name__} must hold exactly the properties "
            f"not marked x-model-only: {', '.join(returned)}."
        )


class SingleStepEvaluator(BaseEvaluator, Generic[InputT, OutputT]):
    """Base for every evaluator whose contract declares one LLM step."""

    #: The declarations a concrete class makes, alongside ``contract`` from the base.
    input_model: ClassVar[type[BaseModel]]
    output_model: ClassVar[type[BaseModel]]
    #: What the model is asked for, when the contract marks output properties
    #: ``x-model-only``: ``output_model``'s fields plus those, stripped before returning.
    response_model: ClassVar[type[BaseModel] | None] = None

    # Resolved from the contract at class creation.
    _step: ClassVar[Step]
    _vendor: ClassVar[Provider]
    _preprocessing: ClassVar[tuple[Preprocessing, ...]]
    _text_field: ClassVar[str | None]
    _attachments: ClassVar[tuple[AttachedInput, ...]]

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if not hasattr(cls, "contract"):
            return  # an abstract intermediate; the declaring subclass resolves
        contract = cls.contract
        name = contract.evaluator.name

        # Exactly one step, and not an optional one: this base runs the step the convention
        # names and nothing else, so any other step would be silently skipped while the
        # metadata and credential checks described the whole contract.
        if len(contract.steps) != 1 or contract.steps[0].optional:
            raise ValueError(
                f"{name} config.json declares {len(contract.steps)} step(s); SingleStepEvaluator "
                "runs exactly one non-optional step. Use the multi-step base."
            )
        step = step_for(contract)
        if step.type != "llm" or step.prompt is None or step.model is None:
            raise ValueError(f'Step "{step.id}" in {name} config.json is not an LLM step.')
        for placeholder, declared in step.prompt.placeholders.items():
            if declared.source.startswith("steps."):
                raise ValueError(
                    f'Placeholder "{placeholder}" in {name} reads another step; '
                    "a single-step evaluator has none. Use the multi-step base."
                )

        for entry in contract.preprocessing:
            if entry.type != "computation" or entry.python is None:
                raise ValueError(
                    f'Preprocessing "{entry.id}" in {name} config.json declares no Python '
                    "computation this evaluator can run."
                )
            # A library or transform this SDK lacks is our gap, not the provider's: fail
            # here, at import, rather than inside the evaluation's error boundary.
            try:
                check_implementation(entry.python)
            except NotImplementedError as gap:
                raise NotImplementedError(
                    f'Preprocessing "{entry.id}" in {name} config.json: {gap}'
                ) from None

        cls._step = step
        cls._vendor = step.model.provider
        cls._preprocessing = tuple(contract.preprocessing)
        cls._attachments = attachments_of(step, contract.input_schema, name)
        _check_response_model(cls)
        # An attached input is an array of paths, never the primary text: that is the
        # first declared *string* input, so the attached ones are passed over by type.
        cls._text_field = primary_text_field(contract.input_schema)
        cls.metadata = EvaluatorMetadata.from_contract(contract, (step.model.provider,))

    def __init__(self, config: Any = None, /, **fields: Any) -> None:
        super().__init__(config, **fields)
        assert self._step.model is not None  # established at class creation
        self.provider: LLMProvider = self._create_configured_provider(
            self._vendor, self._step.model.name
        )
        # Refused here, not at call time: a provider that ignores attachments would otherwise
        # judge the claim with no file and return a confident verdict about nothing.
        if self._attaches("image") and not getattr(self.provider, "supports_attachments", False):
            raise ConfigurationError(
                f"{self.metadata.label} {self._attaches('image')}, and the configured "
                f'provider "{self.provider.label}" does not declare support for attachments.'
            )
        if self._attaches("pdf") and not getattr(self.provider, "supports_pdf_attachments", False):
            raise ConfigurationError(
                f"{self.metadata.label} {self._attaches('pdf')}, and the configured "
                f'provider "{self.provider.label}" does not declare support for PDF attachments.'
            )

    def _attaches(self, kind: Literal["image", "pdf"]) -> str | None:
        """How the contract attaches files of ``kind``, for a refusal; ``None`` if it does not."""
        of_kind = [a for a in self._attachments if a.kind == kind]
        if not of_kind:
            return None
        files = "images" if kind == "image" else "PDFs"
        required = self.contract.input_schema.get("required", [])
        if any(a.input in required for a in of_kind):
            return f"attaches {files} to each request"
        return f"can attach {files} to a request"

    async def evaluate(
        self, input: InputT | None = None, /, **fields: Any
    ) -> EvaluationResult[OutputT]:
        """Evaluate the contract's inputs, passed as the typed input model or by name.

        :raises InputValidationError: an input is missing, unknown, or outside its schema;
            or an attached image cannot be read, is not an accepted format by its bytes, or
            falls outside the contract's ``x-image`` size or edge bounds.
        :raises ConfigurationError: the provider rejected the configured model id, or a
            required placeholder has no value from the source the contract names.
        :raises DependencyError: the provider call failed (``AuthenticationError``,
            ``RateLimitError``, ``NetworkError``, ``RequestTimeoutError``, ``LLMProviderError``).
        :raises LLMOutputProcessingError: the model's response failed its output schema, or
            the evaluator's own check of it, after ``max_retries`` immediate resamples.
        """
        context = {"evaluator": self.metadata.id, "operation": "evaluate"}
        # Argument shape is a programmer error, raised as such; everything from validation
        # on is an evaluation failure, logged, classified, and telemetered.
        raw = self._raw_fields(input, fields)
        with self._telemetry_run(self._telemetry_label(self.provider)) as run:
            try:
                validated = self._prepare_inputs(validate_inputs(raw, self.contract.input_schema))
                # Attached inputs are files, never prompt text; only the other inputs render.
                values = text_inputs(validated, attached={a.input for a in self._attachments})
                text = values.get(self._text_field, "") if self._text_field else ""
                run.text_length = utf16_length(text)
                run.grade = values.get("grade_level", "")
                self.logger.info(
                    "Starting %s evaluation",
                    self.metadata.label,
                    extra={**context, "grade_level": run.grade, "text_length": run.text_length},
                )

                messages = self._render_messages(values, validated)
                attachments = await self._load_attachments(validated)
                # Each passed only when there is one, so a provider is never handed a parameter
                # it may not declare.
                extra: dict[str, Any] = {"attachments": attachments} if attachments else {}
                effort = self.effective_reasoning_effort(self._step.reasoning_effort)
                if effort is not None:
                    extra["reasoning_effort"] = effort
                cap = self.effective_max_output_tokens(self._step.max_output_tokens)
                if cap is not None:
                    extra["max_tokens"] = cap
                provider_context = self._provider_context(self.provider)
                assert self._step.model is not None

                #: The latest sample, when the output check refused it: the model answered and
                #: the call was billed, so if resampling ends on it, its usage is reported.
                refused: list[Any] = []

                async def sample() -> Any:
                    refused.clear()
                    sampled = await self.provider.generate_structured(
                        messages,
                        self.response_model or self.output_model,
                        temperature=self.effective_temperature(self._step.temperature),
                        **extra,
                    )
                    # Inside the resampled call, so a response the check refuses is resampled
                    # like one that failed its schema.
                    try:
                        checked = self._checked_output(sampled.data, validated)
                    except LLMOutputProcessingError:
                        refused.append(sampled)
                        raise
                    return replace(sampled, data=checked)

                try:
                    response = await call_with_resampling(
                        sample,
                        max_retries=self.config.max_retries,
                        dependency=provider_context.dependency,
                        model=provider_context.model,
                        model_source=provider_context.model_source,
                        logger=self.logger,
                    )
                except LLMOutputProcessingError:
                    if refused:
                        run.step(
                            self._step.id,
                            self._telemetry_label(self.provider),
                            refused[0].latency_ms,
                            refused[0].usage,
                        )
                    raise
                run.step(
                    self._step.id,
                    self._telemetry_label(self.provider),
                    response.latency_ms,
                    response.usage,
                )
                data = self._returned(response.data)

                elapsed_ms = run.elapsed_ms
                result: EvaluationResult[Any] = EvaluationResult(
                    evaluator=self.metadata.id,
                    result=data,
                    metadata=EvaluationMetadata(
                        model=self.provider.label,
                        processing_time_ms=elapsed_ms,
                        token_usage=EvaluationTokenUsage(
                            input_tokens=response.usage.input_tokens,
                            output_tokens=response.usage.output_tokens,
                        ),
                    ),
                )
                outcome = self.metadata.outcome
                self.logger.info(
                    "%s evaluation completed successfully",
                    self.metadata.label,
                    extra={
                        **context,
                        "grade_level": run.grade,
                        "score": getattr(data, outcome.score, None) if outcome else None,
                        "processing_time_ms": elapsed_ms,
                    },
                )
                return cast(EvaluationResult[OutputT], result)
            except Exception as error:
                self.logger.error(
                    "%s evaluation failed",
                    self.metadata.label,
                    extra={
                        **context,
                        "grade_level": run.grade,
                        "error": type(error).__name__,
                        "processing_time_ms": run.elapsed_ms,
                    },
                )
                # Nothing is re-classified here. Every provider failure was already mapped by
                # ``call_with_resampling``; anything else reaching this point is a fault in this
                # SDK, and wrapping it as a provider error would name a service that did not
                # fail (spec §6.2) and hide the bug. The event is emitted as it leaves the
                # ``_telemetry_run`` block.
                raise

    # --- pieces of the flow ------------------------------------------------------------

    def _prepare_inputs(self, values: dict[str, InputValue]) -> dict[str, InputValue]:
        """Fill in what the contract says an omitted optional input means. Identity here.

        Runs after validation and before preprocessing, so an override sees well-formed
        inputs, and anything it raises is logged and telemetered like any other failure.
        """
        return values

    def _checked_output(self, data: BaseModel, values: Mapping[str, InputValue]) -> BaseModel:
        """Check the model's parsed response against what its schema cannot express. Identity here.

        Runs on every sample, inside the resampling loop, with the validated inputs. An override
        returns the response, corrected where it may be, or raises ``LLMOutputProcessingError``
        to resample; after ``max_retries`` that error reaches the caller.
        """
        return data

    def _returned(self, data: BaseModel) -> BaseModel:
        """The model's response as the caller receives it: without its ``x-model-only`` fields.

        Selected by wire name, as ``_check_response_model`` compares the two models, so the
        models need not share attribute names or nested classes.
        """
        if self.response_model is None:
            return data
        dumped = data.model_dump(by_alias=True)
        return self.output_model.model_validate(
            {name: dumped[name] for name in _wire_names(self.output_model)}
        )

    async def _load_attachments(self, values: Mapping[str, InputValue]) -> tuple[Attachment, ...]:
        """Every attached file, read in array order after validation and before any paid call.

        Read once per evaluation, not per resample. The reads are blocking file I/O, so they
        run off the event loop. An input left out under the contract's ``oneOf`` attaches
        nothing.
        """
        loaded: list[Attachment] = []
        for attached in self._attachments:
            paths = values.get(attached.input) or ()  # validated as an array of strings
            for index, path in enumerate(paths):
                assert isinstance(path, str)  # attachments_of refuses any other item type
                field = f"{attached.input}[{index}]"
                if isinstance(attached.bounds, PdfBounds):
                    loaded.append(
                        await asyncio.to_thread(
                            load_pdf, field, path, attached.bounds, position=attached.position
                        )
                    )
                else:
                    loaded.append(
                        await asyncio.to_thread(
                            load_image, field, path, attached.bounds, position=attached.position
                        )
                    )
        return tuple(loaded)

    def _prompt_inputs(
        self, values: Mapping[str, str], validated: Mapping[str, InputValue] | None = None
    ) -> dict[str, str]:
        """Every placeholder the step declares, resolved from the source the contract names.

        ``validated`` keeps each array as its items. A length computation counts those
        items, and a ``SourcePassage`` field is rendered to markdown, both before a
        placeholder reads the field.
        """
        rendered = dict(values)
        if validated is not None:
            for field in source_passage_fields(self.contract.input_schema):
                passages = validated.get(field)
                if isinstance(passages, tuple):
                    rendered[field] = render_source_passages(passages)

        computed: dict[str, str] = {}
        for entry in self._preprocessing:
            if entry.condition is not None and not entry.condition.holds(dict(values)):
                continue
            assert entry.python is not None and entry.output is not None
            if entry.python.library == "builtins" and entry.python.function == "len":
                # Count the list, not the markdown it is about to become.
                counted = (
                    validated.get(entry.input) if validated is not None and entry.input else None
                )
                computed[entry.output] = format_number(
                    run_preprocessing_step(counted, entry.python)
                )
                continue
            source = values.get(entry.input or "", "")
            computed[entry.output] = format_number(run_preprocessing_step(source, entry.python))

        assert self._step.prompt is not None
        inputs: dict[str, str] = {}
        for name, placeholder in self._step.prompt.placeholders.items():
            kind, _, rest = placeholder.source.partition(".")
            if placeholder.source == "input":
                value = rendered.get(name)
            elif kind == "input":
                value = rendered.get(rest)
            else:  # preprocessing.<output>
                value = computed.get(rest)
            if value is None:
                if placeholder.required:
                    # The contract's own inconsistency, not a service's: registry data is
                    # the caller's fault domain (spec §6.1), and stamping a provider on it
                    # would name a dependency that did not fail (§6.2).
                    raise ConfigurationError(
                        f'Placeholder "{name}" in {self.metadata.name} has no value '
                        f"from source {placeholder.source!r}."
                    )
                continue
            inputs[name] = value
        return inputs

    def _render_messages(
        self, values: Mapping[str, str], validated: Mapping[str, InputValue] | None = None
    ) -> list[Message]:
        assert self._step.prompt is not None
        inputs = self._prompt_inputs(values, validated)
        placeholders = list(self._step.prompt.placeholders)
        return [
            Message(
                role=message.role,
                content=render_prompt(
                    self.contract.document(message.source_for(values)), inputs, placeholders
                ),
            )
            for message in self._step.prompt.messages
        ]


__all__ = ["AttachedInput", "SingleStepEvaluator", "attachments_of", "step_for"]
