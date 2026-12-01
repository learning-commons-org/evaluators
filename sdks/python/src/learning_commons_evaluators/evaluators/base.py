"""The base every evaluator builds on: configuration checks, provider construction, telemetry."""

from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any, ClassVar, NamedTuple, Self

from pydantic import BaseModel

from learning_commons_evaluators.config import EvaluatorConfig, ModelOverride
from learning_commons_evaluators.contracts.loader import Contract
from learning_commons_evaluators.errors import ConfigurationError, DependencyId, ModelSource
from learning_commons_evaluators.features.preprocessing import format_number
from learning_commons_evaluators.logger import get_logger
from learning_commons_evaluators.providers import (
    LLMProvider,
    Provider,
    ProviderConfig,
    create_provider,
    provider_context,
)
from learning_commons_evaluators.providers.factory import missing_sdk_error, sdk_installed
from learning_commons_evaluators.schemas.evaluator import EvaluationResult
from learning_commons_evaluators.schemas.metadata import EvaluatorMetadata
from learning_commons_evaluators.telemetry import (
    COLLECTOR_ENDPOINT,
    SDK_LANGUAGE,
    EvaluationStatus,
    TelemetryClient,
    TelemetryClientConfig,
    TelemetryEvent,
    TelemetryMetadata,
    TelemetryRun,
    client_id,
    sdk_version,
    utc_timestamp,
)

#: Longest injected-provider label telemetry sends after ``custom:`` (§3.4), in
#: characters. The label is the only caller-written free text in the event.
TELEMETRY_LABEL_MAX = 64


class ProviderContext(NamedTuple):
    """What error attribution needs to know about a provider: who, which model, and why."""

    dependency: DependencyId
    model: str
    model_source: ModelSource


