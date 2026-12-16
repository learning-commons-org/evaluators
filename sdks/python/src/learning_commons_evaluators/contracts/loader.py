"""Reading a bundled contract into typed objects.

The models below mirror ``evals/_schemas/config.schema.json`` field for field, with the
same names, so a reader of either can follow the other. They ignore keys they do not know
rather than rejecting them: a registry that gains a field must not break an installed SDK,
and registry-side CI owns the strict check.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from functools import cache
from importlib import resources
from importlib.resources.abc import Traversable
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from learning_commons_evaluators.providers.base import Provider

#: The package directory the build step writes into.
BUNDLE_DIR = "_generated"

#: The file the loader looks for; a directory holding one is a contract.
CONFIG_FILE = "config.json"


class _ContractModel(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True, populate_by_name=True)


class EvaluatorInfo(_ContractModel):
    """``config.evaluator``: the three-layer identity plus the human-readable facts."""

    id: str
    stable_id: str
    id_history: list[str] = Field(default_factory=list)
    name: str
    description: str
    supported_grades: list[str]

    @property
    def slug(self) -> str:
        """The last id segment, which names the Python module and the step convention."""
        return self.id.rsplit(".", 1)[-1]


class Condition(_ContractModel):
    """A step or preprocessing entry applies only when ``input`` takes one of ``values``."""

    input: str
    values: list[str] = Field(alias="in")

    @field_validator("values", mode="before")
    @classmethod
    def _as_strings(cls, raw: Any) -> Any:
        # The schema admits numbers; inputs are compared as the strings the caller passes.
        return [str(v) for v in raw] if isinstance(raw, list) else raw

    def holds(self, fields: Mapping[str, object]) -> bool:
        """Whether the named input's value is one of ``values``.

        Compared as strings, so a caller's ``grade_level=5`` and the validated ``"5"`` both
        match the tokens the contract declares; a missing input never holds.
        """
        value = fields.get(self.input)
        return value is not None and str(value) in self.values


class PromptFile(_ContractModel):
    source_path: str
    sha256: str | None = None


class PromptVariants(_ContractModel):
    """A system prompt chosen by the value of ``input``: the file under that key."""

    input: str
    files: dict[str, PromptFile]


class PromptMessage(_ContractModel):
    """One message: a single file, or one file per value of an input."""

    role: Literal["system", "user", "assistant"]
    source_path: str | None = None
    sha256: str | None = None
    variants: PromptVariants | None = None

    @model_validator(mode="after")
    def _one_source(self) -> PromptMessage:
        if (self.source_path is None) == (self.variants is None):
            raise ValueError("a prompt message names a source_path or variants, not both")
        if self.variants is not None and self.role != "system":
            raise ValueError("only a system message may declare variants")
        return self

    @property
    def files(self) -> list[PromptFile]:
        """Every file this message may send."""
        if self.variants is not None:
            return list(self.variants.files.values())
        assert self.source_path is not None  # established by the validator
        return [PromptFile(source_path=self.source_path, sha256=self.sha256)]

    def source_for(self, values: Mapping[str, object]) -> str:
        """The file this message sends for the caller's ``values``."""
        if self.variants is None:
            assert self.source_path is not None  # established by the validator
            return self.source_path
        return self.variants.files[str(values[self.variants.input])].source_path


class Placeholder(_ContractModel):
    """Where one ``{name}`` in a prompt is filled from.

    ``source`` takes exactly four forms: ``input`` (the caller input of the same name),
    ``input.<field>``, ``preprocessing.<output>``, and ``steps.<id>.output``.
    """

    required: bool
    source: str
    note: str | None = None


class Prompt(_ContractModel):
    messages: list[PromptMessage]
    placeholders: dict[str, Placeholder]


class ModelSpec(_ContractModel):
    provider: Provider
    name: str
    alias: str | None = None


class Generation(_ContractModel):
    """``temperature`` is ``None`` when the parameter must be omitted entirely.

    ``reasoning_effort`` is ``None`` when the contract omits the key, which sends nothing and
    leaves the model at its own default. That is not the value ``"none"``, which is sent and
    turns an OpenAI model's reasoning off. Which values a step may declare is
    ``config.schema.json``'s rule, checked on the registry.

    ``max_output_tokens`` is ``None`` when the contract omits the key, which sets no cap of
    the contract's own: the provider's limit applies.
    """

    temperature: float | None = None
    reasoning_effort: str | None = None
    max_output_tokens: int | None = None


class Parser(_ContractModel):
    kind: str


class Attachment(_ContractModel):
    """One entry of a step's ``attachments``: an input whose files go to the model as content."""

    input: str
    kind: str
    #: ``before_text`` or ``after_text``: where the files go relative to the user turn's text.
    position: str


