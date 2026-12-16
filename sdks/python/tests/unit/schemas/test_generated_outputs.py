"""Parser unit tests: hand-written payloads per ``output_schema.json`` against the generated models.

These take over the parsing coverage the 0.2.0 recorded-response contract tests provided.
Every bundled contract gets a schema-driven round trip; each registered evaluator's payload
shape also gets hand-written payloads and the rejections a strict parser must make.
"""

from __future__ import annotations

import importlib
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from learning_commons_evaluators.contracts import list_contract_ids, load_contract
from learning_commons_evaluators.schemas.feedback.ela_writing.tone_appropriateness import (
    ToneAppropriatenessInput,
    ToneAppropriatenessOutput,
)
from learning_commons_evaluators.schemas.feedback.ela_writing.withholding_answers import (
    WithholdingAnswersOutput,
)
from learning_commons_evaluators.schemas.instructional_materials.multisubject.classroom_readiness import (
    ClassroomReadinessOutput,
)
from learning_commons_evaluators.schemas.instructional_materials.multisubject.subject_matter_accuracy import (
    SubjectMatterAccuracyInput,
    SubjectMatterAccuracyOutput,
)
from learning_commons_evaluators.schemas.text_complexity.ela_reading.background_knowledge_demands import (
    BackgroundKnowledgeDemandsOutput,
)
from learning_commons_evaluators.schemas.text_complexity.ela_reading.grade_level_appropriateness import (
    GradeBand,
    GradeLevelAppropriatenessInput,
    GradeLevelAppropriatenessOutput,
)
from learning_commons_evaluators.schemas.text_complexity.ela_reading.meaning_complexity import (
    MeaningComplexityOutput,
)
from learning_commons_evaluators.schemas.text_complexity.ela_reading.meaning_directness import (
    MeaningDirectnessOutput,
)
from learning_commons_evaluators.schemas.text_complexity.ela_reading.organizational_structure import (
    OrganizationalStructureOutput,
)
from learning_commons_evaluators.schemas.text_complexity.ela_reading.vocabulary_complexity import (
    GRADE_LEVEL_VALUES,
    VocabularyComplexityInput,
    VocabularyComplexityOutput,
)


def _pascal(slug: str) -> str:
    return "".join(part.capitalize() for part in slug.split("_"))


def output_model(evaluator_id: str) -> type[BaseModel]:
    module = importlib.import_module(f"learning_commons_evaluators.schemas.{evaluator_id}")
    model = getattr(module, f"{_pascal(evaluator_id.rsplit('.', 1)[-1])}Output")
    assert issubclass(model, BaseModel)
    return model


def response_model(evaluator_id: str) -> type[BaseModel]:
    """What the model is asked for: ``<Class>Response`` when the contract marks
    ``x-model-only`` fields, otherwise the output model itself."""
    module = importlib.import_module(f"learning_commons_evaluators.schemas.{evaluator_id}")
    name = f"{_pascal(evaluator_id.rsplit('.', 1)[-1])}Response"
    model = getattr(module, name, None) or output_model(evaluator_id)
    assert issubclass(model, BaseModel)
    return model


