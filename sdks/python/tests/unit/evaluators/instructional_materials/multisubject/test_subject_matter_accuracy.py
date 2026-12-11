"""Subject Matter Accuracy: the contract's PDF, subject prompts and ratings, against a fake provider."""

from __future__ import annotations

from learning_commons_evaluators import (
    SubjectMatterAccuracyEvaluator,
    SubjectMatterAccuracyInput,
    SubjectMatterAccuracyOutput,
)
from tests.unit.evaluators.instructional_materials.multisubject._suite import (
    EVALS,
    MultisubjectSuite,
)


class TestSubjectMatterAccuracy(MultisubjectSuite):
    evaluator_class = SubjectMatterAccuracyEvaluator
    input_model = SubjectMatterAccuracyInput
    output_model = SubjectMatterAccuracyOutput
    contract_dir = EVALS / "subject-matter-accuracy"
