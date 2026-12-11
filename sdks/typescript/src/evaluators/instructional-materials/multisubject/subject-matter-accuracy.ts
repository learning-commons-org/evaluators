import {
  SubjectMatterAccuracyOutputSchema,
  type SubjectMatterAccuracyResult,
} from '../../../schemas/instructional-materials/multisubject/subject-matter-accuracy.js';
import type { EvaluationResult } from '../../../schemas/index.js';
import type { BaseEvaluatorConfig } from '../../base.js';
import { defineSingleStepEvaluator } from '../../single-step.js';
import SYSTEM_PROMPT_MATH from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/system_math.txt';
import SYSTEM_PROMPT_ELA from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/system_ela.txt';
import SYSTEM_PROMPT_SCIENCE from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/prompts/system_science.txt';
import USER_PROMPT_TEMPLATE from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/user.txt';
import CONFIG from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/config.json';
import INPUT_SCHEMA from '../../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/input_schema.json';

/** What this evaluator accepts, taken from its `input_schema.json`. */
import type { SubjectMatterAccuracyInput } from '../../../schemas/instructional-materials/multisubject/subject-matter-accuracy.js';

export type { SubjectMatterAccuracyInput };

/**
 * Rates whether a classroom resource's content is correct for its subject.
 *
 * `resource_pdf_paths` is a one-item array holding the local path of the resource as a PDF,
 * answer key and teacher notes included; its bytes are read in the caller's environment,
 * checked against the contract's `x-pdf` bounds, and attached to the model request ahead of
 * the text. `subject` (`math`, `ela` or `science`) selects the system prompt, and with it the
 * rubric dimensions rated; `grade_level` is optional.
 *
 * One model call, so the flow comes from {@link defineSingleStepEvaluator}; the model,
 * temperature, prompt per subject and attachment are read from `config.json`. The result rates
 * every dimension of the subject's rubric, in rubric order, with `PASS`, `FAIL` or `N/A` and
 * the reasoning behind it. There is no single verdict, so the contract declares no `outcome`.
 *
 * @throws {InputValidationError} If an input is missing, unknown, or outside the bounds its schema declares; or if the PDF cannot be read, is not a readable PDF by its bytes, is encrypted, or falls outside the declared size or page bounds
 * @throws {ConfigurationError} If modelOverride specifies a model ID that the provider rejects
 * @throws {DependencyError} If the provider call fails (AuthenticationError, RateLimitError, NetworkError, RequestTimeoutError, LLMProviderError)
 * @throws {LLMOutputProcessingError} If the model's response fails its output schema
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
}) {}

export async function evaluateSubjectMatterAccuracy(
  input: SubjectMatterAccuracyInput,
  config: BaseEvaluatorConfig,
): Promise<EvaluationResult<SubjectMatterAccuracyResult>> {
  return new SubjectMatterAccuracyEvaluator(config).evaluate(input);
}