class BaseEvaluator(ABC):
    """Configuration validation, provider construction, telemetry, and the ``evaluate`` contract.

    Construct with an :class:`EvaluatorConfig` or with its fields as keyword arguments::

        evaluator = PurposeClarityEvaluator(google_api_key="...")
        evaluator = PurposeClarityEvaluator(EvaluatorConfig(google_api_key="..."))

    :raises ConfigurationError: for a malformed ``model_override``, an ``llm_provider`` that
        does not implement :class:`LLMProvider` or is combined with ``model_override``, a
        vendor SDK a built-in adapter needs that is not installed, or a missing credential
        the evaluator's contract requires (§3.1), before any I/O.
    """

    #: The registry contract the evaluator is built from; set by the concrete class.
    contract: ClassVar[Contract]
    #: Static facts from the contract; derived at class creation.
    metadata: ClassVar[EvaluatorMetadata]

    def __init__(self, config: EvaluatorConfig | None = None, /, **fields: Any) -> None:
        if config is not None and fields:
            raise TypeError("Pass an EvaluatorConfig or its fields as keyword arguments, not both.")
        if config is None:
            try:
                config = EvaluatorConfig(**fields)
            except TypeError as error:
                accepted = ", ".join(EvaluatorConfig.__dataclass_fields__)
                raise ConfigurationError(
                    f"Unknown configuration field. Accepted fields: {accepted}."
                ) from error
        self.config = config
        self.logger = get_logger(self.metadata.id)

        self._validate_llm_provider(config)
        self._override_provider = self._validate_model_override(config.model_override)
        self._validate_sdks()
        self._validate_credentials()
        self._check_reasoning_effort_support()

        telemetry = config.telemetry_options
        # Disabled means disabled: no client, so nothing is built, queued, or sent, and the
        # process never starts a sender thread on this evaluator's account.
        self._telemetry: TelemetryClient | None = (
            TelemetryClient(
                TelemetryClientConfig(
                    endpoint=COLLECTOR_ENDPOINT,
                    client_id=client_id(),
                    enabled=True,
                    learning_commons_api_key=telemetry.learning_commons_api_key,
                    logger=self.logger,
                )
            )
            if telemetry.enabled
            else None
        )

        if config.model_override is not None:
            # Once, at construction (§3.2): evaluators are validated against their default
            # models only. Per-evaluation log lines carry the effective model.
            self.logger.warning(
                "model_override is active: using %s:%s instead of the default model. "
                "Evaluation quality may differ from recommended defaults.%s",
                self._override_provider.value if self._override_provider else "?",
                config.model_override.model,
                self._dropped_temperature_note()
                + self._dropped_reasoning_effort_note()
                + self._dropped_max_output_tokens_note(),
                extra={"evaluator": self.metadata.id, "operation": "construct"},
            )

    # --- configuration -------------------------------------------------------------

    @staticmethod
    def _validate_llm_provider(config: EvaluatorConfig) -> None:
        """An injected ``llm_provider`` implements the protocol and stands alone (§3).

        Checked by hand rather than with ``isinstance``: a runtime-checkable protocol only
        tests that the names exist, so a ``label`` that is not a string would pass it and
        fail later, inside an evaluation.
        """
        provider = config.llm_provider
        if provider is None:
            return
        if not (
            isinstance(getattr(provider, "label", None), str)
            and callable(getattr(provider, "generate_structured", None))
            and callable(getattr(provider, "generate_text", None))
        ):
            raise ConfigurationError(
                "llm_provider must implement the LLMProvider interface: a string `label` and "
                "`generate_structured` / `generate_text` methods."
            )
        # A contradictory directive rather than an ambient one: the override configures a
        # built-in adapter the injected provider replaces, so one of the two would be
        # silently ignored. Vendor keys, by contrast, are simply unused.
        if config.model_override is not None:
            raise ConfigurationError(
                "Cannot set both llm_provider and model_override: llm_provider replaces the "
                "built-in provider entirely, so model_override does not apply. Set one or the other."
            )

    @staticmethod
    def _validate_model_override(override: ModelOverride | None) -> Provider | None:
        if override is None:
            return None
        try:
            provider = Provider(override.provider)
        except ValueError:
            valid = ", ".join(p.value for p in Provider)
            raise ConfigurationError(
                f'Invalid provider "{override.provider}" in model_override. '
                f"Valid providers are: {valid}."
            ) from None
        if not isinstance(override.model, str) or not override.model.strip():
            raise ConfigurationError(
                f'model_override.model is required. Specify the model ID for provider "{provider.value}".'
            )
        return provider

    @property
    def providers_in_use(self) -> tuple[Provider, ...]:
        """The LLM providers this instance will call: the override's, or the contract's.

        Empty when an ``llm_provider`` is injected: its vendor is the caller's to know, and
        its auth is its own, so no vendor key is derived from it (§3.1).
        """
        if self.config.llm_provider is not None:
            return ()
        if self._override_provider is not None:
            return (self._override_provider,)
        return self.metadata.default_providers

    def _validate_sdks(self) -> None:
        """Every vendor SDK this instance's built-in adapters import is installed.

        Checked at construction like a missing key, and for all providers at once, so an
        install without the right extra fails before any I/O naming everything to add,
        rather than with a bare ``ImportError`` from inside the first evaluation. An
        injected ``llm_provider`` uses no built-in adapter, so it needs no vendor SDK.
        """
        missing = [provider for provider in self.providers_in_use if not sdk_installed(provider)]
        if missing:
            raise missing_sdk_error(missing, self.metadata.name)

    def _credentials_satisfied_by_injection(self) -> frozenset[str]:
        """Credentials an injected dependency already carries, so the config need not.

        Empty for every evaluator that builds its own clients from the config, which is
        all but one: an evaluator that accepts a pre-built dependency client takes that
        client's own authentication with it, and requiring the key it would have used
        would demand a credential for a call this evaluator will never make.
        """
        return frozenset()

    def _validate_credentials(self) -> None:
        """Every credential the evaluator needs was supplied (§3.1).

        Requirements are derived, not listed: the LLM keys come from the providers the
        steps use, and the non-LLM ones from the contract's ``required_credentials``. A
        model override replaces the former and leaves the latter alone, so an override
        cannot skip a credential for a service the evaluator still calls.
        """
        satisfied = self._credentials_satisfied_by_injection()
        required = [
            key
            for key in (
                *(f"{provider.value}_api_key" for provider in self.providers_in_use),
                *self.metadata.required_credentials,
            )
            if key not in satisfied
        ]
        for key in required:
            value = self.config.credential(key)
            if value is None or not value.strip():
                raise ConfigurationError(
                    f"Missing required credential: {key}. Required by {self.metadata.name}."
                )

    # --- providers -----------------------------------------------------------------

    def effective_model(self, default: Provider, default_model: str) -> tuple[Provider, str]:
        """The provider and model a step actually runs on, honouring ``model_override``.

        Read by anything that needs to know what will be called rather than what the
        contract declares — provider construction here, and the multi-step base's one
        client per distinct model, which would otherwise key on a model an override replaced.
        """
        override = self.config.model_override
        if override is not None and self._override_provider is not None:
            return self._override_provider, override.model
        return default, default_model

    def _dropped_temperature_note(self) -> str:
        """What the override warning adds when a declared temperature will not be sent.

        Said once, at construction, alongside the override warning §3.2 requires — not per
        call. Empty when the contract pins none, so the warning never claims to have
        dropped something that was never there.
        """
        pinned = sorted({s.temperature for s in self.contract.steps if s.temperature is not None})
        if not pinned:
            return ""
        # Rendered as the contract writes it — ``0``, not Python's ``0.0``.
        values = ", ".join(format_number(value) for value in pinned)
        return (
            f" The temperature its contract pins ({values}) is not sent: whether a model"
            " accepts one at all is that model's own property, so the override runs at the"
            " provider's default sampling and its results are not reproducible the way the"
            " default model's are."
        )

    def _dropped_reasoning_effort_note(self) -> str:
        """What the override warning adds when a declared reasoning effort will not be sent.

        The counterpart of :meth:`_dropped_temperature_note`, and empty for the same reason
        when the contract declares none.
        """
        declared = sorted(
            {s.reasoning_effort for s in self.contract.steps if s.reasoning_effort is not None}
        )
        if not declared:
            return ""
        return (
            f" The reasoning effort its contract declares ({', '.join(declared)}) is not sent"
            " either, so the override reasons at its own default, which can move its results"
            " well away from the default model's."
        )

    def _dropped_max_output_tokens_note(self) -> str:
        """What the override warning adds when a declared output cap will not be sent.

        The counterpart of :meth:`_dropped_temperature_note`, and empty for the same reason
        when the contract declares none.
        """
        declared = sorted(
            {s.max_output_tokens for s in self.contract.steps if s.max_output_tokens is not None}
        )
        if not declared:
            return ""
        return (
            f" The output cap its contract declares ({', '.join(str(n) for n in declared)}"
            " tokens) is not sent either, so a runaway generation runs to the provider's own"
            " limit or the request timeout."
        )

    def effective_max_output_tokens(self, declared: int | None) -> int | None:
        """The output cap to send for a step, honouring what replaces its model.

        Dropped under ``model_override`` and for an injected ``llm_provider`` by the rule
        :meth:`effective_reasoning_effort` follows: the cap was sized for the model the
        contract declares, and how many tokens another model needs, reasoning tokens
        included, is that model's own property. A cap too small for the override would cut
        off every answer rather than only a runaway one.
        """
        if self.config.model_override is not None or self.config.llm_provider is not None:
            return None
        return declared

    def effective_reasoning_effort(self, declared: str | None) -> str | None:
        """The reasoning effort to send for a step, honouring what replaces its model.

        Dropped under ``model_override`` for the reason temperature is: the value was
        validated for the model the contract declares, and which values another model
        accepts, or whether it reasons at all, is that model's own property. Dropped for an
        injected ``llm_provider`` too: the value is in the declared vendor's own terms, the
        caller's provider may not take it, and §3 puts that provider's quality in the
        caller's hands.
        """
        if self.config.model_override is not None or self.config.llm_provider is not None:
            return None
        return declared

    def _check_reasoning_effort_support(self) -> None:
        """Refuse at construction a reasoning effort the installed vendor SDK cannot send.

        Only google-genai's floor predates its effort parameter; the openai and anthropic
        adapters send theirs as plain request data, which every supported release passes
        through. Only an effort that will be sent is checked, so an override or an injected
        provider never fails here. Optional steps are skipped: no evaluator runs one, and
        their vendor may be outside the providers :meth:`_validate_sdks` has found installed.
        """
        for step in self.contract.steps:
            effort = self.effective_reasoning_effort(step.reasoning_effort)
            if (
                effort is not None
                and not step.optional
                and step.model is not None
                and step.model.provider is Provider.GOOGLE
            ):
                from learning_commons_evaluators.providers.google_genai import (
                    check_reasoning_effort,
                )

                check_reasoning_effort(effort)

    def _refuse_reasoning_effort(self) -> None:
        """Refuse a contract that declares ``generation.reasoning_effort``.

        For an evaluator that does not send one yet. Running without it would evaluate at
        the model's default effort, which the contract does not describe, and another SDK
        that does send it would return different results for the same contract.
        """
        declaring = [step.id for step in self.contract.steps if step.reasoning_effort is not None]
        if declaring:
            raise ConfigurationError(
                f"{self.metadata.name} does not support generation.reasoning_effort yet; "
                f"its config.json declares one for {', '.join(declaring)}."
            )

    def effective_temperature(self, declared: float | None) -> float | None:
        """The temperature to send for a step, honouring ``model_override``.

        A contract pins temperature for the model it declares, and which value is even
        *accepted* is a property of that model: the registry pins ``0`` for Haiku 4.5 and
        ``null`` for Opus 5, which rejects sampling parameters outright. An override
        replaces the model, so the declared value is no longer known-valid for what will
        actually run and is not carried across — §3 puts override quality in the caller's
        hands, and sending a parameter the override model refuses fails the call rather
        than degrading it.
        """
        return declared if self.config.model_override is None else None

    def _create_configured_provider(self, default: Provider, default_model: str) -> LLMProvider:
        """A provider for one step: the injected ``llm_provider``, or a built-in adapter
        honouring ``model_override``."""
        if self.config.llm_provider is not None:
            return self.config.llm_provider
        provider, model = self.effective_model(default, default_model)
        return create_provider(
            ProviderConfig(
                type=provider,
                model=model,
                api_key=self.config.api_key_for(provider),
                max_retries=self.config.max_retries,
            )
        )

    def _provider_context(self, provider: LLMProvider) -> ProviderContext:
        """Dependency attribution for errors raised while calling ``provider`` (§6).

        ``model_source`` follows the order :meth:`_create_configured_provider` chose the
        provider in: injected ``llm_provider``, then ``model_override``, then the bundled
        default.

        The injected ``llm_provider`` is ``custom`` whatever it calls itself: a caller may
        well label a client of their own ``openai:...``, and reading that prefix would
        report a vendor we never called. Every other provider is a built-in adapter, whose
        label names its real vendor.
        """
        if provider is self.config.llm_provider:
            return ProviderContext("custom", provider.label, "injected")
        dependency, model = provider_context(provider)
        override_active = (
            self.config.model_override is not None and self._override_provider is not None
        )
        return ProviderContext(dependency, model, "override" if override_active else "bundled")

    # --- telemetry -----------------------------------------------------------------

    def _telemetry_label(self, provider: LLMProvider) -> str:
        """How telemetry names ``provider`` (§3.4): its label, marked when it was injected.

        An injected ``llm_provider``'s label is the caller's own word, which nothing here
        can check, so telemetry reports it as ``custom:{label}`` and never counts it as a
        built-in vendor, whatever it says. The label is cut to ``TELEMETRY_LABEL_MAX``
        characters, so a long one (a template, a pasted URL) never reaches the event whole.
        Decided by identity, like ``_provider_context``; results and errors still carry the
        label as given.
        """
        if provider is self.config.llm_provider:
            return f"custom:{provider.label[:TELEMETRY_LABEL_MAX]}"
        return provider.label

    @contextmanager
    def _telemetry_run(self, provider: str) -> Iterator[TelemetryRun]:
        """Report the evaluation running inside this block, however it ends.

        One event per evaluation, assembled from what the block recorded on the
        :class:`TelemetryRun` it yields. Emission lives here rather than in each evaluator,
        so an evaluator reports by running its evaluation inside this block and an
        evaluator added later cannot stay silent.

        A failure emits an ``error`` event naming the error's class, then propagates
        untouched: nothing about the result, or the exception, depends on what telemetry
        did. ``BaseException`` — a cancellation, an interrupt — is left alone, because a
        process being torn down is not an evaluation outcome to report.

        :param provider: ``provider:model`` for the model that will be called, so a failure
            before any step runs still names one.
        """
        run = TelemetryRun(provider=provider)
        try:
            yield run
        except Exception as error:
            self._emit(run, status="error", error_code=type(error).__name__)
            raise
        self._emit(run, status="success")

    def _emit(
        self, run: TelemetryRun, *, status: EvaluationStatus, error_code: str | None = None
    ) -> None:
        """Send one event for *run*. Does nothing when telemetry is off.

        Never raises. Telemetry is on the same footing as logging (spec §7): it must not
        throw, block, or alter a result. Nothing in building the event can realistically
        fail, which is the point — if that stops being true, an evaluation that already
        succeeded should not start failing because reporting it did.
        """
        if self._telemetry is None:
            return
        try:
            self._send_event(run, status=status, error_code=error_code)
        except Exception:  # noqa: BLE001 — a reporting fault is never the caller's problem
            self.logger.warning(
                "Telemetry event was not sent",
                extra={"evaluator": self.metadata.id, "operation": "telemetry"},
                exc_info=True,
            )

    def _send_event(
        self, run: TelemetryRun, *, status: EvaluationStatus, error_code: str | None = None
    ) -> None:
        assert self._telemetry is not None
        self._telemetry.send(
            TelemetryEvent(
                timestamp=utc_timestamp(),
                sdk_version=sdk_version(),
                sdk_language=SDK_LANGUAGE,
                evaluator_type=self.metadata.id,
                grade=run.grade,
                status=status,
                # Every raise from an evaluation is an exception with a class, so the class
                # name is always the code; there is no unknown-error case to stand in for.
                error_code=error_code,
                latency_ms=run.elapsed_ms,
                text_length_chars=run.text_length,
                provider=run.provider,
                token_usage=run.token_usage,
                # Absent, not an empty block, when no step completed.
                metadata=TelemetryMetadata(stage_details=tuple(run.stages)) if run.stages else None,
                model_override=True if self.config.model_override is not None else None,
            )
        )

    # --- evaluation ----------------------------------------------------------------

    @staticmethod
    def _raw_fields(input: Any, fields: Mapping[str, Any]) -> Any:
        """The caller's inputs, however they passed them, as one mapping to validate.

        Accepting either form and rejecting both at once is a programmer error rather than
        an evaluation failure, so it is raised as ``TypeError`` outside the error boundary.
        """
        if input is None:
            return dict(fields)
        if fields:
            raise TypeError("Pass the input model or keyword fields, not both.")
        if isinstance(input, BaseModel):
            return input.model_dump(by_alias=True)
        return input

    @abstractmethod
    async def evaluate(self, input: Any = None, /, **fields: Any) -> EvaluationResult[Any]:
        """Run one evaluation. Takes the contract's inputs by their canonical names."""

    def evaluate_sync(self, input: Any = None, /, **fields: Any) -> EvaluationResult[Any]:
        """Run :meth:`evaluate` to completion from synchronous code.

        :raises RuntimeError: if an asyncio event loop is already running in this thread;
            ``await evaluator.evaluate(...)`` there instead.
        """
        self._reject_running_loop("evaluate_sync()", "await evaluator.evaluate(...)")
        return asyncio.run(self.evaluate(input, **fields))

    # --- lifecycle -----------------------------------------------------------------

    async def aclose(self) -> None:  # noqa: B027 — a no-op default, not a missing abstract
        """Release whatever this evaluator owns. A no-op unless the subclass owns something.

        No built-in evaluator holds anything between calls: the provider adapters build
        a client per model call, and the one evaluator with a dependency client of its
        own, the Knowledge Graph's, builds it per evaluation; each is closed before its
        call returns.

        Defined on the base, rather than only where it is needed, so that closing an
        evaluator is one habit rather than a per-evaluator question, and so that an
        evaluator that starts owning a resource does not become a breaking change.
        Idempotent: closing twice is fine.

        A subclass holding something loop-bound should note that each :meth:`evaluate_sync`
        and :meth:`close` runs its own ``asyncio.run``, so the loop that created the
        resource is already gone by the time the next call arrives. Build it per
        evaluation: a connection pool held across sync calls hands the next one a
        connection whose loop is closed.
        """

    def close(self) -> None:
        """Run :meth:`aclose` to completion from synchronous code.

        :raises RuntimeError: if an asyncio event loop is already running in this thread;
            ``await evaluator.aclose()`` there instead.
        """
        self._reject_running_loop("close()", "await evaluator.aclose()")
        asyncio.run(self.aclose())

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_exc_info: object) -> None:
        await self.aclose()

    @staticmethod
    def _reject_running_loop(method: str, instead: str) -> None:
        """Guard the synchronous wrappers, which cannot nest inside a running loop."""
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return
        raise RuntimeError(
            f"{method} cannot be used while an asyncio event loop is running in this "
            f"thread; use {instead} from async code instead."
        ) from None


__all__ = ["BaseEvaluator"]
