"""Meaning Complexity: grades 4-5 literary texts, on five levels including more_context_needed."""

from __future__ import annotations

import pytest

from learning_commons_evaluators import (
    InputValidationError,
    MeaningComplexityEvaluator,
    MeaningComplexityInput,
    MeaningComplexityOutput,
    Provider,
    get_evaluator,
    read_outcome,
)
from tests.unit.conftest import ProviderFactory

TEXT = "The fox waited by the river until the moon rose, and then it crossed alone."

LEVELS = {
    "slightly_complex",
    "moderately_complex",
    "very_complex",
    "exceedingly_complex",
    "more_context_needed",
}


def test_metadata_is_the_contracts() -> None:
    metadata = MeaningComplexityEvaluator.metadata
    assert metadata.id == "text_complexity.ela_reading.meaning_complexity"
    assert metadata.id_history == ()
    assert metadata.default_providers == (Provider.GOOGLE,)
    assert metadata.supported_grades == ("4", "5")
    assert get_evaluator("text_complexity.ela_reading.meaning_complexity") is metadata


@pytest.mark.parametrize("grade_level", [3, 6])
async def test_rejects_a_grade_outside_4_and_5(
    providers: ProviderFactory, grade_level: int
) -> None:
    evaluator = MeaningComplexityEvaluator(google_api_key="k")
    with pytest.raises(InputValidationError):
        await evaluator.evaluate(text=TEXT, grade_level=grade_level)
    assert providers.created == [] or not providers.last.calls


async def test_rejects_unknown_inputs(providers: ProviderFactory) -> None:
    evaluator = MeaningComplexityEvaluator(google_api_key="k")
    with pytest.raises(
        InputValidationError,
        match='Unknown input "grade". This evaluator accepts: text, grade_level.',
    ):
        await evaluator.evaluate(text=TEXT, grade=4)


async def test_binds_text_grade_and_fk_score(providers: ProviderFactory) -> None:
    evaluator = MeaningComplexityEvaluator(google_api_key="k")
    await evaluator.evaluate(text=TEXT, grade_level=4)
    [system, user] = providers.last.calls[0]["messages"]
    assert system["content"] == evaluator.contract.document("system.txt")
    assert user["content"].startswith(f"Analyze:\nText: {TEXT}\nGrade: 4\nFK Score: ")
    assert providers.last.calls[0]["temperature"] == 1


async def test_returns_a_level_with_nested_details(providers: ProviderFactory) -> None:
    evaluator = MeaningComplexityEvaluator(google_api_key="k")
    evaluation = await evaluator.evaluate(MeaningComplexityInput(text=TEXT, grade_level=5))
    result = evaluation.result
    assert isinstance(result, MeaningComplexityOutput)
    outcome = read_outcome(evaluation, evaluator.metadata.outcome)
    assert outcome.score in LEVELS
    assert outcome.reasoning == result.reasoning
    assert isinstance(result.details.detailed_summary, list)
    assert isinstance(result.details.adjustment_and_scaffolding, list)
    assert isinstance(result.details.recommended_use_cases, list)
