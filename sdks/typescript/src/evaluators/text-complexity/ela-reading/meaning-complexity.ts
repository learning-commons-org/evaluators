import { MeaningComplexityOutputSchema, type MeaningComplexityResult } from '../../../schemas/text-complexity/ela-reading/meaning-complexity.js';
import type { EvaluationResult } from '../../../schemas/index.js';
import type { BaseEvaluatorConfig } from '../../base.js';
import { defineSingleStepEvaluator } from '../../single-step.js';
import SYSTEM_PROMPT from '../../../../../../evals/text-complexity/ela-reading/meaning-complexity/system.txt';
import USER_PROMPT_TEMPLATE from '../../../../../../evals/text-complexity/ela-reading/meaning-complexity/user.txt';
import CONFIG from '../../../../../../evals/text-complexity/ela-reading/meaning-complexity/config.json';
import INPUT_SCHEMA from '../../../../../../evals/text-complexity/ela-reading/meaning-complexity/input_schema.json';

/** What this evaluator accepts, taken from its `input_schema.json`. */
import type { MeaningComplexityInput } from '../../../schemas/text-complexity/ela-reading/meaning-complexity.js';

export type { MeaningComplexityInput };

/**
 * Evaluates the Meaning dimension of qualitative text complexity for literary texts at
 * grades 4 and 5: how many layers of meaning a passage carries and how much
 * interpretive work it asks of a proficient reader at the target grade.
 *
 * One model call, so the flow comes from {@link defineSingleStepEvaluator} and
 * model, temperature, preprocessing and prompt inputs come from `config.json`; the
 * accepted inputs and grades come from `input_schema.json`. The complexity levels are
 * whatever `output_schema.json` declares, returned verbatim, including
 * `more_context_needed` when the passage is too short to judge.
 *
 * @example
 * ```typescript
 * const evaluator = new MeaningComplexityEvaluator({
 *   googleApiKey: process.env.GOOGLE_API_KEY,
 * });
 *
 * const result = await evaluator.evaluate({
 *   text: 'The fox waited by the river until the moon rose, and then it crossed alone.',
 *   grade_level: '4',
 * });
 * ```
 *
 * @throws {InputValidationError} If an input is missing, unknown, or outside the bounds its schema declares
 * @throws {ConfigurationError} If modelOverride specifies a model ID that the provider rejects
 * @throws {DependencyError} If the provider call fails (AuthenticationError, RateLimitError, NetworkError, RequestTimeoutError, LLMProviderError)
 * @throws {LLMOutputProcessingError} If the model's response fails its output schema
 */
export class MeaningComplexityEvaluator extends defineSingleStepEvaluator<MeaningComplexityInput, MeaningComplexityResult>({
  contract: CONFIG,
  inputSchema: INPUT_SCHEMA,
  outputSchema: MeaningComplexityOutputSchema,
  systemPrompt: SYSTEM_PROMPT,
  userPrompt: USER_PROMPT_TEMPLATE,
}) {}

/**
 * Functional API for meaning complexity.
 *
 * @example
 * ```typescript
 * const result = await evaluateMeaningComplexity(
 *   { text: 'The fox waited by the river until the moon rose, and then it crossed alone.', grade_level: '4' },
 *   { googleApiKey: process.env.GOOGLE_API_KEY },
 * );
 * ```
 */
export async function evaluateMeaningComplexity(
  input: MeaningComplexityInput,
  config: BaseEvaluatorConfig,
): Promise<EvaluationResult<MeaningComplexityResult>> {
  return new MeaningComplexityEvaluator(config).evaluate(input);
}