class Step(_ContractModel):
    """One entry of ``config.steps``. An ``llm`` step always carries ``prompt`` and ``model``."""

    id: str
    type: Literal["llm", "api"]
    optional: bool = False
    description: str | None = None
    prompt: Prompt | None = None
    model: ModelSpec | None = None
    generation: Generation | None = None
    parser: Parser | None = None
    condition: Condition | None = None
    required_credentials: list[str] = Field(default_factory=list)
    #: Inputs whose files are attached to the user turn rather than rendered into it.
    attachments: list[Attachment] = Field(default_factory=list)

    @property
    def temperature(self) -> float | None:
        return self.generation.temperature if self.generation is not None else None

    @property
    def reasoning_effort(self) -> str | None:
        return self.generation.reasoning_effort if self.generation is not None else None

    @property
    def max_output_tokens(self) -> int | None:
        return self.generation.max_output_tokens if self.generation is not None else None


class PostTransform(_ContractModel):
    type: str
    precision: int | None = None


class Implementation(_ContractModel):
    """The library function one language calls for a computation entry."""

    library: str
    function: str
    post_transform: PostTransform | None = None


class Preprocessing(_ContractModel):
    """One entry of ``config.preprocessing``: a computation or an API call producing ``output``."""

    id: str
    type: Literal["api", "computation"]
    kind: str
    description: str | None = None
    input: str | None = None
    output: str | None = None
    required_credentials: list[str] = Field(default_factory=list)
    implementation: dict[str, Implementation] = Field(default_factory=dict)
    endpoint: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    auth: str | None = None
    pagination: str | None = None
    source_path: str | None = None
    sha256: str | None = None
    condition: Condition | None = None

    @property
    def python(self) -> Implementation | None:
        """This SDK's binding, when the entry declares one."""
        return self.implementation.get("python")


class DeclaredOutcome(_ContractModel):
    """Which output properties carry the verdict and its rationale."""

    score: str
    reasoning: str


class Fixtures(_ContractModel):
    path: str | None = None
    tolerance: dict[str, Any] = Field(default_factory=dict)


class Contract(_ContractModel):
    """One evaluator's registry definition, with its schemas and prompt texts attached."""

    evaluator: EvaluatorInfo
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    preprocessing: list[Preprocessing] = Field(default_factory=list)
    steps: list[Step]
    outcome: DeclaredOutcome | None = None
    fixtures: Fixtures | None = None
    #: Every file the contract names, by its ``source_path``, verbatim.
    documents: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _variants_match_their_input(self) -> Contract:
        """Each variant input is required, with an ``enum`` equal to the variant keys."""
        required = self.input_schema.get("required", [])
        properties = self.input_schema.get("properties", {})
        for step in self.steps:
            for message in step.prompt.messages if step.prompt else []:
                if message.variants is None:
                    continue
                name = message.variants.input
                spec = properties.get(name)
                enum = spec.get("enum") if isinstance(spec, dict) else None
                if name not in required or not isinstance(enum, list):
                    raise ValueError(
                        f'{self.evaluator.name} step "{step.id}" picks its {message.role} '
                        f'prompt by "{name}", which is not a required input with an enum.'
                    )
                if set(map(str, enum)) != message.variants.files.keys():
                    raise ValueError(
                        f'{self.evaluator.name} step "{step.id}" has {message.role} prompt '
                        f"variants {sorted(message.variants.files)}, but "
                        f'"{name}" accepts {sorted(map(str, enum))}.'
                    )
        return self

    def step(self, step_id: str) -> Step:
        """The step declared under ``step_id``, or a failure naming the one that was expected."""
        for step in self.steps:
            if step.id == step_id:
                return step
        raise LookupError(f'Step "{step_id}" not found in {self.evaluator.name} config.json')

    def preprocessing_entry(self, entry_id: str) -> Preprocessing:
        for entry in self.preprocessing:
            if entry.id == entry_id:
                return entry
        raise LookupError(
            f'Preprocessing "{entry_id}" not found in {self.evaluator.name} config.json'
        )

    def document(self, source_path: str) -> str:
        """The text of a prompt or rubric file the contract names."""
        try:
            return self.documents[source_path]
        except KeyError:
            raise LookupError(
                f'{self.evaluator.name} config.json names "{source_path}", which was not bundled.'
            ) from None

    @property
    def model_only_fields(self) -> tuple[str, ...]:
        """The top-level output properties marked ``x-model-only``.

        The model must still fill them in, so they stay in the schema it is sent; the caller's
        result omits them. ``config.schema.json`` states the rule.
        """
        properties: dict[str, Any] = self.output_schema.get("properties", {})
        return tuple(
            name
            for name, spec in properties.items()
            if isinstance(spec, dict) and spec.get("x-model-only") is True
        )

    @property
    def required_credentials(self) -> list[str]:
        """The non-LLM credentials declared across every entry that can run.

        An optional step is excluded: it runs only when a caller opts in, so requiring its
        credential at construction would demand a key for a call that never happens.
        """
        seen: list[str] = []
        entries: list[Preprocessing | Step] = [
            *self.preprocessing,
            *(s for s in self.steps if not s.optional),
        ]
        for entry in entries:
            for key in entry.required_credentials:
                if key not in seen:
                    seen.append(key)
        return seen

    @property
    def providers(self) -> list[Provider]:
        """Distinct LLM providers of the non-optional steps, in declared order."""
        seen: list[Provider] = []
        for step in self.steps:
            if step.optional or step.model is None:
                continue
            if step.model.provider not in seen:
                seen.append(step.model.provider)
        return seen


