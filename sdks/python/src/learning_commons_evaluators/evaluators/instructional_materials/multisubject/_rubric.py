"""The rubric each instructional-materials evaluator rates against, and the check that applies it.

For each subject: every dimension's stable id, display name and whether it is essential
(must-pass), in rubric order. The model is asked for all three, but none is a judgment about
the resource, so after each call :func:`apply_rubric` requires exactly the subject's
dimensions, each once, sets ``dimension`` and ``essential`` from this table, and returns the
ratings in rubric order. Scores and explanations are never changed.

The tables copy each contract's ``rubric.json``, which the SDK does not load at run time
because ``config.json`` does not reference it. A unit test holds the two equal.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, cast

from pydantic import BaseModel

from learning_commons_evaluators.errors import LLMOutputProcessingError


@dataclass(frozen=True)
class RubricDimension:
    """One rubric dimension: its stable id, display name, and whether it is must-pass."""

    dimension_id: str
    dimension: str
    essential: bool


Rubric = Mapping[str, Sequence[RubricDimension]]

SUBJECT_MATTER_ACCURACY_RUBRIC: Rubric = {
    "math": (
        RubricDimension(
            "SMA-M01", "Mathematical accuracy of student-facing content", essential=True
        ),
        RubricDimension("SMA-M02", "Real World Context Makes Mathematical Sense", essential=True),
        RubricDimension("SMA-M03", "Notation is correct and locale-appropriate", essential=False),
        RubricDimension("SMA-M04", "Mathematical integrity of figures", essential=False),
        RubricDimension("SMA-M05", "Construct fidelity", essential=False),
        RubricDimension("SMA-M06", "Task cannot be solved by surface cues", essential=False),
        RubricDimension(
            "SMA-M07", "Linguistic load does not exceed the mathematical demand", essential=False
        ),
        RubricDimension("SMA-M08", "The representation fits this mathematics", essential=False),
        RubricDimension("SMA-M09", "The numbers are chosen deliberately", essential=False),
        RubricDimension(
            "SMA-M10",
            "The mathematics is unpacked, not compressed into a single rule",
            essential=False,
        ),
    ),
    "ela": (
        RubricDimension("SMA-E01", "ELA content is accurate", essential=True),
        RubricDimension("SMA-E02", "Construct fidelity", essential=False),
        RubricDimension("SMA-E03", "The text is worth reading", essential=False),
        RubricDimension("SMA-E04", "The text is in band", essential=False),
        RubricDimension("SMA-E05", "Questions require this text", essential=False),
        RubricDimension("SMA-E06", "Writing is grounded in sources", essential=False),
        RubricDimension("SMA-E07", "The text is the right vehicle for the skill", essential=False),
    ),
    "science": (
        RubricDimension("SMA-S01", "Scientific Accuracy", essential=True),
        RubricDimension("SMA-S02", "Grade Band Alignment", essential=True),
        RubricDimension("SMA-S03", "Nature of Science", essential=False),
        RubricDimension("SMA-S04", "Visual Content Accuracy", essential=True),
        RubricDimension("SMA-S05", "Safety", essential=True),
    ),
}

CLASSROOM_READINESS_RUBRIC: Rubric = {
    "math": (
        RubricDimension("CR-M01", "Task Clarity", essential=True),
        RubricDimension("CR-M02", "Prompts and Responses", essential=False),
        RubricDimension("CR-M03", "Student Support and Scaffolding", essential=False),
        RubricDimension("CR-M04", "Blank Structure Value", essential=False),
        RubricDimension("CR-M05", "Sufficient Practice", essential=False),
        RubricDimension("CR-M06", "Answer Key Delivery", essential=False),
        RubricDimension("CR-M07", "Answer Key Quality", essential=False),
        RubricDimension("CR-M08", "Concept is elicited, not asserted", essential=False),
        RubricDimension(
            "CR-M09", "Representations are connected, not merely co-present", essential=False
        ),
        RubricDimension(
            "CR-M10", "Students must construct an approach for at least some items", essential=False
        ),
        RubricDimension("CR-M11", "The item set forces strategy discrimination", essential=False),
        RubricDimension("CR-M12", "Items build on one another", essential=False),
        RubricDimension("CR-M13", "Usable Middle School Context", essential=False),
    ),
    "ela": (
        RubricDimension("CR-E01", "Task Clarity", essential=True),
        RubricDimension("CR-E02", "Prompts and Responses", essential=False),
        RubricDimension("CR-E03", "Student Support and Scaffolding", essential=False),
        RubricDimension("CR-E04", "Blank Structure Value", essential=False),
        RubricDimension("CR-E05", "Sufficient Practice", essential=False),
        RubricDimension("CR-E06", "Answer Key Delivery", essential=False),
        RubricDimension("CR-E07", "Answer Key Quality", essential=False),
        RubricDimension("CR-E08", "Questions build toward the whole text", essential=True),
        RubricDimension("CR-E09", "Scaffolds match this text's demands", essential=False),
        RubricDimension("CR-E10", "Sentence work connects to real writing", essential=False),
        RubricDimension("CR-E11", "The organiser reflects textual structure", essential=False),
        RubricDimension("CR-E12", "Answer guidance fits open response", essential=True),
        RubricDimension("CR-E13", "Visuals serve the reading", essential=False),
    ),
    "science": (
        RubricDimension("CR-S01", "Task Clarity", essential=True),
        RubricDimension("CR-S02", "Prompts and Responses", essential=False),
        RubricDimension("CR-S03", "Student Support and Scaffolding", essential=False),
        RubricDimension("CR-S04", "Blank Structure Value", essential=False),
        RubricDimension("CR-S05", "Sufficient Practice", essential=False),
        RubricDimension("CR-S06", "Answer Key Delivery", essential=False),
        RubricDimension("CR-S07", "Answer Key Quality", essential=False),
        RubricDimension("CR-S08", "CCCs and SEPs", essential=False),
        RubricDimension("CR-S09", "Real-World Connection", essential=False),
        RubricDimension("CR-S10", "CER Structure", essential=False),
    ),
}


def apply_rubric(data: BaseModel, rubric: Rubric, subject: str) -> BaseModel:
    """``data`` with its ratings checked and normalised against ``rubric[subject]``.

    :raises LLMOutputProcessingError: a dimension of the subject is missing, repeated, or one
        from outside it is present. Retryable, so the response is resampled.
    """
    expected = rubric[subject]
    ratings: list[Any] = list(cast(Any, data).dimension_ratings)
    got = [rating.dimension_id for rating in ratings]
    wanted = [d.dimension_id for d in expected]
    if len(got) != len(set(got)) or set(got) != set(wanted):
        missing = sorted(set(wanted) - set(got))
        unexpected = sorted(set(got) - set(wanted))
        repeated = sorted({i for i in got if got.count(i) > 1})
        raise LLMOutputProcessingError(
            f"Dimension ratings do not match the {subject} rubric: "
            f"missing [{', '.join(missing)}], unexpected [{', '.join(unexpected)}], "
            f"repeated [{', '.join(repeated)}]."
        )
    by_id = {rating.dimension_id: rating for rating in ratings}
    normalised = [
        by_id[d.dimension_id].model_copy(
            update={"dimension": d.dimension, "essential": d.essential}
        )
        for d in expected
    ]
    return data.model_copy(update={"dimension_ratings": normalised})


__all__ = [
    "CLASSROOM_READINESS_RUBRIC",
    "SUBJECT_MATTER_ACCURACY_RUBRIC",
    "Rubric",
    "RubricDimension",
    "apply_rubric",
]
