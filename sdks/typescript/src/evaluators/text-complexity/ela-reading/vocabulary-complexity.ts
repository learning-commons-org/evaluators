import { callWithRetry, type AttemptTracker } from '../../../providers/index.js';
import type { LLMProvider } from '../../../providers/index.js';
import {
  VocabularyComplexityOutputSchema,
  type VocabularyComplexityResult,
} from '../../../schemas/text-complexity/ela-reading/vocabulary-complexity.js';
import { calculateFleschKincaidGrade } from '../../../features/index.js';
import {
  getBackgroundKnowledgePrompt,
  getSystemPrompt,
  getUserPrompt,
} from '../../../prompts/vocabulary-complexity/index.js';
import type { EvaluationResult } from '../../../schemas/index.js';
import { BaseEvaluator, Provider, withMaxTokens, type BaseEvaluatorConfig } from '../../base.js';
import { validateInputs } from '../../inputs.js';
import { requireStep } from '../../single-step.js';
import { requireConditionValues, requirePreprocessing } from '../../multi-step.js';
import { declaredCredentials } from '../../credentials.js';
import INPUT_SCHEMA from '../../../../../../evals/text-complexity/ela-reading/vocabulary-complexity/input_schema.json';
import type { StageDetail } from '../../../telemetry/index.js';
import { EvaluatorError, wrapProviderError } from '../../../errors.js';
import CONFIG from '../../../../../../evals/text-complexity/ela-reading/vocabulary-complexity/config.json';

/** What this evaluator accepts, named by its `input_schema.json`. */
import type { VocabularyComplexityInput } from '../../../schemas/text-complexity/ela-reading/vocabulary-complexity.js';

export type { VocabularyComplexityInput };

/** The vocabulary evaluator's stage-1 output, fed to stage 2 as prompt input. */
export interface BackgroundKnowledge {
  assumption: string;
  gradeLevel: string;
}

/**
 * Vocabulary Complexity Evaluator
 *
 * Evaluates vocabulary complexity of educational texts relative to grade level.
 * Uses a 2-stage process:
 * 1. Generate background knowledge assumption for the student's grade level
 * 2. Evaluate vocabulary complexity using that background knowledge
 *
 * Based on the Qualitative Text Complexity rubric.
 *
 * The complexity levels are whatever `output_schema.json` declares — currently
 * `slightly_complex` through `exceedingly_complex` — and are returned verbatim.
 *
 * @example
 * ```typescript
 * const evaluator = new VocabularyComplexityEvaluator({
 *   googleApiKey: process.env.GOOGLE_API_KEY,
 *   openaiApiKey: process.env.OPENAI_API_KEY
 * });
 *
 * const result = await evaluator.evaluate({
 *   text: 'The mitochondria is the powerhouse of the cell.',
 *   grade_level: '3',
 * });
 * console.log(result.result.complexity_score); // "moderately_complex"
 * console.log(result.result.reasoning);
 * ```
 */
/**
 * The three declared steps. Read here rather than restated so a model or temperature
 * re-pin in `config.json` takes effect without a second edit — the hardcoded copies these
 * replace matched the contract, so nothing would have failed if it had drifted.
 */
const BACKGROUND_STEP = requireStep(CONFIG.steps, 'background_knowledge', CONFIG.evaluator.name);
const GRADES_34_STEP = requireStep(
  CONFIG.steps,
  'vocab_complexity_grades_3_4',
  CONFIG.evaluator.name,
);
const OTHER_GRADES_STEP = requireStep(
  CONFIG.steps,
  'vocab_complexity_other_grades',
  CONFIG.evaluator.name,
);

/**
 * A step's declared `generation.max_output_tokens`, or undefined when it declares none. Read
 * through a widened type because the JSON import's inferred type has the key only once
 * `config.json` sets one.
 */
function declaredMaxOutputTokens(step: { generation: object }): number | undefined {
  return (step.generation as { max_output_tokens?: number }).max_output_tokens;
}

