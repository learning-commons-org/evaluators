"""Classroom Readiness: the contract's PDF, subject prompts and ratings, against a fake provider."""

from __future__ import annotations

from learning_commons_evaluators import (
    ClassroomReadinessEvaluator,
    ClassroomReadinessInput,
    ClassroomReadinessOutput,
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
