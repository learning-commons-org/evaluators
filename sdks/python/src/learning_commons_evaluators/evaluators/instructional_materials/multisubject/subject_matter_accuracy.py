"""Subject Matter Accuracy: is a classroom resource's content correct for its subject?

``resource_pdf_paths`` is a one-item list holding the local path of the resource as a PDF,
answer key and teacher notes included. Its bytes are read in the caller's environment,
checked against the contract's ``x-pdf`` bounds, and attached to the model request ahead of
the text. ``subject`` (``math``, ``ela`` or ``science``) selects the system prompt, and with
it the rubric dimensions rated; ``grade_level`` is optional.

One model call on Google, so the flow comes from :class:`SingleStepEvaluator`; the model,
the omitted temperature, the prompt per subject, and the attachment are read from the
contract. The result rates every dimension of the subject's rubric, in rubric order, with
``PASS``, ``FAIL`` or ``N/A`` and the reasoning behind it. There is no single verdict, so
the contract declares no ``outcome`` and :func:`read_outcome` reports none.
"""

from learning_commons_evaluators.contracts import load_contract
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from learning_commons_evaluators.schemas.instructional_materials.multisubject.subject_matter_accuracy import (
    EVALUATOR_ID,
    SubjectMatterAccuracyInput,
    SubjectMatterAccuracyOutput,
)


class SubjectMatterAccuracyEvaluator(
    SingleStepEvaluator[SubjectMatterAccuracyInput, SubjectMatterAccuracyOutput]
):
    contract = load_contract(EVALUATOR_ID)
    input_model = SubjectMatterAccuracyInput
    output_model = SubjectMatterAccuracyOutput


__all__ = [
    "SubjectMatterAccuracyEvaluator",
    "SubjectMatterAccuracyInput",
    "SubjectMatterAccuracyOutput",
]