/** The grades the grades-3-4 branch declares, so the routing follows the contract. */
const GRADES_34 = requireConditionValues(GRADES_34_STEP, CONFIG.evaluator.name);

/**
 * The grades whose prompt binds `{fk_score}`, from the preprocessing entry's own condition
 * rather than assumed to match the step's — the contract states them separately.
 */
const FK_APPLIES_TO = requireConditionValues(
  requirePreprocessing(CONFIG, 'fk_score'),
  CONFIG.evaluator.name,
);

export class VocabularyComplexityEvaluator extends BaseEvaluator {
  static readonly metadata = {
    id: CONFIG.evaluator.id,
    stableId: CONFIG.evaluator.stable_id,
    idHistory: CONFIG.evaluator.id_history,
    name: CONFIG.evaluator.name,
    description: CONFIG.evaluator.description,
    outcome: CONFIG.outcome,
    requiredCredentials: declaredCredentials(CONFIG),
    supportedGrades: CONFIG.evaluator.supported_grades as readonly string[],
    defaultProviders: [Provider.Google, Provider.OpenAI] as const,
  };

  private grades34ComplexityProvider: LLMProvider;
  private otherGradesComplexityProvider: LLMProvider;
  private backgroundKnowledgeProvider: LLMProvider;

  /**
   * The complexity model for a grade. Grades 3-4 and 5-12 use different models, so
   * every caller must agree on the choice — including the one that reports it.
   */
  private complexityProviderFor(gradeLevel: string): LLMProvider {
    return GRADES_34.includes(gradeLevel)
      ? this.grades34ComplexityProvider
      : this.otherGradesComplexityProvider;
  }

  constructor(config: BaseEvaluatorConfig) {
    super(config);
    this.refuseReasoningEffort(CONFIG.steps);

    this.grades34ComplexityProvider = this.createConfiguredProvider(
      Provider.Google, GRADES_34_STEP.model.name, config.googleApiKey
    );

    this.otherGradesComplexityProvider = this.createConfiguredProvider(
      Provider.OpenAI, OTHER_GRADES_STEP.model.name, config.openaiApiKey
    );

    this.backgroundKnowledgeProvider = this.createConfiguredProvider(
      Provider.OpenAI, BACKGROUND_STEP.model.name, config.openaiApiKey
    );
  }