def _bundle_root() -> Traversable:
    return resources.files("learning_commons_evaluators.contracts") / BUNDLE_DIR


def contract_path(evaluator_id: str) -> Traversable:
    """The bundled directory for an evaluator id, one path segment per dotted id segment."""
    path = _bundle_root()
    for segment in evaluator_id.split("."):
        path = path / segment
    return path


def _walk_configs(directory: Traversable, prefix: list[str]) -> list[str]:
    ids: list[str] = []
    if (directory / CONFIG_FILE).is_file():
        ids.append(".".join(prefix))
    for child in directory.iterdir():
        if child.is_dir():
            ids.extend(_walk_configs(child, [*prefix, child.name]))
    return ids


_MISSING_BUNDLE = "In a repo checkout, run `make bundle-contracts` or reinstall the package."


def list_contract_ids() -> list[str]:
    """Every bundled evaluator id, sorted.

    :raises FileNotFoundError: when the package has no bundle at all.
    """
    root = _bundle_root()
    if not root.is_dir():
        raise FileNotFoundError(f"The package has no bundled contracts. {_MISSING_BUNDLE}")
    return sorted(_walk_configs(root, []))


def _read_json(path: Traversable) -> Any:
    return json.loads(path.read_bytes().decode("utf-8"))


def _resolve_ref(config_dir: Traversable, declared: Any, key: str) -> dict[str, Any]:
    """A schema the config declares inline or via ``$ref`` to a sibling file."""
    if not isinstance(declared, dict):
        raise ValueError(f"{key} must be an object")
    ref = declared.get("$ref")
    if isinstance(ref, str):
        loaded = _read_json(config_dir / ref)
        if not isinstance(loaded, dict):
            raise ValueError(f"{key} {ref!r} must hold an object")
        return loaded
    return declared


@cache
def load_contract(evaluator_id: str) -> Contract:
    """The bundled contract for ``evaluator_id``, read once and cached.

    :raises FileNotFoundError: when no contract is bundled under that id.
    """
    config_dir = contract_path(evaluator_id)
    config_file = config_dir / CONFIG_FILE
    if not config_file.is_file():
        raise FileNotFoundError(f"No bundled contract for {evaluator_id!r}. {_MISSING_BUNDLE}")
    raw = _read_json(config_file)

    documents: dict[str, str] = {}
    for step in raw.get("steps", []):
        for message in (step.get("prompt") or {}).get("messages", []):
            for file in PromptMessage.model_validate(message).files:
                documents[file.source_path] = (
                    (config_dir / file.source_path).read_bytes().decode("utf-8")
                )
    for entry in raw.get("preprocessing", []) or []:
        source = entry.get("source_path")
        if source:
            documents[source] = (config_dir / source).read_bytes().decode("utf-8")

    return Contract.model_validate(
        {
            **raw,
            "input_schema": _resolve_ref(config_dir, raw.get("input_schema"), "input_schema"),
            "output_schema": _resolve_ref(config_dir, raw.get("output_schema"), "output_schema"),
            "documents": documents,
        }
    )


__all__ = [
    "Attachment",
    "BUNDLE_DIR",
    "CONFIG_FILE",
    "Condition",
    "Contract",
    "EvaluatorInfo",
    "Fixtures",
    "Generation",
    "Implementation",
    "ModelSpec",
    "DeclaredOutcome",
    "Parser",
    "Placeholder",
    "PostTransform",
    "Preprocessing",
    "Prompt",
    "PromptFile",
    "PromptMessage",
    "PromptVariants",
    "Step",
    "contract_path",
    "list_contract_ids",
    "load_contract",
]
