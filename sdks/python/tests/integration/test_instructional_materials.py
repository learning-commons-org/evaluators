"""Subject Matter Accuracy and Classroom Readiness against their contracts' fixtures, live.

Each fixture case is one synthetic classroom resource under ``resources/``, attached as a PDF
or as page images, with its subject and grade and the designed score for **one** rubric
dimension. The evaluator rates every dimension of the subject's rubric in one call; the case
passes when the rating for its ``dimension_id`` carries the expected score. Scores are PASS,
FAIL or N/A, with no neighbours, so the match is exact. Each case gets up to three attempts,
since a single call can land on the wrong side of a borderline item.

Every response must also pass the rubric check, which the SDK applies itself: so a passing
case also shows the model returned exactly the subject's dimensions.

The shared pilot suite skips these evaluators (they attach files and declare no outcome),
so this is the only place the attachments, the per-subject system prompt and the model's
ratings are exercised together; the unit tests use a fake provider.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from learning_commons_evaluators import (
    ClassroomReadinessEvaluator,
    SubjectMatterAccuracyEvaluator,
)
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from tests.integration.conftest import EVALS_ROOT, fixtures_for, keys_for

ATTEMPTS = 3
#: The inputs that name files, relative to the contract's directory in the fixtures.
ATTACHED = {"resource_pdf_paths", "resource_image_paths"}
EVALUATORS: dict[str, type[SingleStepEvaluator[Any, Any]]] = {
    "subject-matter-accuracy": SubjectMatterAccuracyEvaluator,
    "classroom-readiness": ClassroomReadinessEvaluator,
}
CASES = [
    (name, case)
    for name, evaluator in EVALUATORS.items()
    for case in fixtures_for(evaluator.contract)
]


def test_there_are_fixtures_to_run() -> None:
    # Not marked: it guards against the live cases below passing vacuously.
    for evaluator in EVALUATORS.values():
        assert fixtures_for(evaluator.contract)


@pytest.mark.integration
@pytest.mark.parametrize(
    ("name", "case"), CASES, ids=lambda v: v if isinstance(v, str) else v["id"]
)
async def test_fixture(name: str, case: dict[str, Any]) -> None:
    evaluator_class = EVALUATORS[name]
    contract = evaluator_class.contract
    evaluator = evaluator_class(**keys_for(contract), telemetry=False)
    directory: Path = EVALS_ROOT / "instructional-materials/multisubject" / name
    inputs = {
        key: [str(directory / p) for p in value] if key in ATTACHED else value
        for key, value in case["input"].items()
    }
    dimension_id, expected = case["expected"]["dimension_id"], case["expected"]["score"]
    model = contract.steps[0].model
    assert model is not None

    seen: list[str] = []
    for _ in range(ATTEMPTS):
        evaluation = await evaluator.evaluate(**inputs)
        assert evaluation.metadata.model == f"{model.provider.value}:{model.name}"
        assert evaluation.metadata.token_usage.input_tokens > 0
        ratings = {r.dimension_id: r for r in evaluation.result.dimension_ratings}
        rating = ratings[dimension_id]  # the rubric check guarantees every dimension
        seen.append(rating.score)
        if rating.score == expected:
            return

    pytest.fail(
        f"{name} {case['id']}: expected {dimension_id} = {expected} in {ATTEMPTS} attempts; "
        f"saw {seen}"
    )