  /**
   * Evaluate vocabulary complexity for a given text and grade level
   *
   * @param input - The inputs declared in this evaluator's `input_schema.json`
   * @returns Evaluation result with complexity score and detailed analysis
   * @throws {InputValidationError} If an input is missing, unknown, or outside the bounds its schema declares
   * @throws {ConfigurationError} If modelOverride specifies a model ID that the provider rejects
   * @throws {DependencyError} If the provider call fails (AuthenticationError, RateLimitError, NetworkError, RequestTimeoutError, LLMProviderError)
   * @throws {LLMOutputProcessingError} If the model's response fails its output schema
   */
  async evaluate(input: VocabularyComplexityInput): Promise<EvaluationResult<VocabularyComplexityResult>> {
    let text = '';
    let gradeLevel = '';
    const startTime = Date.now();
    const stageDetails: StageDetail[] = [];
    // Set while a stage is running, so a failure can name it (`failed_stage`), report
    // what its attempts did, and attribute the error to the vendor actually called.
    let runningStage:
      | { stage: string; provider: LLMProvider; startedAt: number; tracker: AttemptTracker }
      | undefined;
    const backgroundProviderLabel = this.backgroundKnowledgeProvider.label;
    const backgroundTelemetryLabel = this.telemetryLabel(this.backgroundKnowledgeProvider);
    // Only the background model is known before the grade is read; if validation fails
    // no complexity model runs, so the error event reports just this one. Named as
    // telemetry names providers (spec §3.4); the result's model is built below.
    let telemetryModelLabel = backgroundTelemetryLabel;

    try {
      // Inside the try so a validation failure is telemetered as an error event,
      // and before the inputs are read so a non-object is reported as one.
      validateInputs(input, INPUT_SCHEMA);
      ({ text, grade_level: gradeLevel } = input);

      // One model reports one label (SPEC §3.4): under an override, or when the grade's
      // complexity step runs the same model as background knowledge.
      const complexityProvider = this.complexityProviderFor(gradeLevel);
      const sameModel =
        Boolean(this.config.modelOverride) || complexityProvider.label === backgroundProviderLabel;
      const modelLabel = sameModel
        ? backgroundProviderLabel
        : `${backgroundProviderLabel}+${complexityProvider.label}`;
      telemetryModelLabel = sameModel
        ? backgroundTelemetryLabel
        : `${backgroundTelemetryLabel}+${this.telemetryLabel(complexityProvider)}`;

      this.logger.info('Starting Vocabulary Complexity evaluation', {
        evaluator: VocabularyComplexityEvaluator.metadata.id,
        operation: 'evaluate',
        gradeLevel,
        textLength: text.length,
      });
      this.logger.debug('Stage 1: Generating background knowledge', {
        evaluator: VocabularyComplexityEvaluator.metadata.id,
        operation: 'background_knowledge',
      });
      // Stage 1: Generate background knowledge assumption
      runningStage = {
        stage: 'background_knowledge',
        provider: this.backgroundKnowledgeProvider,
        startedAt: Date.now(),
        tracker: { attempts: 0 },
      };
      const bgResponse = await this.getBackgroundKnowledgeAssumption(
        text,
        gradeLevel,
        runningStage.tracker,
      );
      const bgTracker = runningStage.tracker;
      const bgStartedAt = runningStage.startedAt;
      runningStage = undefined;

      stageDetails.push({
        stage: 'background_knowledge',
        provider: backgroundTelemetryLabel,
        // Wall clock across the attempts — the schema's "including its retries" —
        // not `bgResponse.latencyMs`, which covers only the attempt that succeeded.
        latency_ms: Date.now() - bgStartedAt,
        token_usage: {
          input_tokens: bgResponse.usage.inputTokens,
          output_tokens: bgResponse.usage.outputTokens,
        },
        attempts: bgTracker.attempts,
        ...(bgTracker.outputFailureKind !== undefined
          ? { output_failure_kind: bgTracker.outputFailureKind }
          : {}),
      });

      // Declared conditional: only the grades-3-4 branch binds {fk_score}, so computing it
      // for grades 5-12 is work the contract says to skip.
      const fkLevel = FK_APPLIES_TO.includes(gradeLevel)
        ? calculateFleschKincaidGrade(text)
        : undefined;

      // Stage 2: Evaluate vocabulary complexity
      runningStage = {
        stage: 'complexity_evaluation',
        provider: this.complexityProviderFor(gradeLevel),
        startedAt: Date.now(),
        tracker: { attempts: 0 },
      };
      const complexityResponse = await this.evaluateComplexity(
        text,
        gradeLevel,
        bgResponse.knowledge.assumption,
        fkLevel,
        runningStage.tracker,
      );
      const complexityTracker = runningStage.tracker;
      const complexityStartedAt = runningStage.startedAt;
      runningStage = undefined;

      stageDetails.push({
        stage: 'complexity_evaluation',
        provider: this.telemetryLabel(this.complexityProviderFor(gradeLevel)),
        // Wall clock across the attempts — the schema's "including its retries" —
        // not `complexityResponse.latencyMs`, which covers only the attempt that
        // succeeded.
        latency_ms: Date.now() - complexityStartedAt,
        token_usage: {
          input_tokens: complexityResponse.usage.inputTokens,
          output_tokens: complexityResponse.usage.outputTokens,
        },
        attempts: complexityTracker.attempts,
        ...(complexityTracker.outputFailureKind !== undefined
          ? { output_failure_kind: complexityTracker.outputFailureKind }
          : {}),
      });

      const latencyMs = Date.now() - startTime;

      const totalTokenUsage = {
        input_tokens: stageDetails.reduce((sum, s) => sum + (s.token_usage?.input_tokens || 0), 0),
        output_tokens: stageDetails.reduce((sum, s) => sum + (s.token_usage?.output_tokens || 0), 0),
      };

      const result = {
        evaluator: VocabularyComplexityEvaluator.metadata.id,
        result: complexityResponse.data,
        metadata: {
          model: modelLabel,
          processingTimeMs: latencyMs,
          tokenUsage: {
            inputTokens: totalTokenUsage.input_tokens,
            outputTokens: totalTokenUsage.output_tokens,
          },
        },
      };

      this.sendTelemetry({
        status: 'success',
        latencyMs,
        textLength: text.length,
        gradeLevel,
        provider: telemetryModelLabel,
        totalAttempts: stageDetails.reduce((sum, s) => sum + (s.attempts ?? 0), 0),
        tokenUsage: totalTokenUsage,
        metadata: {
          stage_details: stageDetails,
        },
      }).catch(() => {
      });

      this.logger.info('Vocabulary Complexity evaluation completed successfully', {
        evaluator: VocabularyComplexityEvaluator.metadata.id,
        operation: 'evaluate',
        gradeLevel,
        score: complexityResponse.data.complexity_score,
        processingTimeMs: latencyMs,
      });

      return result;
    } catch (error) {
      const latencyMs = Date.now() - startTime;

      this.logger.error('Vocabulary Complexity evaluation failed', {
        evaluator: VocabularyComplexityEvaluator.metadata.id,
        operation: 'evaluate',
        gradeLevel,
        error: error instanceof Error ? error : undefined,
        processingTimeMs: latencyMs,
        completedStages: stageDetails.length,
      });

      // The failed stage still reports what its attempts did, when it made any; its
      // latency is wall clock across the attempts, there being no completed response to
      // read one from.
      if (runningStage !== undefined && runningStage.tracker.attempts > 0) {
        stageDetails.push({
          stage: runningStage.stage,
          provider: this.telemetryLabel(runningStage.provider),
          latency_ms: Date.now() - runningStage.startedAt,
          attempts: runningStage.tracker.attempts,
          ...(runningStage.tracker.outputFailureKind !== undefined
            ? { output_failure_kind: runningStage.tracker.outputFailureKind }
            : {}),
        });
      }
      const totalAttempts = stageDetails.reduce((sum, s) => sum + (s.attempts ?? 0), 0);

      // Aggregated over completed stages only: the failed stage's entry carries no
      // usage, and its presence must not turn "no stage completed" into a zero.
      const totalTokenUsage = stageDetails.some((s) => s.token_usage !== undefined) ? {
        input_tokens: stageDetails.reduce((sum, s) => sum + (s.token_usage?.input_tokens || 0), 0),
        output_tokens: stageDetails.reduce((sum, s) => sum + (s.token_usage?.output_tokens || 0), 0),
      } : undefined;

      this.sendTelemetry({
        status: 'error',
        latencyMs,
        textLength: text.length,
        gradeLevel,
        provider: telemetryModelLabel,
        tokenUsage: totalTokenUsage,
        errorCode: error instanceof Error ? error.name : 'UnknownError',
        failedStage: runningStage?.stage,
        totalAttempts: totalAttempts > 0 ? totalAttempts : undefined,
        metadata: stageDetails.length > 0 ? { stage_details: stageDetails } : undefined,
      }).catch(() => {
      });

      if (error instanceof EvaluatorError) {
        throw error;
      }

      // Attribute to the provider that was actually being called rather than a combined
      // label; a failure before any stage started — invalid input — reports stage 1's,
      // the first that would have run.
      const failed = runningStage?.provider ?? this.backgroundKnowledgeProvider;
      throw wrapProviderError(error, this.providerContext(failed));
    }
  }

