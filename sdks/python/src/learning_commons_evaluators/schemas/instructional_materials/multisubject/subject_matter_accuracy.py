# GENERATED — do not edit directly.
# Source: evals/instructional-materials/multisubject/subject-matter-accuracy/output_schema.json
#         evals/instructional-materials/multisubject/subject-matter-accuracy/input_schema.json
# Regenerate: make generate-contracts
"""Input and output models for the Subject Matter Accuracy Evaluator."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_serializer

EVALUATOR_ID = "instructional_materials.multisubject.subject_matter_accuracy"


#: Accepted values of ``subject``, as the input schema declares them.
SUBJECT_VALUES: tuple[str, ...] = (
    "math",
    "ela",
    "science",
)


#: Accepted values of ``grade_level``, as the input schema declares them.
GRADE_LEVEL_VALUES: tuple[str, ...] = (
    "6",
    "7",
    "8",
)


class SubjectMatterAccuracyInput(BaseModel):
    """Inputs to the Subject Matter Accuracy Evaluator, named as its input_schema.json declares them."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    resource_pdf_paths: list[str] = Field(description="Path to the classroom resource as a PDF, including any answer key and teacher notes.")
    subject: str = Field(description="Subject of the resource; selects the rubric section applied.")
    grade_level: int | None = Field(default=None, description="Optional target grade: 6, 7 or 8, matching the evaluator's supported grades.")

    @model_serializer(mode="wrap")
    def _serialize(self, serializer: Any) -> Any:
        """Leave an unset optional field out, instead of writing ``null``."""
        dumped = serializer(self)
        if not isinstance(dumped, dict):
            return dumped
        optional = {
            name
            for name, field in type(self).model_fields.items()
            if not field.is_required()
        }
        optional.update(
            field.alias
            for field in type(self).model_fields.values()
            if not field.is_required() and field.alias is not None
        )
        return {
            key: value
            for key, value in dumped.items()
            if value is not None or key not in optional
        }


class DimensionRating(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dimension: str = Field(description="Exact dimension name from the rubric.")
    essential: bool
    explanation: str = Field(description="1-3 sentences naming the item or passage relied on and the deciding rule.")
    label: Literal["PASS", "FAIL", "N/A"]
    score: Literal[1, 0] | None = Field(description="1 for PASS, 0 for FAIL, null for N/A.")


class SubjectMatterAccuracyOutput(BaseModel):
    """Output of the Subject Matter Accuracy Evaluator, per its output_schema.json."""

    model_config = ConfigDict(extra="forbid")

    dimension_ratings: list[DimensionRating] = Field(description="One rating per dimension of the matching subject section, in rubric order.")


__all__ = [
    "SubjectMatterAccuracyInput",
    "SubjectMatterAccuracyOutput",
]
