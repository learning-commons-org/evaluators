# GENERATED — do not edit directly.
# Source: evals/instructional-materials/multisubject/classroom-readiness/output_schema.json
#         evals/instructional-materials/multisubject/classroom-readiness/input_schema.json
# Regenerate: make generate-contracts
"""Input and output models for the Classroom Readiness Evaluator."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_serializer

EVALUATOR_ID = "instructional_materials.multisubject.classroom_readiness"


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


class ClassroomReadinessInput(BaseModel):
    """Inputs to the Classroom Readiness Evaluator, named as its input_schema.json declares them."""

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

    dimension: Literal["Task Clarity", "Prompts and Responses", "Student Support and Scaffolding", "Blank Structure Value", "Sufficient Practice", "Answer Key Delivery", "Answer Key Quality", "Concept is elicited, not asserted", "Representations are connected, not merely co-present", "Students must construct an approach for at least some items", "The item set forces strategy discrimination", "Items build on one another", "Usable Middle School Context", "Questions build toward the whole text", "Scaffolds match this text's demands", "Sentence work connects to real writing", "The organiser reflects textual structure", "Answer guidance fits open response", "Visuals serve the reading", "CCCs and SEPs", "Real-World Connection", "CER Structure"] = Field(description="Display name of the dimension, exactly as in the rubric.")
    essential: bool = Field(description="Fixed property of the rubric dimension; set from the rubric, not judged.")
    explanation: str = Field(description="1-4 sentences naming the item or passage relied on and the deciding rule. When the score is FAIL, also say what must change to fix it (the item, the problem and the fix).")
    score: Literal["PASS", "FAIL", "N/A"] = Field(description="PASS, FAIL or N/A. For a numeric score map PASS=1, FAIL=0, N/A=null.")
    dimension_id: Literal["CR-M01", "CR-M02", "CR-M03", "CR-M04", "CR-M05", "CR-M06", "CR-M07", "CR-M08", "CR-M09", "CR-M10", "CR-M11", "CR-M12", "CR-M13", "CR-E01", "CR-E02", "CR-E03", "CR-E04", "CR-E05", "CR-E06", "CR-E07", "CR-E08", "CR-E09", "CR-E10", "CR-E11", "CR-E12", "CR-E13", "CR-S01", "CR-S02", "CR-S03", "CR-S04", "CR-S05", "CR-S06", "CR-S07", "CR-S08", "CR-S09", "CR-S10"] = Field(description="Stable machine key of the dimension. Never changes when the display name is edited.")


class ClassroomReadinessOutput(BaseModel):
    """Output of the Classroom Readiness Evaluator, per its output_schema.json."""

    model_config = ConfigDict(extra="forbid")

    dimension_ratings: list[DimensionRating] = Field(description="One rating per dimension of the matching subject section, in rubric order.")


__all__ = [
    "ClassroomReadinessInput",
    "ClassroomReadinessOutput",
]
