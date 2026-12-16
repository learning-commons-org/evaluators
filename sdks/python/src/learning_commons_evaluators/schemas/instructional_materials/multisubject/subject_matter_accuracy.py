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
    "9",
    "10",
    "11",
    "12",
)


class SubjectMatterAccuracyInput(BaseModel):
    """Inputs to the Subject Matter Accuracy Evaluator, named as its input_schema.json declares them."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    resource_pdf_paths: list[str] | None = Field(default=None, description="Path to the classroom resource as a PDF, including any answer key and teacher notes, as a one-item array. Provide either this or resource_image_paths, not both.")
    resource_image_paths: list[str] | None = Field(default=None, description="Alternative to resource_pdf_paths: the same resource as page images, one path per page, in page order (the first path is page 1). Include any answer key pages. Provide either this or resource_pdf_paths, not both.")
    subject: str = Field(description="Subject of the resource; selects the rubric section applied.")
    grade_level: int = Field(description="Target grade: 6 through 12, matching the evaluator's supported grades.")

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

    dimension: Literal["Mathematical accuracy of student-facing content", "Real World Context Makes Mathematical Sense", "Notation is correct and locale-appropriate", "Mathematical integrity of figures", "Construct fidelity", "Task cannot be solved by surface cues", "Linguistic load does not exceed the mathematical demand", "The representation fits this mathematics", "The numbers are chosen deliberately", "The mathematics is unpacked, not compressed into a single rule", "ELA content is accurate", "The text is worth reading", "The text is in band", "Questions require this text", "Writing is grounded in sources", "The text is the right vehicle for the skill", "Scientific Accuracy", "Grade Band Alignment", "Nature of Science", "Visual Content Accuracy", "Safety"] = Field(description="Display name of the dimension, exactly as in the rubric.")
    essential: bool = Field(description="Fixed property of the rubric dimension; set from the rubric, not judged.")
    explanation: str = Field(description="1-4 sentences naming the item or passage relied on and the deciding rule. When the score is FAIL, also say what must change to fix it (the item, the problem and the fix).")
    score: Literal["PASS", "FAIL", "N/A"] = Field(description="PASS, FAIL or N/A.")
    dimension_id: Literal["SMA-M01", "SMA-M02", "SMA-M03", "SMA-M04", "SMA-M05", "SMA-M06", "SMA-M07", "SMA-M08", "SMA-M09", "SMA-M10", "SMA-E01", "SMA-E02", "SMA-E03", "SMA-E04", "SMA-E05", "SMA-E06", "SMA-E07", "SMA-S01", "SMA-S02", "SMA-S03", "SMA-S04", "SMA-S05"] = Field(description="Stable machine key of the dimension. Never changes when the display name is edited.")


class SubjectMatterAccuracyOutput(BaseModel):
    """Output of the Subject Matter Accuracy Evaluator, per its output_schema.json."""

    model_config = ConfigDict(extra="forbid")

    dimension_ratings: list[DimensionRating] = Field(description="One rating per dimension of the matching subject section, in rubric order.")


__all__ = [
    "SubjectMatterAccuracyInput",
    "SubjectMatterAccuracyOutput",
]
