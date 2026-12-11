"""Subject Matter Accuracy: the contract's PDF or page images, subject prompts and rubric-checked ratings, against a fake provider."""

from __future__ import annotations

from learning_commons_evaluators import (
    SubjectMatterAccuracyEvaluator,
    SubjectMatterAccuracyInput,
    SubjectMatterAccuracyOutput,
)
from learning_commons_evaluators.evaluators.instructional_materials.multisubject._rubric import (
    SUBJECT_MATTER_ACCURACY_RUBRIC,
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
    rubric = SUBJECT_MATTER_ACCURACY_RUBRIC
