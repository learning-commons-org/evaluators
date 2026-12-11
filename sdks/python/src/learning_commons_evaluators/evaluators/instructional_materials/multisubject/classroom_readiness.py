"""Classroom Readiness: could a teacher hand this resource to students as it stands?

``resource_pdf_paths`` is a one-item list holding the local path of the resource as a PDF,
answer key and teacher notes included. Its bytes are read in the caller's environment,
checked against the contract's ``x-pdf`` bounds, and attached to the model request ahead of
the text. ``subject`` (``math``, ``ela`` or ``science``) selects the system prompt, and with
it the rubric dimensions rated; ``grade_level`` is optional.

One model call on Google, so the flow comes from :class:`SingleStepEvaluator`; the model,
the omitted temperature, the prompt per subject, and the attachment are read from the
contract. The result rates every dimension of the subject's rubric (the universal criteria, then the subject's own), in rubric order, with
``PASS``, ``FAIL`` or ``N/A`` and the reasoning behind it. There is no single verdict, so
the contract declares no ``outcome`` and :func:`read_outcome` reports none.
"""

from learning_commons_evaluators.contracts import load_contract
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from learning_commons_evaluators.schemas.instructional_materials.multisubject.classroom_readiness import (
    EVALUATOR_ID,
    ClassroomReadinessInput,
    ClassroomReadinessOutput,
)


class ClassroomReadinessEvaluator(
    SingleStepEvaluator[ClassroomReadinessInput, ClassroomReadinessOutput]
):
    contract = load_contract(EVALUATOR_ID)
    input_model = ClassroomReadinessInput
    output_model = ClassroomReadinessOutput


__all__ = [
    "ClassroomReadinessEvaluator",
    "ClassroomReadinessInput",
    "ClassroomReadinessOutput",
]
