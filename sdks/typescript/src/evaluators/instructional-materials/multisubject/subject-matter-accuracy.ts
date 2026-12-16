import {
  SubjectMatterAccuracyOutputSchema,
  type SubjectMatterAccuracyResult,
} from '../../../schemas/instructional-materials/multisubject/subject-matter-accuracy.js';
import type { EvaluationResult } from '../../../schemas/index.js';
import type { BaseEvaluatorConfig } from '../../base.js';
import { defineSingleStepEvaluator } from '../../single-step.js';
import { applyRubric, SUBJECT_MATTER_ACCURACY_RUBRIC } from './rubric.js';
import SYSTEM_PROMPT_MATH from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/system_math.txt';
import SYSTEM_PROMPT_ELA from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/system_ela.txt';
import SYSTEM_PROMPT_SCIENCE from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/system_science.txt';
import USER_PROMPT_TEMPLATE from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/user.txt';
import CONFIG from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/config.json';
import INPUT_SCHEMA from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/input_schema.json';

/** What this evaluator accepts, taken from its `input_schema.json`. */
import type { SubjectMatterAccuracyInput } from '../../../schemas/instructional-materials/multisubject/subject-matter-accuracy.js';

export type { SubjectMatterAccuracyInput };

/**
 * Rates whether a classroom resource's content is correct for its subject.
 *
 * The resource comes as exactly one of two inputs, both arrays of local paths read in the
 * caller's environment and checked against the contract's bounds before any model call:
 * `resource_pdf_paths`, one PDF with any answer key and teacher notes (`x-pdf`), or
 * `resource_image_paths`, one image per page in page order (`x-image`: PNG, JPEG or WebP). The files are
 * attached to the model request ahead of the text. `subject` (`math`, `ela` or `science`)
 * selects the system prompt, and with it the rubric dimensions rated; `grade_level` (6 to 12) is required.
 *
 * One model call, so the flow comes from {@link defineSingleStepEvaluator}; the model,
 * temperature, prompt per subject and attachments are read from `config.json`. The result rates
 * every dimension of the subject's rubric with `PASS`, `FAIL` or `N/A` and an
 * explanation. Each response is checked against the rubric ({@link applyRubric}): it must hold
 * exactly the subject's dimensions, each once; `dimension` and `essential` are then set from the
 * rubric, and the ratings are put in rubric order. There is no single verdict, so the contract
 * declares no `outcome`.
 *
 * @throws {InputValidationError} If an input is missing, unknown, or outside the bounds its schema declares; if not exactly one of `resource_pdf_paths` and `resource_image_paths` is given; or if a file cannot be read, is not a readable PDF or accepted image by its bytes, is encrypted, or falls outside the declared bounds
 * @throws {ConfigurationError} If modelOverride specifies a model ID that the provider rejects
 * @throws {DependencyError} If the provider call fails (AuthenticationError, RateLimitError, NetworkError, RequestTimeoutError, LLMProviderError)
 * @throws {LLMOutputProcessingError} If the model's response fails its output schema, or does not rate exactly the subject's rubric dimensions
 */
export class SubjectMatterAccuracyEvaluator extends defineSingleStepEvaluator<
  SubjectMatterAccuracyInput,
  SubjectMatterAccuracyResult
>({
  contract: CONFIG,
  inputSchema: INPUT_SCHEMA,
  outputSchema: SubjectMatterAccuracyOutputSchema,
  systemPrompts: { math: SYSTEM_PROMPT_MATH, ela: SYSTEM_PROMPT_ELA, science: SYSTEM_PROMPT_SCIENCE },
  userPrompt: USER_PROMPT_TEMPLATE,
  checkOutput: (data, input) => applyRubric(data, SUBJECT_MATTER_ACCURACY_RUBRIC, input.subject),
}) {}

export async function evaluateSubjectMatterAccuracy(
  input: SubjectMatterAccuracyInput,
  config: BaseEvaluatorConfig,
): Promise<EvaluationResult<SubjectMatterAccuracyResult>> {
  return new SubjectMatterAccuracyEvaluator(config).evaluate(input);
}