  /**
   * Stage 1: Generate background knowledge assumption
   *
   * Estimates what topics the student at the given grade level would be familiar with
   * based on Common Core curriculum progression.
   */
  private async getBackgroundKnowledgeAssumption(
    text: string,
    gradeLevel: string,
    tracker: AttemptTracker,
  ): Promise<{ knowledge: BackgroundKnowledge; usage: { inputTokens: number; outputTokens: number }; latencyMs: number }> {
    const prompt = getBackgroundKnowledgePrompt(text, gradeLevel);

    // The options argument is passed only when there is a cap, so a provider that takes
    // two arguments is called as before.
    const cap = this.effectiveMaxOutputTokens(declaredMaxOutputTokens(BACKGROUND_STEP));
    const response = await callWithRetry(
      () =>
        this.backgroundKnowledgeProvider.generateText(
          [{ role: 'user', content: prompt }],
          BACKGROUND_STEP.generation.temperature,
          ...(cap === undefined ? [] : [{ maxTokens: cap }]),
        ),
      {
        maxRetries: this.config.maxRetries,
        ...this.providerContext(this.backgroundKnowledgeProvider),
        logger: this.logger,
        tracker,
        // An injected provider owns its own dependency retries; see retry.ts.
        backoff: this.config.llmProvider === undefined,
      },
    );

    return {
      knowledge: {
        assumption: response.text.trim(),
        gradeLevel,
      },
      usage: response.usage,
      latencyMs: response.latencyMs,
    };
  }

