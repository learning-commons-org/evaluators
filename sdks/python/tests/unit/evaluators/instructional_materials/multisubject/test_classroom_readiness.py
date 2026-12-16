"""Classroom Readiness: the contract's PDF or page images, subject prompts and rubric-checked ratings, against a fake provider."""

from __future__ import annotations

from learning_commons_evaluators import (
    ClassroomReadinessEvaluator,
    ClassroomReadinessInput,
    ClassroomReadinessOutput,
)
from learning_commons_evaluators.evaluators.instructional_materials.multisubject._rubric import (
    CLASSROOM_READINESS_RUBRIC,
)
from tests.unit.evaluators.instructional_materials.multisubject._suite import (
    EVALS,
    MultisubjectSuite,
)


class TestClassroomReadiness(MultisubjectSuite):
    evaluator_class = ClassroomReadinessEvaluator
    input_model = ClassroomReadinessInput
    output_model = ClassroomReadinessOutput
    contract_dir = EVALS / "classroom-readiness"
    rubric = CLASSROOM_READINESS_RUBRIC
