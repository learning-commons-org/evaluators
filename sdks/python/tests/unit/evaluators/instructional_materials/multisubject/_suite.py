"""Tests shared by the two multisubject instructional-materials evaluators.

Subject Matter Accuracy and Classroom Readiness share one contract shape: a PDF attached
ahead of the text, a system prompt chosen by ``subject``, an optional ``grade_level``, a
rating per rubric dimension, and no single verdict. Each evaluator's test module subclasses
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
    Provider,
    read_outcome,
)
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from tests.unit.conftest import ProviderFactory

EVALS = Path(__file__).resolve().parents[7] / "evals/instructional-materials/multisubject"
#: A valid three-page PDF from the SDK's own test fixtures, so no contract worksheet is needed.
PDF = Path(__file__).resolve().parents[4] / "fixtures/pdfs/3-pages.pdf"


class MultisubjectSuite:
    evaluator_class: ClassVar[type[SingleStepEvaluator[Any, Any]]]
    input_model: ClassVar[type[BaseModel]]
    output_model: ClassVar[type[BaseModel]]
    contract_dir: ClassVar[Path]

    @property
    def config(self) -> dict[str, Any]:
        return json.loads((self.contract_dir / "config.json").read_text(encoding="utf-8"))

    @property
    def step(self) -> dict[str, Any]:
        return self.config["steps"][0]

    def payload(self) -> BaseModel:
        return self.output_model.model_validate(
            {
                "dimension_ratings": [
                    {
                        "dimension": "Task Clarity",
                        "essential": True,
                        "explanation": "Item 3 names the activity without saying what it must contain.",
                        "label": "FAIL",
                        "score": 0,
                    },
                    {
                        "dimension": "Visuals serve the reading",
                        "essential": False,
                        "explanation": "No visuals present.",
                        "label": "N/A",
                        "score": None,
                    },
                ]
            }
        )

    @pytest.fixture
    def providers(self) -> Any:
        expected = self.output_model

        def payload(schema: type[BaseModel]) -> BaseModel:
            assert schema is expected
            return self.payload()

        factory = ProviderFactory(payload=payload)
        with patch("learning_commons_evaluators.evaluators.base.create_provider", factory):
            yield factory

    def evaluator(self, **overrides: Any) -> SingleStepEvaluator[Any, Any]:
        return self.evaluator_class(google_api_key="test-key", telemetry=False, **overrides)

    def inputs(self, **overrides: Any) -> dict[str, Any]:
        return {"resource_pdf_paths": [str(PDF)], "subject": "math", "grade_level": "6"} | overrides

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
        await self.evaluator().evaluate(**self.inputs(subject=subject))
        files = self.step["prompt"]["messages"][0]["variants"]["files"]
        expected = (self.contract_dir / files[subject]["source_path"]).read_text(encoding="utf-8")
        assert providers.calls[0]["messages"][0]["content"] == expected

    async def test_fills_the_subject_and_grade_into_the_user_prompt(
        self, providers: ProviderFactory
    ) -> None:
        await self.evaluator().evaluate(**self.inputs(subject="science", grade_level="7"))
        user = providers.calls[0]["messages"][1]["content"]
        template = (self.contract_dir / "user.txt").read_text(encoding="utf-8")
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
        await self.reject(providers, "subject is required", resource_pdf_paths=[str(PDF)])

    async def test_rejects_a_missing_pdf(self, providers: ProviderFactory) -> None:
        await self.reject(providers, "resource_pdf_paths is required", subject="math")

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
        not_a_pdf = str(self.contract_dir / "user.txt")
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
