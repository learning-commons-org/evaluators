"""Classroom Readiness: could a teacher hand this resource to students as it stands?

The resource comes as exactly one of two inputs, both lists of local paths read in the
caller's environment and checked against the contract's bounds before any model call:
``resource_pdf_paths``, one PDF with any answer key and teacher notes (``x-pdf``), or
``resource_image_paths``, one image per page in page order (``x-image``: PNG, JPEG or WebP). The files
are attached to the model request ahead of the text. ``subject`` (``math``, ``ela`` or
``science``) selects the system prompt, and with it the rubric dimensions rated;
``grade_level``
(6 to 12) is required.

One model call on Google, so the flow comes from :class:`SingleStepEvaluator`; the model,
the omitted temperature, the prompt per subject, and the attachments are read from the
contract. The result rates every dimension of the subject's rubric (the universal
criteria, then the subject's own) with ``PASS``, ``FAIL``
or ``N/A`` and an explanation. Each response is checked against the rubric
(:func:`apply_rubric`): it must hold exactly the subject's dimensions, each once, or it is
resampled; ``dimension`` and ``essential`` are set from the rubric, and the ratings are put
in rubric order. There is no single verdict, so the contract declares no ``outcome`` and
:func:`read_outcome` reports none.
"""

from collections.abc import Mapping

from pydantic import BaseModel

from learning_commons_evaluators.contracts import load_contract
from learning_commons_evaluators.evaluators.inputs import InputValue
from learning_commons_evaluators.evaluators.instructional_materials.multisubject._rubric import (
    CLASSROOM_READINESS_RUBRIC,
    apply_rubric,
)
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

    def _checked_output(self, data: BaseModel, values: Mapping[str, InputValue]) -> BaseModel:
        return apply_rubric(data, CLASSROOM_READINESS_RUBRIC, str(values["subject"]))


__all__ = [
    "ClassroomReadinessEvaluator",
    "ClassroomReadinessInput",
    "ClassroomReadinessOutput",
]