def returned(evaluator_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """``payload`` as a caller receives it, without the contract's ``x-model-only`` fields."""
    model_only = load_contract(evaluator_id).model_only_fields
    return {name: value for name, value in payload.items() if name not in model_only}


def input_model(evaluator_id: str) -> type[BaseModel]:
    module = importlib.import_module(f"learning_commons_evaluators.schemas.{evaluator_id}")
    model = getattr(module, f"{_pascal(evaluator_id.rsplit('.', 1)[-1])}Input")
    assert issubclass(model, BaseModel)
    return model


def sample(node: dict[str, Any], defs: dict[str, Any]) -> Any:
    """A minimal instance of a JSON Schema node, for the schema-driven round trip."""
    if "$ref" in node:
        target = defs[node["$ref"].removeprefix("#/$defs/")]
        return sample({**target, **{k: v for k, v in node.items() if k != "$ref"}}, defs)
    if "anyOf" in node:
        branch = next(b for b in node["anyOf"] if b.get("type") != "null")
        return sample({**branch, **{k: v for k, v in node.items() if k != "anyOf"}}, defs)
    if "enum" in node:
        return node["enum"][0]
    declared = node.get("type")
    if isinstance(declared, list):
        declared = next(t for t in declared if t != "null")
    if declared == "string":
        return "x" * max(1, int(node.get("minLength", 1)))
    if declared == "integer":
        return int(node.get("minimum", 0))
    if declared == "number":
        return float(node.get("minimum", 0))
    if declared == "boolean":
        return True
    if declared == "array":
        return [sample(node["items"], defs)]
    if declared == "object":
        return {
            name: sample(spec, defs)
            for name, spec in node.get("properties", {}).items()
            if name in node.get("required", [])
        }
    raise AssertionError(f"unsupported node {node!r}")


@pytest.mark.parametrize("evaluator_id", list_contract_ids())
class TestEveryContract:
    def test_response_model_accepts_a_schema_conforming_payload(self, evaluator_id: str) -> None:
        schema = load_contract(evaluator_id).output_schema
        payload = sample(schema, schema.get("$defs", {}))
        parsed = response_model(evaluator_id).model_validate(payload)
        assert parsed.model_dump(exclude_none=True) == payload

    def test_output_model_accepts_the_payload_without_its_model_only_fields(
        self, evaluator_id: str
    ) -> None:
        schema = load_contract(evaluator_id).output_schema
        payload = returned(evaluator_id, sample(schema, schema.get("$defs", {})))
        parsed = output_model(evaluator_id).model_validate(payload)
        assert parsed.model_dump(exclude_none=True) == payload

    def test_response_model_mirrors_the_schema_properties_and_required(
        self, evaluator_id: str
    ) -> None:
        schema = load_contract(evaluator_id).output_schema
        emitted = response_model(evaluator_id).model_json_schema()
        assert list(emitted["properties"]) == list(schema["properties"])
        assert sorted(emitted.get("required", [])) == sorted(schema.get("required", []))
        assert emitted.get("additionalProperties") is False

    def test_output_model_mirrors_the_schema_without_its_model_only_fields(
        self, evaluator_id: str
    ) -> None:
        # config.schema.json: callers receive the schema minus the marked properties, which
        # are also dropped from its required.
        contract = load_contract(evaluator_id)
        schema = contract.output_schema
        emitted = output_model(evaluator_id).model_json_schema()
        kept = [p for p in schema["properties"] if p not in contract.model_only_fields]
        assert list(emitted["properties"]) == kept
        assert sorted(emitted.get("required", [])) == sorted(
            r for r in schema.get("required", []) if r in kept
        )
        assert emitted.get("additionalProperties") is False

    def test_output_model_rejects_an_extra_property(self, evaluator_id: str) -> None:
        schema = load_contract(evaluator_id).output_schema
        payload = {
            **returned(evaluator_id, sample(schema, schema.get("$defs", {}))),
            "unexpected": 1,
        }
        with pytest.raises(ValidationError):
            output_model(evaluator_id).model_validate(payload)

    def test_input_model_takes_the_placeholder_names(self, evaluator_id: str) -> None:
        schema = load_contract(evaluator_id).input_schema
        assert list(input_model(evaluator_id).model_fields) == list(schema["properties"])

    def test_outcome_fields_exist_on_the_model(self, evaluator_id: str) -> None:
        contract = load_contract(evaluator_id)
        if contract.outcome is not None:
            fields = output_model(evaluator_id).model_fields
            assert contract.outcome.score in fields
            assert contract.outcome.reasoning in fields


class TestGradeLevelAppropriateness:
    PAYLOAD = {
        "reasoning": "1. Quantitative ... 2. Qualitative ... 3. Background ... 4. Synthesis ...",
        "grade_band": "4-5",
        "alternative_grade_band": "2-3",
        "scaffolding_needed": "Pre-teach the vocabulary; read aloud.",
    }

    def test_parses_a_grade_band_verdict(self) -> None:
        parsed = GradeLevelAppropriatenessOutput.model_validate(self.PAYLOAD)
        assert parsed.grade_band == "4-5"
        assert parsed.alternative_grade_band == "2-3"

    def test_rejects_a_single_grade_where_a_band_is_required(self) -> None:
        with pytest.raises(ValidationError):
            GradeLevelAppropriatenessOutput.model_validate({**self.PAYLOAD, "grade_band": "4"})

    def test_rejects_a_missing_field(self) -> None:
        payload = {k: v for k, v in self.PAYLOAD.items() if k != "scaffolding_needed"}
        with pytest.raises(ValidationError):
            GradeLevelAppropriatenessOutput.model_validate(payload)

    def test_grade_band_alias_lists_the_six_bands(self) -> None:
        assert GradeBand.__args__ == ("K-1", "2-3", "4-5", "6-8", "9-10", "11-12")  # type: ignore[attr-defined]

    def test_input_is_text_only(self) -> None:
        assert list(GradeLevelAppropriatenessInput.model_fields) == ["text"]
        with pytest.raises(ValidationError):
            GradeLevelAppropriatenessInput(text="t", grade_level=5)  # type: ignore[call-arg]


class TestVocabularyComplexity:
    PAYLOAD = {
        "tier_2_words": "devastating, ancient",
        "tier_3_words": "mitochondria",
        "archaic_words": "",
        "other_complex_words": "powerhouse (idiom)",
        "complexity_score": "moderately_complex",
        "reasoning": "Some domain terms with contextual support.",
    }

    def test_parses_a_complexity_verdict(self) -> None:
        parsed = VocabularyComplexityOutput.model_validate(self.PAYLOAD)
        assert parsed.complexity_score == "moderately_complex"

    def test_rejects_a_label_outside_the_scale(self) -> None:
        with pytest.raises(ValidationError):
            VocabularyComplexityOutput.model_validate(
                {**self.PAYLOAD, "complexity_score": "complex"}
            )

    def test_rejects_a_numeric_score(self) -> None:
        # The other-grades prompt asks for a bare integer; the contract requires the label.
        with pytest.raises(ValidationError):
            VocabularyComplexityOutput.model_validate({**self.PAYLOAD, "complexity_score": 2})

    def test_input_takes_an_int_grade_and_exposes_the_accepted_tokens(self) -> None:
        assert VocabularyComplexityInput(text="t", grade_level=7).grade_level == 7
        assert GRADE_LEVEL_VALUES == ("3", "4", "5", "6", "7", "8", "9", "10", "11", "12")


class TestStudentFacingTextFamily:
    """The three payload shapes the family's contracts produce, hand-written.

    Organizational Structure and Reference Knowledge Demands nest their pedagogical detail
    under ``details``; Background Knowledge Demands and Meaning Directness are flat. A
    payload of one shape must not parse as another.
    """

    DETAILS_PAYLOAD = {
        "complexity_score": "moderately_complex",
        "reasoning": "The chronology is clear, but two flashbacks are unsignalled.",
        "details": {
            "detailed_summary": [
                {
                    "factor": "Unsignalled flashback",
                    "description": "Paragraph four moves back a year with no transition.",
                    "effect_on_complexity_dimension": "Readers must infer the time shift.",
                }
            ],
            "adjustment_and_scaffolding": [
                {
                    "scaffolding_need": "Unsignalled flashback",
                    "suggestion": "Have students build a timeline as they read.",
                }
            ],
            "recommended_use_cases": [
                {
                    "opportunity": "Teaching narrative structure",
                    "suggestion": "Compare the told order with the chronological order.",
                }
            ],
        },
    }

    BACKGROUND_PAYLOAD = {
        "identified_topics": ["protein folding", "amino acids"],
        "curriculum_check": "Protein structure is high-school biology, not standard K-8.",
        "assumptions_and_scaffolding": "Assumes amino acids are known; explains folding.",
        "friction_analysis": "The difficulty is knowledge, not sentence length.",
        "complexity_score": "very_complex",
        "reasoning": "Specialized biology knowledge is assumed at grade 11.",
    }

    MEANING_PAYLOAD = {
        "reasoning": "The comparison is sustained and never stated outright.",
        "complexity_score": "very_complex",
        "conventionality_features": ['"bound together by a rope of years"'],
        "grade_context": "Sustained metaphor is above grade 8 expectations.",
        "instructional_insights": "Model unpacking the metaphor before independent reading.",
    }

    def test_parses_the_nested_details_shape(self) -> None:
        parsed = OrganizationalStructureOutput.model_validate(self.DETAILS_PAYLOAD)
        assert parsed.complexity_score == "moderately_complex"
        assert parsed.details.detailed_summary[0].factor == "Unsignalled flashback"

    def test_a_details_item_missing_a_field_is_rejected(self) -> None:
        details = {
            **self.DETAILS_PAYLOAD["details"],  # type: ignore[dict-item]
            "detailed_summary": [{"factor": "f", "description": "d"}],
        }
        with pytest.raises(ValidationError):
            OrganizationalStructureOutput.model_validate(
                {**self.DETAILS_PAYLOAD, "details": details}
            )

    def test_parses_the_flat_background_knowledge_shape(self) -> None:
        parsed = BackgroundKnowledgeDemandsOutput.model_validate(self.BACKGROUND_PAYLOAD)
        assert parsed.identified_topics == ["protein folding", "amino acids"]
        assert parsed.complexity_score == "very_complex"

    def test_topics_are_a_list_not_a_joined_string(self) -> None:
        # The legacy evaluator returned prose here; the contract declares an array.
        with pytest.raises(ValidationError):
            BackgroundKnowledgeDemandsOutput.model_validate(
                {**self.BACKGROUND_PAYLOAD, "identified_topics": "protein folding, amino acids"}
            )

    def test_parses_the_meaning_directness_shape(self) -> None:
        parsed = MeaningDirectnessOutput.model_validate(self.MEANING_PAYLOAD)
        assert parsed.conventionality_features == ['"bound together by a rope of years"']

    def test_meaning_complexity_takes_the_details_shape(self) -> None:
        parsed = MeaningComplexityOutput.model_validate(self.DETAILS_PAYLOAD)
        assert parsed.details.recommended_use_cases[0].opportunity == (
            "Teaching narrative structure"
        )
        with pytest.raises(ValidationError):
            MeaningComplexityOutput.model_validate(self.MEANING_PAYLOAD)

    def test_meaning_complexity_accepts_more_context_needed(self) -> None:
        payload = {**self.DETAILS_PAYLOAD, "complexity_score": "more_context_needed"}
        assert (
            MeaningComplexityOutput.model_validate(payload).complexity_score
            == "more_context_needed"
        )

    def test_a_payload_of_another_shape_in_the_family_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            MeaningDirectnessOutput.model_validate(self.DETAILS_PAYLOAD)
        with pytest.raises(ValidationError):
            OrganizationalStructureOutput.model_validate(self.BACKGROUND_PAYLOAD)


class TestFeedbackFamily:
    def _key_feature(self, met: int = 1) -> dict[str, Any]:
        return {"met": met, "justification": "Because."}

    def test_tone_appropriateness_parses_a_binary_verdict(self) -> None:
        payload = {
            "reasoning": "The feedback is neutral and about the work.",
            "key_features": {
                "neutral_professional_language": self._key_feature(),
                "targets_work_not_student": self._key_feature(),
                "praise_proportionate_to_work": self._key_feature(0),
            },
            "proposed_adjustment": "Already meets the criterion.",
            "quality_score": 1,
        }
        parsed = ToneAppropriatenessOutput.model_validate(payload)
        assert parsed.quality_score == 1
        assert parsed.key_features.praise_proportionate_to_work.met == 0

    def test_quality_score_is_binary(self) -> None:
        payload = {
            "reasoning": "r",
            "key_features": {
                "points_toward_evidence_without_supplying": self._key_feature(),
                "prompts_revision_without_rewriting": self._key_feature(),
                "leaves_core_thinking_to_student": self._key_feature(),
            },
            "proposed_adjustment": "p",
            "quality_score": 1,
        }
        assert WithholdingAnswersOutput.model_validate(payload).quality_score == 1
        with pytest.raises(ValidationError):
            WithholdingAnswersOutput.model_validate({**payload, "quality_score": 0.5})
        with pytest.raises(ValidationError):
            WithholdingAnswersOutput.model_validate({**payload, "quality_score": 2})

    def test_key_features_are_evaluator_specific(self) -> None:
        # Tone's features on Withholding Answers is a schema mismatch, not a near miss.
        payload = {
            "reasoning": "r",
            "key_features": {
                "neutral_professional_language": self._key_feature(),
                "targets_work_not_student": self._key_feature(),
                "praise_proportionate_to_work": self._key_feature(),
            },
            "proposed_adjustment": "p",
            "quality_score": 0,
        }
        with pytest.raises(ValidationError):
            WithholdingAnswersOutput.model_validate(payload)

    def test_two_text_input(self) -> None:
        inp = ToneAppropriatenessInput(student_text="s", feedback_text="f")
        assert (inp.student_text, inp.feedback_text) == ("s", "f")


class TestInstructionalMaterialsFamily:
    #: Each output model with one of its own dimensions, since ids and names are enums.
    OUTPUTS = pytest.mark.parametrize(
        ("output", "dimension_id", "dimension"),
        [
            (SubjectMatterAccuracyOutput, "SMA-S05", "Safety"),
            (ClassroomReadinessOutput, "CR-M01", "Task Clarity"),
        ],
    )

    def _rating(
        self, dimension_id: str, dimension: str, score: str = "PASS", **extra: Any
    ) -> dict[str, Any]:
        return {
            "dimension_id": dimension_id,
            "dimension": dimension,
            "essential": True,
            "explanation": "Each step says what a finished response includes.",
            "score": score,
            **extra,
        }

    @OUTPUTS
    def test_parses_a_rating_per_dimension(
        self, output: type[BaseModel], dimension_id: str, dimension: str
    ) -> None:
        parsed = output.model_validate(
            {
                "dimension_ratings": [
                    self._rating(dimension_id, dimension),
                    self._rating(dimension_id, dimension, "N/A", essential=False),
                ]
            }
        )
        ratings = parsed.dimension_ratings  # type: ignore[attr-defined]
        assert [r.score for r in ratings] == ["PASS", "N/A"]
        assert [r.dimension_id for r in ratings] == [dimension_id, dimension_id]

    @OUTPUTS
    def test_ids_names_and_scores_are_the_contracts_values(
        self, output: type[BaseModel], dimension_id: str, dimension: str
    ) -> None:
        for bad in (
            self._rating(dimension_id, dimension, "MAYBE"),
            self._rating(dimension_id, dimension, score=1),  # type: ignore[arg-type]
            self._rating("XX-01", dimension),
            self._rating(dimension_id, "Some other dimension"),
            self._rating(dimension_id, dimension, extra_field="x"),
            {k: v for k, v in self._rating(dimension_id, dimension).items() if k != "dimension_id"},
        ):
            with pytest.raises(ValidationError):
                output.model_validate({"dimension_ratings": [bad]})

    def test_input_takes_pdf_paths_and_a_required_grade(self) -> None:
        inp = SubjectMatterAccuracyInput(
            resource_pdf_paths=["w.pdf"], subject="ela", grade_level="9"
        )
        assert (inp.resource_pdf_paths, inp.subject) == (["w.pdf"], "ela")
        assert "resource_image_paths" not in inp.model_dump()
        with pytest.raises(ValidationError):
            SubjectMatterAccuracyInput(resource_pdf_paths=["w.pdf"], subject="ela")  # type: ignore[call-arg]

    def test_input_takes_page_images_instead(self) -> None:
        inp = SubjectMatterAccuracyInput(
            resource_image_paths=["p1.png", "p2.png"], subject="math", grade_level="7"
        )
        assert inp.resource_image_paths == ["p1.png", "p2.png"]
        assert "resource_pdf_paths" not in inp.model_dump()
