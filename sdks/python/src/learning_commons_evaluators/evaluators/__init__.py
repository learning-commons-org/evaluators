"""Evaluator classes and the registry.

Concrete evaluators live in the nested ``<family>/<subject>/`` packages mirroring
``evals/``; the public barrel re-exports every class flat.
"""

from learning_commons_evaluators.evaluators.academic_standards_alignment.mathematics.math_standards_alignment import (
    LearningComponentResult,
    MathStandardsAlignmentEvaluator,
    MathStandardsAlignmentResult,
)
from learning_commons_evaluators.evaluators.base import BaseEvaluator
from learning_commons_evaluators.evaluators.durable_skills.ela_writing.critical_thinking import (
    CriticalThinkingEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.revision_accuracy import (
    RevisionAccuracyEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.revision_actionability import (
    RevisionActionabilityEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.revision_manageability import (
    RevisionManageabilityEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.strength_acknowledgment import (
    StrengthAcknowledgmentEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.student_response_specificity import (
    StudentResponseSpecificityEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.tone_appropriateness import (
    ToneAppropriatenessEvaluator,
)
from learning_commons_evaluators.evaluators.feedback.ela_writing.withholding_answers import (
    WithholdingAnswersEvaluator,
)
from learning_commons_evaluators.evaluators.graphics.ela.graphics_complexity import (
    GraphicsComplexityEvaluator,
)
from learning_commons_evaluators.evaluators.graphics.math.graphics_accuracy import (
    GraphicsAccuracyEvaluator,
    compose_graphics_accuracy_claim,
)
from learning_commons_evaluators.evaluators.instructional_materials.multisubject.classroom_readiness import (
    ClassroomReadinessEvaluator,
)
from learning_commons_evaluators.evaluators.instructional_materials.multisubject.subject_matter_accuracy import (
    SubjectMatterAccuracyEvaluator,
)
from learning_commons_evaluators.evaluators.multi_step import MultiStepEvaluator
from learning_commons_evaluators.evaluators.registry import (
    EVALUATORS,
    get_evaluator,
    get_evaluator_class,
    get_evaluators,
)
from learning_commons_evaluators.evaluators.single_step import SingleStepEvaluator
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.background_knowledge_demands import (
    BackgroundKnowledgeDemandsEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.grade_level_appropriateness import (
    GradeLevelAppropriatenessEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.meaning_complexity import (
    MeaningComplexityEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.meaning_directness import (
    MeaningDirectnessEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.organizational_structure import (
    OrganizationalStructureEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.purpose_clarity import (
    PurposeClarityEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.reference_knowledge_demands import (
    ReferenceKnowledgeDemandsEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.sentence_structure import (
    SentenceStructureEvaluator,
)
from learning_commons_evaluators.evaluators.text_complexity.ela_reading.vocabulary_complexity import (
    VocabularyComplexityEvaluator,
)

__all__ = [
    "EVALUATORS",
    "BackgroundKnowledgeDemandsEvaluator",
    "BaseEvaluator",
    "ClassroomReadinessEvaluator",
    "CriticalThinkingEvaluator",
    "GradeLevelAppropriatenessEvaluator",
    "GraphicsAccuracyEvaluator",
    "GraphicsComplexityEvaluator",
    "LearningComponentResult",
    "MathStandardsAlignmentEvaluator",
    "MathStandardsAlignmentResult",
    "MeaningComplexityEvaluator",
    "MeaningDirectnessEvaluator",
    "MultiStepEvaluator",
    "OrganizationalStructureEvaluator",
    "PurposeClarityEvaluator",
    "ReferenceKnowledgeDemandsEvaluator",
    "RevisionAccuracyEvaluator",
    "RevisionActionabilityEvaluator",
    "RevisionManageabilityEvaluator",
    "SentenceStructureEvaluator",
    "SingleStepEvaluator",
    "StrengthAcknowledgmentEvaluator",
    "StudentResponseSpecificityEvaluator",
    "SubjectMatterAccuracyEvaluator",
    "ToneAppropriatenessEvaluator",
    "VocabularyComplexityEvaluator",
    "WithholdingAnswersEvaluator",
    "compose_graphics_accuracy_claim",
    "get_evaluator",
    "get_evaluator_class",
    "get_evaluators",
]
