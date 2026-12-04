"""Meaning Complexity: the Meaning dimension of qualitative text complexity.

For literary texts at grades 4 and 5. One model call on Google, with ``{fk_score}`` from
``textstat``. Rates the text on five levels: the four complexity levels plus
``more_context_needed``, which has no neighbor on the scale.
"""

from learning_commons_evaluators.contracts import load_contract
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from learning_commons_evaluators.schemas.text_complexity.ela_reading.meaning_complexity import (
    EVALUATOR_ID,
    MeaningComplexityInput,
    MeaningComplexityOutput,
)


class MeaningComplexityEvaluator(
    SingleStepEvaluator[MeaningComplexityInput, MeaningComplexityOutput]
):
    contract = load_contract(EVALUATOR_ID)
    input_model = MeaningComplexityInput
    output_model = MeaningComplexityOutput


__all__ = [
    "MeaningComplexityEvaluator",
    "MeaningComplexityInput",
    "MeaningComplexityOutput",
]