  /**
   * Stage 2: Evaluate vocabulary complexity
   *
   * Uses the Qual Text Complexity rubric (SAP) and background knowledge to evaluate vocabulary complexity.
   * Grades 3-4 use Gemini 3.8 Flash; grade levels 5-12 use gpt-6-luna.
   */
  private async evaluateComplexity(
    text: string,
    gradeLevel: string,
    backgroundKnowledge: string,
    fkLevel: number | undefined,
    tracker: AttemptTracker,
  ): Promise<{ data: VocabularyComplexityResult; usage: { inputTokens: number; outputTokens: number }; latencyMs: number }> {
    const systemPrompt = getSystemPrompt(gradeLevel);
    const userPrompt = getUserPrompt(text, gradeLevel, backgroundKnowledge, fkLevel);

    const provider = this.complexityProviderFor(gradeLevel);
    const step = GRADES_34.includes(gradeLevel) ? GRADES_34_STEP : OTHER_GRADES_STEP;

    const response = await callWithRetry(
      () =>
        provider.generateStructured({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          schema: VocabularyComplexityOutputSchema,
          temperature: step.generation.temperature,
          ...withMaxTokens(this.effectiveMaxOutputTokens(declaredMaxOutputTokens(step))),
        }),
      {
        maxRetries: this.config.maxRetries,
        ...this.providerContext(provider),
        logger: this.logger,
        tracker,
        // An injected provider owns its own dependency retries; see retry.ts.
        backoff: this.config.llmProvider === undefined,
      },
    );

    return {
      data: response.data,
      usage: response.usage,
      latencyMs: response.latencyMs,
    };
  }

}

/**
 * Functional API for vocabulary evaluation
 *
 * @example
 * ```typescript
 * const result = await evaluateVocabularyComplexity(
 *   { text: 'The mitochondria is the powerhouse of the cell.', grade_level: '3' },
 *   { googleApiKey: process.env.GOOGLE_API_KEY,
 *     openaiApiKey: process.env.OPENAI_API_KEY },
 * );
 * ```
 */
export async function evaluateVocabularyComplexity(
  input: VocabularyComplexityInput,
  config: BaseEvaluatorConfig
): Promise<EvaluationResult<VocabularyComplexityResult>> {
  const evaluator = new VocabularyComplexityEvaluator(config);
  return evaluator.evaluate(input);
}
