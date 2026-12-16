"""The bundled contracts read back as the registry declared them."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from learning_commons_evaluators.contracts import (
    Condition,
    Contract,
    PromptMessage,
    contract_path,
    list_contract_ids,
    load_contract,
    loader,
)
from learning_commons_evaluators.providers import Provider

REPO_ROOT = Path(__file__).resolve().parents[5]
EVALS_ROOT = REPO_ROOT / "evals"

# The four forms a placeholder source may take, from config.schema.json.
SOURCE = re.compile(
    r"^(input|input\.[A-Za-z_][A-Za-z0-9_]*|preprocessing\.[A-Za-z_][A-Za-z0-9_]*"
    r"|steps\.[A-Za-z_][A-Za-z0-9_]*\.output)$"
)

GLA = "text_complexity.ela_reading.grade_level_appropriateness"
VOCAB = "text_complexity.ela_reading.vocabulary_complexity"
TONE = "feedback.ela_writing.tone_appropriateness"
MATH = "academic_standards_alignment.mathematics.math_standards_alignment"
CRITICAL_THINKING = "durable_skills.ela_writing.critical_thinking"
SENTENCE_STRUCTURE = "text_complexity.ela_reading.sentence_structure"


def registry_ids() -> list[str]:
    return sorted(
        json.loads(path.read_text(encoding="utf-8"))["evaluator"]["id"]
        for path in EVALS_ROOT.glob("*/*/*/config.json")
    )


@pytest.fixture(params=list_contract_ids())
def contract(request: pytest.FixtureRequest) -> Contract:
    return load_contract(request.param)


class TestBundleMatchesTheRegistry:
    def test_every_bundled_contract_is_in_the_registry(self) -> None:
        assert set(list_contract_ids()) <= set(registry_ids())
        assert len(list_contract_ids()) >= 17

    def test_config_is_bundled_verbatim(self, contract: Contract) -> None:
        segments = contract.evaluator.id.split(".")
        source = next(
            p
            for p in EVALS_ROOT.glob("*/*/*/config.json")
            if json.loads(p.read_text(encoding="utf-8"))["evaluator"]["id"] == contract.evaluator.id
        )
        bundled = contract_path(contract.evaluator.id) / "config.json"
        assert bundled.read_bytes() == source.read_bytes()
        assert [s.replace("_", "-") for s in segments] == list(
            source.parent.relative_to(EVALS_ROOT).parts
        )

    def test_every_named_document_is_present_and_matches_its_declared_sha256(
        self, contract: Contract
    ) -> None:
        declared: dict[str, str | None] = {}
        for step in contract.steps:
            for message in step.prompt.messages if step.prompt else []:
                for file in message.files:
                    declared[file.source_path] = file.sha256
        for entry in contract.preprocessing:
            if entry.source_path:
                declared[entry.source_path] = entry.sha256
        assert set(contract.documents) == set(declared)
        for source_path, sha in declared.items():
            if sha is not None:
                actual = hashlib.sha256(contract.documents[source_path].encode("utf-8")).hexdigest()
                assert actual == sha, source_path

    def test_documents_are_verbatim_bytes(self, contract: Contract) -> None:
        for source_path, text in contract.documents.items():
            assert (contract_path(contract.evaluator.id) / source_path).read_bytes() == text.encode(
                "utf-8"
            )


class TestContractShape:
    def test_identity_fields(self, contract: Contract) -> None:
        assert contract.evaluator.id.count(".") == 2
        assert re.fullmatch(r"[0-9a-fA-F-]{36}", contract.evaluator.stable_id)
        assert contract.evaluator.name.endswith("Evaluator")
        assert contract.evaluator.supported_grades
        assert contract.evaluator.slug == contract.evaluator.id.rsplit(".", 1)[-1]

    def test_schemas_are_resolved_inline(self, contract: Contract) -> None:
        assert contract.input_schema["type"] == "object"
        assert "properties" in contract.input_schema
        assert contract.output_schema["type"] == "object"
        assert "properties" in contract.output_schema

    def test_every_llm_step_declares_prompt_model_and_generation(self, contract: Contract) -> None:
        for step in contract.steps:
            if step.type == "llm":
                assert step.prompt is not None and step.prompt.messages
                assert step.model is not None and step.model.name
                assert isinstance(step.model.provider, Provider)
                assert step.generation is not None

    def test_placeholder_sources_take_one_of_the_four_forms_and_resolve(
        self, contract: Contract
    ) -> None:
        inputs = set(contract.input_schema["properties"])
        outputs = {e.output for e in contract.preprocessing if e.output}
        seen_steps: set[str] = set()
        for step in contract.steps:
            for name, placeholder in (step.prompt.placeholders if step.prompt else {}).items():
                assert SOURCE.match(placeholder.source), (step.id, name, placeholder.source)
                kind, _, rest = placeholder.source.partition(".")
                if placeholder.source == "input":
                    assert name in inputs, (step.id, name)
                elif kind == "input":
                    assert rest in inputs, (step.id, name)
                elif kind == "preprocessing":
                    assert rest in outputs, (step.id, name)
                else:
                    assert rest.removesuffix(".output") in seen_steps, (step.id, name)
            seen_steps.add(step.id)

    def test_outcome_names_output_properties(self, contract: Contract) -> None:
        if contract.outcome is not None:
            assert contract.outcome.score in contract.output_schema["properties"]
            assert contract.outcome.reasoning in contract.output_schema["properties"]

    def test_every_prompt_placeholder_is_declared(self, contract: Contract) -> None:
        # A ``{token}`` in a template that no placeholder declares would be sent verbatim.
        for step in contract.steps:
            if step.prompt is None:
                continue
            declared = set(step.prompt.placeholders)
            for file in (f for message in step.prompt.messages for f in message.files):
                for token in re.findall(
                    r"(?<!\{)\{([a-z_][a-z0-9_]*)\}(?!\})", contract.document(file.source_path)
                ):
                    assert token in declared, (contract.evaluator.id, step.id, token)


class TestLookups:
    def test_step_by_id(self) -> None:
        step = load_contract(VOCAB).step("vocab_complexity_grades_3_4")
        assert step.model is not None
        assert step.model.provider is Provider.GOOGLE
        assert step.condition is not None
        assert step.condition.values == ["3", "4"]
        # gemini-3.8-flash is sent no temperature (Google's 3.8 guidance), so the step declares null.
        assert step.temperature is None

    def test_unknown_step_names_the_contract(self) -> None:
        with pytest.raises(
            LookupError, match='Step "nope" not found in Vocabulary Complexity Evaluator'
        ):
            load_contract(VOCAB).step("nope")

    def test_preprocessing_entry_and_python_binding(self) -> None:
        entry = load_contract(VOCAB).preprocessing_entry("fk_score")
        assert entry.python is not None
        assert (entry.python.library, entry.python.function) == ("textstat", "flesch_kincaid_grade")
        assert entry.python.post_transform is not None
        assert entry.python.post_transform.precision == 2
        assert entry.condition is not None and entry.condition.holds({"grade_level": "3"})
        assert not entry.condition.holds({"grade_level": "7"})

    def test_unknown_preprocessing_and_document(self) -> None:
        with pytest.raises(LookupError, match='Preprocessing "nope"'):
            load_contract(GLA).preprocessing_entry("nope")
        with pytest.raises(LookupError, match='names "nope.txt"'):
            load_contract(GLA).document("nope.txt")

    def test_temperature_null_is_none(self) -> None:
        step = load_contract(CRITICAL_THINKING).step("evaluate_critical_thinking")
        assert step.temperature is None

    def test_max_output_tokens_reads_through_and_absent_is_none(self) -> None:
        step = load_contract(GLA).steps[0]
        # No registry contract declares one yet; absent means no cap.
        assert step.max_output_tokens is None
        raw = step.model_dump(by_alias=True)
        raw["generation"] = {**raw["generation"], "max_output_tokens": 4096}
        capped = type(step).model_validate(raw)
        assert capped.max_output_tokens == 4096
        assert capped.generation is not None and capped.generation.max_output_tokens == 4096

    def test_a_step_without_generation_has_no_cap(self) -> None:
        raw = load_contract(GLA).steps[0].model_dump(by_alias=True)
        raw["generation"] = None
        assert type(load_contract(GLA).steps[0]).model_validate(raw).max_output_tokens is None

    def test_reasoning_effort_is_read_per_step_and_absent_is_none(self) -> None:
        step = load_contract(SENTENCE_STRUCTURE).step("sentence_analysis_grades_3_4")
        assert step.reasoning_effort == "none"
        assert (
            load_contract(CRITICAL_THINKING).step("evaluate_critical_thinking").reasoning_effort
            is None
        )

    def test_required_credentials_skip_optional_steps(self) -> None:
        math = load_contract(MATH)
        assert math.required_credentials == ["learning_commons_api_key"]
        assert load_contract(TONE).required_credentials == []

    def test_providers_in_declared_order_excluding_optional_steps(self) -> None:
        assert load_contract(VOCAB).providers == [Provider.OPENAI, Provider.GOOGLE]
        assert load_contract(MATH).providers == [Provider.ANTHROPIC]
        assert load_contract(GLA).providers == [Provider.GOOGLE]

    def test_condition_values_are_strings_even_when_declared_as_numbers(self) -> None:
        condition = Condition.model_validate({"input": "grade_level", "in": [3, "4"]})
        assert condition.values == ["3", "4"]
        assert condition.holds({"grade_level": "3"})

    def test_condition_holds_for_an_int_grade_and_never_for_a_missing_one(self) -> None:
        # A typed input model carries grade_level as an int; the comparison is on tokens.
        condition = Condition.model_validate({"input": "grade_level", "in": ["3", "4"]})
        assert condition.holds({"grade_level": 4})
        assert not condition.holds({"grade_level": 5})
        assert not condition.holds({"grade_level": None})
        assert not condition.holds({})

    def test_unknown_contract(self) -> None:
        with pytest.raises(FileNotFoundError, match="No bundled contract for 'nope.nope.nope'"):
            load_contract("nope.nope.nope")

    def test_a_missing_bundle_is_an_error_not_an_empty_registry(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(loader, "_bundle_root", lambda: tmp_path / "missing")
        with pytest.raises(FileNotFoundError, match="make bundle-contracts"):
            list_contract_ids()

    def test_loading_is_cached(self) -> None:
        assert load_contract(GLA) is load_contract(GLA)

    def test_contracts_are_immutable(self) -> None:
        with pytest.raises(Exception, match="frozen"):
            load_contract(GLA).evaluator.id = "x"  # type: ignore[misc]


def _with_variants(files: dict[str, str], subject: dict[str, Any], required: list[str]) -> dict:
    """The GLA contract, with its system prompt chosen by a ``subject`` input."""
    raw = load_contract(GLA).model_dump(by_alias=True)
    raw["input_schema"]["properties"]["subject"] = subject
    raw["input_schema"]["required"] = [*raw["input_schema"].get("required", []), *required]
    raw["steps"][0]["prompt"]["messages"][0] = {
        "role": "system",
        "variants": {
            "input": "subject",
            "files": {key: {"source_path": path} for key, path in files.items()},
        },
    }
    return raw


SUBJECT = {"type": "string", "enum": ["math", "ela"]}
FILES = {"math": "system_math.txt", "ela": "system_ela.txt"}


class TestPromptVariants:
    def test_the_file_is_chosen_by_the_input_value(self) -> None:
        contract = Contract.model_validate(_with_variants(FILES, SUBJECT, ["subject"]))
        message = contract.steps[0].prompt.messages[0]  # type: ignore[union-attr]
        assert message.source_for({"subject": "math"}) == "system_math.txt"
        assert message.source_for({"subject": "ela"}) == "system_ela.txt"
        assert [f.source_path for f in message.files] == ["system_math.txt", "system_ela.txt"]

    def test_a_single_file_message_ignores_the_inputs(self) -> None:
        message = load_contract(GLA).steps[0].prompt.messages[0]  # type: ignore[union-attr]
        assert message.source_for({}) == message.source_path

    @pytest.mark.parametrize(
        "message",
        [
            {"role": "system"},
            {
                "role": "system",
                "source_path": "system.txt",
                "variants": {"input": "subject", "files": {}},
            },
        ],
    )
    def test_a_message_names_a_file_or_variants_not_both(self, message: dict) -> None:
        with pytest.raises(ValidationError, match="source_path or variants, not both"):
            PromptMessage.model_validate(message)

    def test_only_a_system_message_may_declare_variants(self) -> None:
        variants = {"input": "subject", "files": {"math": {"source_path": "m.txt"}}}
        with pytest.raises(ValidationError, match="only a system message may declare variants"):
            PromptMessage.model_validate({"role": "user", "variants": variants})

    @pytest.mark.parametrize(
        "subject",
        [
            {"type": "string", "enum": ["math", "ela", "science"]},
            {"type": "string", "enum": ["math"]},
        ],
    )
    def test_variants_that_differ_from_the_enum_are_refused(self, subject: dict) -> None:
        with pytest.raises(ValidationError, match='"subject" accepts'):
            Contract.model_validate(_with_variants(FILES, subject, ["subject"]))

    @pytest.mark.parametrize(
        ("subject", "required"),
        [(SUBJECT, []), ({"type": "string"}, ["subject"])],
    )
    def test_a_variant_input_must_be_required_with_an_enum(
        self, subject: dict, required: list[str]
    ) -> None:
        with pytest.raises(ValidationError, match="not a required input with an enum"):
            Contract.model_validate(_with_variants(FILES, subject, required))
