"""Tests shared by the two multisubject instructional-materials evaluators.

Subject Matter Accuracy and Classroom Readiness share one contract shape: a PDF or page
images attached ahead of the text, a system prompt chosen by ``subject``, an optional
``grade_level`` (6-8, required), a rating per rubric dimension checked against the rubric, and no single
verdict. Each evaluator's test module subclasses
:class:`MultisubjectSuite` with its own evaluator, models and contract directory.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, ClassVar
from unittest.mock import patch

import pytest
from pydantic import BaseModel

from learning_commons_evaluators import (
    ConfigurationError,
    InputValidationError,
    LLMOutputProcessingError,
    Provider,
    read_outcome,
)
from learning_commons_evaluators.evaluators.instructional_materials.multisubject._rubric import (
    Rubric,
)
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from tests.conftest import EventSink
from tests.unit.conftest import ProviderFactory

EVALS = Path(__file__).resolve().parents[7] / "evals/instructional-materials/multisubject"
#: A valid three-page PDF from the SDK's own test fixtures, so no contract worksheet is needed.
PDF = Path(__file__).resolve().parents[4] / "fixtures/pdfs/3-pages.pdf"


class MultisubjectSuite:
    evaluator_class: ClassVar[type[SingleStepEvaluator[Any, Any]]]
    input_model: ClassVar[type[BaseModel]]
    output_model: ClassVar[type[BaseModel]]
    contract_dir: ClassVar[Path]
    rubric: ClassVar[Rubric]

    @property
    def config(self) -> dict[str, Any]:
        return json.loads((self.contract_dir / "config.json").read_text(encoding="utf-8"))

    @property
    def step(self) -> dict[str, Any]:
        return self.config["steps"][0]

    def ratings(self, subject: str = "math") -> list[dict[str, Any]]:
        """One rating per dimension of ``subject``'s rubric, as a well-behaved model returns them."""
        return [
            {
                "dimension_id": d.dimension_id,
                "dimension": d.dimension,
                "essential": d.essential,
                "explanation": f"Rated {d.dimension_id} on item 3.",
                "score": "FAIL" if d.essential else "N/A",
            }
            for d in self.rubric[subject]
        ]

    def payload(self, ratings: list[dict[str, Any]] | None = None) -> BaseModel:
        return self.output_model.model_validate(
            {"dimension_ratings": self.ratings() if ratings is None else ratings}
        )

    @pytest.fixture
    def providers(self) -> Any:
        expected = self.output_model
        #: Responses to return in turn; the last repeats. Tests replace it to script the model.
        self.responses: list[BaseModel] = [self.payload()]

        def payload(schema: type[BaseModel]) -> BaseModel:
            assert schema is expected
            return self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]

        factory = ProviderFactory(payload=payload)
        with patch("learning_commons_evaluators.evaluators.base.create_provider", factory):
            yield factory

    def evaluator(self, **overrides: Any) -> SingleStepEvaluator[Any, Any]:
        return self.evaluator_class(google_api_key="test-key", telemetry=False, **overrides)

    def inputs(self, **overrides: Any) -> dict[str, Any]:
        return {"resource_pdf_paths": [str(PDF)], "subject": "math", "grade_level": "6"} | overrides

    def pages(self) -> list[str]:
        """The page images of one of the contract's synthetic worksheets, in page order."""
        folder = self.contract_dir / "resources/synthetic-math-g8-30"
        return [str(path) for path in sorted(folder.glob("page-*.png"))]

    def page_inputs(self, **overrides: Any) -> dict[str, Any]:
        return {
            "resource_image_paths": self.pages(),
            "subject": "math",
            "grade_level": "8",
        } | overrides

    # Construction and metadata -------------------------------------------------------------

    def test_requires_the_google_key(self) -> None:
        with pytest.raises(ConfigurationError, match="Missing required credential: google_api_key"):
            self.evaluator_class(google_api_key="", telemetry=False)

    def test_identity_comes_from_config_json(self) -> None:
        metadata = self.evaluator_class.metadata
        evaluator = self.config["evaluator"]
        assert metadata.id == evaluator["id"]
        assert metadata.stable_id == evaluator["stable_id"]
        assert metadata.name == evaluator["name"]
        assert metadata.supported_grades == tuple(evaluator["supported_grades"])

    def test_is_google_only_as_the_contract_declares(self) -> None:
        assert self.evaluator_class.metadata.default_providers == (Provider.GOOGLE,)

    def test_declares_no_outcome_because_there_is_no_single_verdict(self) -> None:
        assert "outcome" not in self.config
        assert self.evaluator_class.metadata.outcome is None

    # The model call ----------------------------------------------------------------------

    async def test_attaches_the_pdf_and_keeps_its_path_out_of_the_prompt(
        self, providers: ProviderFactory
    ) -> None:
        await self.evaluator().evaluate(**self.inputs())
        [call] = providers.calls
        system, user = call["messages"]
        assert (system["role"], user["role"]) == ("system", "user")
        [pdf] = call["attachments"]
        assert pdf.data == PDF.read_bytes()
        assert pdf.media_type == "application/pdf"
        assert str(PDF) not in user["content"]
        assert str(PDF) not in system["content"]

    @pytest.mark.parametrize("subject", ["math", "ela", "science"])
    async def test_sends_the_system_prompt_for_the_callers_subject(
        self, providers: ProviderFactory, subject: str
    ) -> None:
        self.responses = [self.payload(self.ratings(subject))]
        await self.evaluator().evaluate(**self.inputs(subject=subject))
        files = self.step["prompt"]["messages"][0]["variants"]["files"]
        expected = (self.contract_dir / files[subject]["source_path"]).read_text(encoding="utf-8")
        assert providers.calls[0]["messages"][0]["content"] == expected

    async def test_fills_the_subject_and_grade_into_the_user_prompt(
        self, providers: ProviderFactory
    ) -> None:
        self.responses = [self.payload(self.ratings("science"))]
        await self.evaluator().evaluate(**self.inputs(subject="science", grade_level="7"))
        user = providers.calls[0]["messages"][1]["content"]
        template = (self.contract_dir / "prompts/user.txt").read_text(encoding="utf-8")
        assert user == template.replace("{subject}", "science").replace("{grade_level}", "7")

    async def test_omits_the_temperature_as_the_contract_declares(
        self, providers: ProviderFactory
    ) -> None:
        assert self.step["generation"]["temperature"] is None
        await self.evaluator().evaluate(**self.inputs())
        assert providers.calls[0]["temperature"] is None

    async def test_takes_the_input_model(self, providers: ProviderFactory) -> None:
        await self.evaluator().evaluate(self.input_model(**self.inputs()))
        assert len(providers.calls[0]["attachments"]) == 1

    async def test_attaches_page_images_in_page_order(self, providers: ProviderFactory) -> None:
        pages = self.pages()
        await self.evaluator().evaluate(**self.page_inputs())
        [call] = providers.calls
        attached = call["attachments"]
        assert [a.data for a in attached] == [Path(p).read_bytes() for p in pages]
        assert {a.media_type for a in attached} == {"image/png"}
        for page in pages:
            assert page not in call["messages"][1]["content"]

    # The rubric check --------------------------------------------------------------------

    async def test_sets_names_and_essential_from_the_rubric_and_returns_rubric_order(
        self, providers: ProviderFactory
    ) -> None:
        answered = self.ratings()[::-1]
        for rating in answered:
            rating["essential"] = not rating["essential"]
        # Two names swapped: each still one the schema accepts, but on the wrong dimension.
        answered[0]["dimension"], answered[1]["dimension"] = (
            answered[1]["dimension"],
            answered[0]["dimension"],
        )
        self.responses = [self.payload(answered)]
        evaluation = await self.evaluator().evaluate(**self.inputs())
        assert len(providers.calls) == 1, "corrected in place, not resampled"
        returned = evaluation.result.model_dump()["dimension_ratings"]
        assert [r["dimension_id"] for r in returned] == [
            d.dimension_id for d in self.rubric["math"]
        ]
        assert [r["essential"] for r in returned] == [d.essential for d in self.rubric["math"]]
        assert [r["dimension"] for r in returned] == [d.dimension for d in self.rubric["math"]]
        # Scores and explanations are the model's own, untouched.
        by_id = {r["dimension_id"]: r for r in answered}
        for rating in returned:
            assert rating["score"] == by_id[rating["dimension_id"]]["score"]
            assert rating["explanation"] == by_id[rating["dimension_id"]]["explanation"]

    async def test_resamples_a_response_missing_a_dimension(
        self, providers: ProviderFactory
    ) -> None:
        self.responses = [self.payload(self.ratings()[1:]), self.payload()]
        evaluation = await self.evaluator().evaluate(**self.inputs())
        assert len(providers.calls) == 2
        assert evaluation.result == self.payload()

    @pytest.mark.parametrize("fault", ["missing", "repeated", "other subject"])
    async def test_raises_when_the_dimensions_never_match_the_rubric(
        self, providers: ProviderFactory, fault: str
    ) -> None:
        ratings = self.ratings()
        if fault == "missing":
            ratings = ratings[:-1]
        elif fault == "repeated":
            ratings = [*ratings, ratings[0]]
        else:
            ratings = [*ratings[:-1], self.ratings("ela")[0]]
        self.responses = [self.payload(ratings)]
        with pytest.raises(LLMOutputProcessingError, match="do not match the math rubric"):
            await self.evaluator(max_retries=1).evaluate(**self.inputs())
        assert len(providers.calls) == 2, "one resample, then the error"

    async def test_reports_the_usage_of_a_refused_response(
        self, providers: ProviderFactory, event_sink: EventSink
    ) -> None:
        # The model answered and the call was billed, so the error event counts it.
        self.responses = [self.payload(self.ratings()[1:])]
        evaluator = self.evaluator_class(google_api_key="test-key", max_retries=0)
        with pytest.raises(LLMOutputProcessingError):
            await evaluator.evaluate(**self.inputs())
        [event] = event_sink.events()
        assert event["status"] == "error"
        assert event["error_code"] == "LLMOutputProcessingError"
        [stage] = event["metadata"]["stage_details"]
        assert stage["token_usage"] == {"input_tokens": 7, "output_tokens": 3}
        assert event["token_usage"] == {"input_tokens": 7, "output_tokens": 3}

    def test_rubric_table_matches_the_contracts_rubric_json(self) -> None:
        declared = json.loads((self.contract_dir / "rubric.json").read_text(encoding="utf-8"))
        assert {
            subject: [
                {"dimension_id": d.dimension_id, "dimension": d.dimension, "essential": d.essential}
                for d in dimensions
            ]
            for subject, dimensions in self.rubric.items()
        } == {k: v for k, v in declared.items() if not k.startswith("$")}

    def test_rubric_ids_and_names_are_the_output_schemas_enums(self) -> None:
        output = json.loads((self.contract_dir / "output_schema.json").read_text(encoding="utf-8"))
        rating = output["$defs"]["DimensionRating"]["properties"]
        dimensions = [d for subject in self.rubric.values() for d in subject]
        assert sorted(d.dimension_id for d in dimensions) == sorted(rating["dimension_id"]["enum"])
        assert {d.dimension for d in dimensions} == set(rating["dimension"]["enum"])

    async def test_maps_the_response_onto_the_envelope_with_no_outcome(
        self, providers: ProviderFactory
    ) -> None:
        evaluation = await self.evaluator().evaluate(**self.inputs())
        assert evaluation.evaluator == self.config["evaluator"]["id"]
        assert evaluation.result == self.payload()
        model = self.step["model"]
        assert evaluation.metadata.model == f"{model['provider']}:{model['name']}"
        assert read_outcome(evaluation, self.evaluator_class.metadata.outcome).score is None

    # Input validation --------------------------------------------------------------------

    async def reject(self, providers: ProviderFactory, match: str, **inputs: Any) -> None:
        with pytest.raises(InputValidationError, match=match):
            await self.evaluator().evaluate(**inputs)
        assert providers.calls == [], "rejected before any model call"

    async def test_rejects_a_subject_outside_its_enum(self, providers: ProviderFactory) -> None:
        await self.reject(providers, "subject", **self.inputs(subject="history"))

    async def test_rejects_a_missing_subject(self, providers: ProviderFactory) -> None:
        await self.reject(
            providers, "subject is required", resource_pdf_paths=[str(PDF)], grade_level="6"
        )

    async def test_rejects_a_missing_grade(self, providers: ProviderFactory) -> None:
        await self.reject(
            providers, "grade_level is required", resource_pdf_paths=[str(PDF)], subject="math"
        )

    @pytest.mark.parametrize("grade", ["5", "9", "12"])
    async def test_rejects_a_grade_outside_6_to_8(
        self, providers: ProviderFactory, grade: str
    ) -> None:
        await self.reject(providers, "grade_level", **self.inputs(grade_level=grade))

    async def test_accepts_every_grade_from_6_to_8(self, providers: ProviderFactory) -> None:
        for grade in ("6", "7", "8"):
            await self.evaluator().evaluate(**self.inputs(grade_level=grade))
        assert len(providers.calls) == 3

    async def test_rejects_neither_a_pdf_nor_images(self, providers: ProviderFactory) -> None:
        await self.reject(
            providers,
            "Provide exactly one of resource_pdf_paths, resource_image_paths; received none",
            subject="math",
        )

    async def test_rejects_both_a_pdf_and_images(self, providers: ProviderFactory) -> None:
        await self.reject(
            providers,
            "received resource_pdf_paths, resource_image_paths",
            **self.inputs(resource_image_paths=self.pages()),
        )

    async def test_rejects_a_page_that_is_not_an_image_by_its_bytes(
        self, providers: ProviderFactory
    ) -> None:
        await self.reject(
            providers,
            r"resource_image_paths\[1\]",
            **self.page_inputs(resource_image_paths=[self.pages()[0], str(PDF)]),
        )

    async def test_rejects_more_than_25_pages(self, providers: ProviderFactory) -> None:
        await self.reject(
            providers,
            "at most 25 items; received 26",
            **self.page_inputs(resource_image_paths=[self.pages()[0]] * 26),
        )

    async def test_rejects_a_single_path_passed_as_a_string(
        self, providers: ProviderFactory
    ) -> None:
        await self.reject(
            providers,
            "resource_pdf_paths must be an array",
            **self.inputs(resource_pdf_paths=str(PDF)),
        )

    async def test_rejects_more_than_one_pdf(self, providers: ProviderFactory) -> None:
        await self.reject(
            providers,
            "at most 1 item; received 2",
            **self.inputs(resource_pdf_paths=[str(PDF)] * 2),
        )

    async def test_rejects_a_file_that_is_not_a_pdf_by_its_bytes(
        self, providers: ProviderFactory
    ) -> None:
        not_a_pdf = str(self.contract_dir / "prompts/user.txt")
        await self.reject(
            providers, "is not a readable PDF", **self.inputs(resource_pdf_paths=[not_a_pdf])
        )

    async def test_rejects_a_missing_file(self, providers: ProviderFactory) -> None:
        missing = str(self.contract_dir / "nope.pdf")
        await self.reject(
            providers,
            r"resource_pdf_paths\[0\]: could not read file",
            **self.inputs(resource_pdf_paths=[missing]),
        )
