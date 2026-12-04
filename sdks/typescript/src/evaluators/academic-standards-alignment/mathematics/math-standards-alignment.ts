import pLimit from 'p-limit';
import { BaseEvaluator, Provider, type BaseEvaluatorConfig } from '../../base.js';
import { callWithRetry, type AttemptTracker } from '../../../providers/index.js';
import type { LLMProvider } from '../../../providers/index.js';
import {
  BatchedLCEvaluationSchema,
  CoarseFilterSchema,
} from '../../../schemas/academic-standards-alignment/mathematics/math-standards-alignment.js';
import {
  COARSE_STEP,
  getSystemPrompt,
  getUserPrompt,
  getCoarseFilterPrompt,
  STEP,
  SUPPORTED_GRADES,
} from '../../../prompts/math/standards-alignment/index.js';
import { KnowledgeGraphClient, Jurisdiction, normalizeStatementCode, type LearningComponent } from '../../../knowledge-graph/index.js';
import { EvaluatorError, DependencyError, InputValidationError, LLMOutputProcessingError, wrapProviderError } from '../../../errors.js';
import type { StageDetail } from '../../../telemetry/index.js';
import CONFIG from '../../../../../../evals/academic-standards-alignment/mathematics/math-standards-alignment/config.json';
import INPUT_SCHEMA from '../../../../../../evals/academic-standards-alignment/mathematics/math-standards-alignment/input_schema.json';
import { validateInputs, type InputsOf } from '../../inputs.js';
import type { EvaluationResult } from '../../../schemas/outputs.js';
import { declaredCredentials } from '../../credentials.js';

const EVALUATOR_ID = CONFIG.evaluator.id;

/**
 * What this evaluator accepts, taken from its `input_schema.json`.
 *
 * `jurisdiction` keeps the narrow union: the schema supplies the key set, and the
 * SDK has a stronger type for that field than an imported JSON can carry.
 */
/**
 * One item of a bulk request: its question and one of its statement codes.
 *
 * The bulk paths call `_evaluateCore` directly rather than through `evaluate()`, so
 * without this an empty code would reach the Knowledge Graph and be reported as a
 * dependency failure rather than as the caller's invalid input.
 */
const QUESTION_SCHEMA = {
  properties: { question: INPUT_SCHEMA.properties.question },
  required: ['question'],
};

const CODE_SCHEMA = {
  properties: { statement_code: INPUT_SCHEMA.properties.statement_code },
  required: ['statement_code'],
};

const UUID_SCHEMA = {
  properties: {
    question: INPUT_SCHEMA.properties.question,
    case_identifier_uuid: {
      type: 'string',
      minLength: 1,
      description: "CASE Network UUID of the math standard to evaluate against -- the Knowledge Graph's caseIdentifierUUID.",
    },
  },
  required: ['question', 'case_identifier_uuid'],
};

// Written out: the contract declares no UUID input to derive it from.
export type MathStandardsAlignmentUuidInput = {
  question: string;
  case_identifier_uuid: string;
};

interface StandardRead {
  uuid: string;
  statementCode: string | null;
  components: LearningComponent[];
  undescribedCount: number;
}

export type MathStandardsAlignmentInput = InputsOf<{ properties: Record<'question' | 'statement_code' | 'jurisdiction', unknown> }> & {
  jurisdiction: Jurisdiction;
};

export { Jurisdiction } from '../../../knowledge-graph/index.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface LearningComponentResult {
  identifier: string;
  description: string;
  reasoning: string;
  aligned: boolean;
  feedback: string | null;
}

/**
 * What `evaluate()` resolves its `result` to, and what the bulk methods return arrays of.
 *
 * One name rather than two. This was also exported as `StandardAlignmentResult`, which every
 * signature actually used while the `<Evaluator>Result` name went unused, so the convention
 * the second name existed to satisfy never reached anyone reading autocomplete.
 *
 * The keys are snake_case throughout, including the fields the SDK adds rather than the
 * contract: `coarse_filtered` and the bulk counts have no contract counterpart, but a Python
 * equivalent would name them that way, and one convention per payload beats two.
 * `error.statusCode` / `error.retryable` are the exception: they mirror
 * `DependencyError.statusCode` and `EvaluatorError.retryable`, and callers copy between the
 * live error and this reported copy of it.
 */
export interface MathStandardsAlignmentResult {
  statement_code: string;
  /**
   * CASE Network UUID of the copy judged. Null when no copy was resolved: a bulk pair that failed,
   * or one skipped by the coarse filter before its copy was known.
   */
  case_identifier_uuid: string | null;
  learning_components: LearningComponentResult[];
  aligned_count: number;
  total_count: number;
  coarse_filtered?: boolean;
  /**
   * Set when this pair could not be evaluated. Produced only by evaluateItems and
   * evaluateByGradeLevel; evaluate() throws instead.
   *
   * Not evidence of non-alignment: aligned_count is 0 because nothing was
   * measured, not because nothing aligned.
   *
   * `name` is the error class, which is what a report groups failures on.
   */
  error?: {
    message: string;
    name?: string;
    statusCode?: number;
    retryable?: boolean;
  };
}

export interface QuestionItem {
  question: string;
  statement_codes: string[];
}

/** One question's results. `error` is set when the question itself could not be used. */
export interface QuestionResult {
  question: string;
  standards: MathStandardsAlignmentResult[];
  error?: MathStandardsAlignmentResult['error'];
}

export interface QuestionBankResult {
  by_question: QuestionResult[];
  by_standard: Array<{
    statement_code: string;
    covered_by: Array<{
      question: string;
      aligned_count: number;
      total_count: number;
    }>;
    coverage_count: number;
    /**
     * Denominators for coverage_count. The four sum to the number of questions, so a
     * zero coverage_count can be attributed: measured and unaligned (evaluated_count),
     * never measured (error_count, filtered_count, no_components_count).
     */
    evaluated_count: number;
    error_count: number;
    filtered_count: number;
    /** Standard exists but nothing is authored against it, so nothing was measurable. */
    no_components_count: number;
  }>;
}

export interface QuestionBankOptions {
  /**
   * Max concurrent LLM calls for this call only. Omit to share the evaluator-wide
   * limit (config.concurrency); supplying it lets N concurrent calls each run this
   * many in flight.
   */
  concurrency?: number;
  useCoarseFilter?: boolean;
  onProgress?: (completed: number, total: number) => void;
}

export interface MathStandardsAlignmentEvaluatorConfig extends BaseEvaluatorConfig {
  /** Learning Commons API key — required by this evaluator, for Knowledge Graph access */
  learningCommonsApiKey?: string;
  /** Max concurrent LLM calls (default: 10) */
  concurrency?: number;
  /** Max concurrent KG HTTP calls (default: 20) */
  kgConcurrency?: number;
  /**
   * Model for the coarse pre-filter only. Defaults to the model its own step declares in
   * `config.json`; `modelOverride` replaces both.
   */
  coarseFilterModel?: string;
  /** @internal Test seam — inject a pre-built client without a real API key */
  _kgClient?: KnowledgeGraphClient;
}

// ---------------------------------------------------------------------------
// Constants read from config.json (single source of truth)
// ---------------------------------------------------------------------------

const DETAIL_MODEL: string = STEP.model.name;
const TEMPERATURE: number | null = STEP.generation.temperature;
const COARSE_MODEL: string = COARSE_STEP.model.name;
const COARSE_TEMPERATURE: number | null = COARSE_STEP.generation.temperature;
const KG_SUBJECT = 'Mathematics';
/**
 * Above this many question/standard pairs, evaluateByGradeLevel warns. A grade level can carry
 * over a thousand standards in some jurisdictions, so a handful of questions is
 * enough to run into five figures of LLM calls.
 */
const BY_GRADE_WARN_PAIRS = 500;

/** Flattens a thrown value into the reportable shape, keeping what a report can group on. */
function describeFailure(err: unknown): NonNullable<MathStandardsAlignmentResult['error']> {
  if (!(err instanceof Error)) return { message: String(err) };
  // `name` is the canonical error code, so there is no separate code field.
  return {
    message: err.message,
    name: err.name,
    ...(err instanceof DependencyError && err.statusCode !== null
      ? { statusCode: err.statusCode }
      : {}),
    ...(err instanceof EvaluatorError ? { retryable: err.retryable } : {}),
  };
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

export class MathStandardsAlignmentEvaluator extends BaseEvaluator {
  static readonly metadata = {
    id: CONFIG.evaluator.id,
    stableId: CONFIG.evaluator.stable_id,
    idHistory: CONFIG.evaluator.id_history,
    name: CONFIG.evaluator.name,
    description: CONFIG.evaluator.description,
    supportedGrades: SUPPORTED_GRADES as string[],
    defaultProviders: [Provider.Anthropic] as const,
    outcome: undefined,
    requiredCredentials: declaredCredentials(CONFIG),
  };

  /** An injected client carries its own auth, so the key it would have used is not required. */
  protected override credentialsSatisfiedByInjection(
    config: MathStandardsAlignmentEvaluatorConfig,
  ): readonly string[] {
    return config._kgClient ? ['learning_commons_api_key'] : [];
  }

  private readonly kgClient: KnowledgeGraphClient;
  private readonly detailProvider: LLMProvider;
  private readonly coarseProvider: LLMProvider;
  // Instance-wide so concurrent evaluateItems calls share one budget.
  private readonly llmLimit: ReturnType<typeof pLimit>;

  constructor(config: MathStandardsAlignmentEvaluatorConfig) {
    super(config);
    this.refuseReasoningEffort(CONFIG.steps);

    this.kgClient =
      config._kgClient ??
      new KnowledgeGraphClient(config.learningCommonsApiKey!, config.kgConcurrency ?? 20);
    this.llmLimit = pLimit(config.concurrency ?? 10);

    this.detailProvider = this.createConfiguredProvider(
      Provider.Anthropic,
      DETAIL_MODEL,
      config.anthropicApiKey,
    );

    this.coarseProvider = this.createConfiguredProvider(
      Provider.Anthropic,
      config.coarseFilterModel ?? COARSE_MODEL,
      config.anthropicApiKey,
    );
  }

  // -------------------------------------------------------------------------
  // evaluate — single question × the standard a code names (resolved to one copy)
  // -------------------------------------------------------------------------

  async evaluate(
    input: MathStandardsAlignmentInput,
  ): Promise<EvaluationResult<MathStandardsAlignmentResult>> {
    validateInputs(input, INPUT_SCHEMA);
    return this._evaluateCore(input.question, () => this.readStandardByCode(input.statement_code, input.jurisdiction));
  }

  /** The same evaluation as {@link evaluate}, under the name the Python SDK uses for it. */
  evaluateByCode(
    input: MathStandardsAlignmentInput,
  ): Promise<EvaluationResult<MathStandardsAlignmentResult>> {
    return this.evaluate(input);
  }

  // evaluateByUuid — single question × the standard a CASE Network UUID names (no resolution)

  async evaluateByUuid(
    input: MathStandardsAlignmentUuidInput,
  ): Promise<EvaluationResult<MathStandardsAlignmentResult>> {
    validateInputs(input, UUID_SCHEMA);
    return this._evaluateCore(input.question, () => this.readStandardByUuid(input.case_identifier_uuid));
  }

  // -------------------------------------------------------------------------
  // evaluateItems — M questions × per-question standards
  //
  // Each item specifies its own statement_codes list. Use this for:
  //   - Tagging validation: verify a question covers its pre-mapped standards
  //   - Grade-level coverage: pass the same codes to all items (evaluateByGradeLevel does this)
  //
  // Set options.useCoarseFilter to true to run a fast pre-filter before the
  // full per-LC evaluation — reduces LLM calls at scale, slight recall trade-off.
  // -------------------------------------------------------------------------

  async evaluateItems(
    items: QuestionItem[],
    jurisdiction: Jurisdiction,
    options?: QuestionBankOptions,
  ): Promise<QuestionResult[]> {
    if (items.length === 0) return [];

    // Per item, not a precondition for the whole call — an invalid item's
    // standards come back carrying the error.
    const dedupedItems = items.map((item) => {
      let validationError: EvaluatorError | undefined;
      try {
        // The question is checked whether or not the item carries codes: an item with
        // an empty list still has a question the caller may have got wrong.
        validateInputs({ question: item.question }, QUESTION_SCHEMA);
        // Checked before iterating, so a missing or misspelled list is reported as the
        // caller's bad input rather than escaping as a raw TypeError. `statementCodes`
        // is called out by name because it is what this field was before 1.0.
        if (!Array.isArray(item.statement_codes)) {
          const legacy = (item as unknown as { statementCodes?: unknown }).statementCodes;
          throw new InputValidationError(
            legacy !== undefined
              ? 'statement_codes is required. This item carries `statementCodes`, which was ' +
                  'its name before 1.0; rename it to `statement_codes`.'
              : 'statement_codes is required and must be an array of standard codes.',
          );
        }
        for (const code of item.statement_codes) {
          validateInputs({ statement_code: code }, CODE_SCHEMA);
        }
      } catch (err) {
        // Only a domain error is a per-item validation failure. Anything else is a
        // bug here, and turning it into a InputValidationError would report it as bad
        // user input.
        if (!(err instanceof EvaluatorError)) throw err;
        validationError = err;
      }
      return {
        question: item.question,
        // Guarded rather than assumed: an item that failed the check above still reaches
        // here, and it carries its failure at item level with no codes to report against.
        //
        // Non-strings are dropped rather than echoed back. The item already carries the
        // InputValidationError that names them, and reporting one would put a non-string in
        // a field this evaluator's own types declare as `string`.
        statement_codes: Array.isArray(item.statement_codes)
          ? [...new Set(item.statement_codes.filter((c): c is string => typeof c === 'string'))]
          : [],
        validationError,
      };
    });

    const useCoarseFilter = options?.useCoarseFilter ?? false;
    const bankLimit = options?.concurrency != null ? pLimit(options.concurrency) : this.llmLimit;

    // Pre-fetch LC data for all unique codes — needed to report total_count on coarse-filtered results.
    const allCodes = [...new Set(dedupedItems.flatMap((i) => i.statement_codes))];
    type LcCacheEntry = Awaited<ReturnType<KnowledgeGraphClient['getLearningComponentsByCode']>>;
    const lcCache = new Map<string, LcCacheEntry>();

    // A failed prefetch is recorded, not discarded: `total_count` below falls back to 0,
    // which is indistinguishable from a standard that genuinely has no learning
    // components. The failure travels on the result's `error` instead, which already means
    // "0 because nothing was measured".
    const lcFailures = new Map<string, unknown>();

    if (useCoarseFilter) {
      await Promise.all(
        allCodes.map((code) =>
          this.kgClient.getLearningComponentsByCode(code, { jurisdiction, academicSubject: KG_SUBJECT })
            .then((result) => lcCache.set(code, result))
            .catch((err) => {
              lcFailures.set(code, err);
              this.logger.warn('Learning component prefetch failed; total_count is unknown', {
                evaluator: EVALUATOR_ID,
                operation: 'prefetch_learning_components',
                statementCode: code,
                error: err instanceof Error ? err : undefined,
              });
            }),
        ),
      );
    }

    // Coarse filter: per-item, against that item's own statement_codes. Invalid
    // items get an empty set so they stay out of the progress denominator.
    let relevanceMaps: Map<number, Set<string>>;
    if (!useCoarseFilter) {
      relevanceMaps = new Map(
        dedupedItems.map((item, i) => [i, item.validationError ? new Set<string>() : new Set(item.statement_codes)]),
      );
    } else {
      const filterResults = await Promise.all(
        dedupedItems.map((item) =>
          item.validationError
            ? Promise.resolve(new Set<string>())
            : bankLimit(() => this.runCoarseFilter(item.question, item.statement_codes, jurisdiction)),
        ),
      );
      relevanceMaps = new Map(dedupedItems.map((_, i) => [i, filterResults[i]]));
    }

    const total = dedupedItems.reduce((sum, _, i) => sum + (relevanceMaps.get(i)?.size ?? 0), 0);
    let completed = 0;

    // Failures are isolated to the pair that caused them.
    return Promise.all(
      dedupedItems.map(async (item, i) => {
        if (item.validationError) {
          const failure = describeFailure(item.validationError);
          return {
            question: item.question,
            // Also at item level: an item with no statement codes has nowhere else to
            // carry the failure, and the question itself is what failed.
            error: failure,
            standards: item.statement_codes.map((code) => ({
              statement_code: code,
              case_identifier_uuid: null,
              learning_components: [],
              aligned_count: 0,
              total_count: 0,
              error: failure,
            })),
          };
        }

        const relevant = relevanceMaps.get(i) ?? new Set(item.statement_codes);

        const standards = await Promise.all(
          item.statement_codes.map(async (code): Promise<MathStandardsAlignmentResult> => {
            if (!relevant.has(code)) {
              const cached = lcCache.get(code);
              const failure = lcFailures.get(code);
              return {
                statement_code: cached?.statementCode ?? code,
                // The prefetch chose this copy, so its total_count comes from it.
                case_identifier_uuid: cached?.uuid ?? null,
                learning_components: [],
                aligned_count: 0,
                total_count: cached?.components.length ?? 0,
                coarse_filtered: true,
                ...(failure ? { error: describeFailure(failure) } : {}),
              };
            }
            let result: MathStandardsAlignmentResult;
            try {
              result = (await bankLimit(() =>
                this._evaluateCore(item.question, () => this.readStandardByCode(code, jurisdiction)),
              )).result;
            } catch (err) {
              result = {
                statement_code: code,
                case_identifier_uuid: null,
                learning_components: [],
                aligned_count: 0,
                // Report the real component count when the pre-fetch knows it, so an
                // errored pair is not mistaken for a standard with no components.
                total_count: lcCache.get(code)?.components.length ?? 0,
                error: describeFailure(err),
              };
            }

            // Outside the try: counting inside it let a throwing callback discard a
            // finished result, count the pair twice, and reject the whole call.
            completed++;
            this.notifyProgress(options?.onProgress, completed, total);
            return result;
          }),
        );

        return { question: item.question, standards };
      }),
    );
  }

  // -------------------------------------------------------------------------
  // evaluateByGradeLevel — fetches all math standards for a grade level, then evaluates
  //
  // Use when you don't have a predetermined standards list. Jurisdiction
  // determines which state's adopted standards are fetched from the KG.
  // Returns both a by-question and by-standard view of coverage.
  // -------------------------------------------------------------------------

  async evaluateByGradeLevel(
    questions: string[],
    gradeLevel: string,
    jurisdiction: Jurisdiction,
    options?: QuestionBankOptions,
  ): Promise<QuestionBankResult> {
    if (questions.length === 0) throw new InputValidationError('questions array must not be empty');
    this.validateGradeLevel(gradeLevel, new Set(SUPPORTED_GRADES));

    const academicStandards = await this.kgClient.getStandardsByGradeLevel(gradeLevel, {
      jurisdiction,
      academicSubject: KG_SUBJECT,
    });
    // statementCode is nullable in the KG API, so skip standards without one. Deduped
    // because a jurisdiction reusing a code across courses returns one item per
    // course, which would otherwise repeat that code in by_standard.
    const codes = [...new Set(
      academicStandards
        .map((s) => s.statementCode)
        .filter((c): c is string => c != null),
    )];

    const pairs = questions.length * codes.length;
    if (pairs > BY_GRADE_WARN_PAIRS) {
      this.logger.warn('Large grade-wide evaluation; each pair costs an LLM call', {
        evaluator: EVALUATOR_ID,
        gradeLevel,
        jurisdiction,
        questions: questions.length,
        standards: codes.length,
        pairs,
      });
    }

    if (codes.length === 0) {
      return {
        by_question: questions.map((q) => ({ question: q, standards: [] })),
        by_standard: [],
      };
    }

    const items = questions.map((q) => ({ question: q, statement_codes: codes }));
    const by_question = await this.evaluateItems(items, jurisdiction, options);

    const by_standard = codes.map((code) => {
      const results = by_question.map(({ question, standards }) => ({
        question,
        // Matched on the normalized code: a result carries the Knowledge Graph's spelling, which may
        // differ from the grade listing's in case.
        result: standards.find((s) => normalizeStatementCode(s.statement_code) === normalizeStatementCode(code)),
      }));

      const covered_by = results.flatMap(({ question, result }) => {
        // An errored pair measured nothing, so it is neither coverage nor
        // evidence against it.
        if (!result || result.error || result.aligned_count === 0) return [];
        return [{ question, aligned_count: result.aligned_count, total_count: result.total_count }];
      });

      return {
        statement_code: code,
        covered_by,
        coverage_count: covered_by.length,
        // total_count > 0 required: a standard with no learning components measured
        // nothing, so counting it as evaluated would make "0 aligned of 1 evaluated"
        // read as a judgement rather than an absence of data.
        evaluated_count: results.filter(
          ({ result }) => result && !result.error && !result.coarse_filtered && result.total_count > 0,
        ).length,
        error_count: results.filter(({ result }) => result?.error).length,
        filtered_count: results.filter(({ result }) => result?.coarse_filtered).length,
        no_components_count: results.filter(
          ({ result }) => result && !result.error && !result.coarse_filtered && result.total_count === 0,
        ).length,
      };
    });

    return { by_question, by_standard };
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * Wrap a payload in the shared envelope.
   *
   * `model` is the configured detail model even when no call was made — a standard with no
   * learning components resolves without one — and `tokenUsage` of zero is what says so.
   */
  private envelope(
    result: MathStandardsAlignmentResult,
    startTime: number,
    usage?: { inputTokens: number; outputTokens: number },
  ): EvaluationResult<MathStandardsAlignmentResult> {
    return {
      evaluator: EVALUATOR_ID,
      result,
      metadata: {
        model: this.detailProvider.label,
        processingTimeMs: Date.now() - startTime,
        tokenUsage: usage ?? { inputTokens: 0, outputTokens: 0 },
      },
    };
  }

  private async _evaluateCore(
    question: string,
    lookup: () => Promise<StandardRead>,
  ): Promise<EvaluationResult<MathStandardsAlignmentResult>> {

    const startTime = Date.now();
    const stageDetails: StageDetail[] = [];
    // Set while the detail step is running, so a failure can name it (`failed_stage`)
    // and report what its attempts did. The Knowledge Graph lookup is not a stage yet;
    // a failure there reports none.
    let runningStage: { startedAt: number; tracker: AttemptTracker } | undefined;

    try {
      const standard = await lookup();
      const { components } = standard;
      const statementCode = standard.statementCode ?? '';
      if (standard.undescribedCount > 0) {
        this.logger.warn(
          'Standard has learning components with no description; they cannot be judged and are not counted',
          { evaluator: EVALUATOR_ID, statementCode, undescribedCount: standard.undescribedCount },
        );
      }

      if (components.length === 0) {
        return this.envelope(
          { statement_code: statementCode, case_identifier_uuid: standard.uuid, learning_components: [], aligned_count: 0, total_count: 0 },
          startTime,
        );
      }

      // Include the KG identifier in brackets so the model can echo it back,
      // allowing us to verify each evaluation maps to the correct LC.
      const lcList = components
        .map((lc, i) => `${i + 1}. [${lc.identifier}] ${lc.description}`)
        .join('\n');

      const inputs: Record<string, string> = {
        question,
        learning_components: lcList,
        n: String(components.length),
      };

      // Index by the KG identifier the model echoes back; only identifiers that were
      // actually sent count as verified.
      const sentIds = new Set(components.map((lc) => lc.identifier));

      runningStage = { startedAt: Date.now(), tracker: { attempts: 0 } };
      const tracker = runningStage.tracker;
      // One attempt: ask, then check the answer covers what was asked. Verification
      // runs inside the attempt, not after it: a model that skips a component has
      // produced the same kind of failure as one that breaks the schema — sampling
      // variance — so leaving it outside would spend one attempt and ignore
      // `maxRetries` (SPEC §6.3; the Python SDK resamples this the same way).
      const { response, evalById } = await callWithRetry(
        async () => {
          const response = await this.detailProvider.generateStructured({
            messages: [
              { role: 'system', content: getSystemPrompt(inputs) },
              { role: 'user', content: getUserPrompt(inputs) },
            ],
            schema: BatchedLCEvaluationSchema,
            temperature: TEMPERATURE,
          });
          const evalById = new Map(
            response.data.evaluations
              .filter((e: { lc_id: string }) => sentIds.has(e.lc_id))
              .map((e: { lc_id: string; reasoning: string; answer: 'Yes' | 'No'; feedback: string | null }) =>
                [e.lc_id, e]
              )
          );
          const missingIds = components
            .map((lc) => lc.identifier)
            .filter((id) => !evalById.has(id));
          if (missingIds.length > 0) {
            throw new LLMOutputProcessingError(
              `LLM response missing verified evaluations for LC identifiers: ${missingIds.join(', ')}. ` +
              `Standard: ${statementCode}`,
              missingIds.map((identifier) => ({ path: 'evaluations', identifier })),
              undefined,
              // Raised after schema validation, but it is still the output failing the
              // step's contract: the response dropped components it was sent.
              { outputFailureKind: 'schema_mismatch' },
            );
          }
          return { response, evalById };
        },
        {
          maxRetries: this.config.maxRetries,
          ...this.providerContext(this.detailProvider),
          logger: this.logger,
          tracker,
          // An injected provider owns its own dependency retries; see retry.ts.
          backoff: this.config.llmProvider === undefined,
        },
      );

      const latencyMs = Date.now() - startTime;
      const tokenUsage = {
        input_tokens: response.usage.inputTokens,
        output_tokens: response.usage.outputTokens,
      };

      stageDetails.push({
        stage: STEP.id,
        provider: this.telemetryLabel(this.detailProvider),
        // Wall clock across the attempts — the schema's "including its retries" —
        // not `response.latencyMs`, which covers only the attempt that succeeded.
        latency_ms: Date.now() - runningStage.startedAt,
        token_usage: tokenUsage,
        attempts: tracker.attempts,
        ...(tracker.outputFailureKind !== undefined
          ? { output_failure_kind: tracker.outputFailureKind }
          : {}),
      });
      runningStage = undefined;

      const learningComponents: LearningComponentResult[] = components.map((lc) => {
        const ev = evalById.get(lc.identifier)!;
        return {
          identifier: lc.identifier,
          description: lc.description,
          reasoning: ev.reasoning,
          aligned: ev.answer === 'Yes',
          feedback: ev.feedback,
        };
      });

      const alignedCount = learningComponents.filter((lc) => lc.aligned).length;

      this.sendTelemetry({
        status: 'success',
        latencyMs,
        textLength: question.length,
        provider: this.telemetryLabel(this.detailProvider),
        totalAttempts: tracker.attempts,
        tokenUsage,
        metadata: { stage_details: stageDetails },
      }).catch(() => undefined);

      return this.envelope(
        { statement_code: statementCode, case_identifier_uuid: standard.uuid, learning_components: learningComponents, aligned_count: alignedCount, total_count: components.length },
        startTime,
        { inputTokens: tokenUsage.input_tokens, outputTokens: tokenUsage.output_tokens },
      );
    } catch (error) {
      const latencyMs = Date.now() - startTime;

      // The failed step still reports what its attempts did, when it made any; its
      // latency is wall clock across the attempts, there being no completed response to
      // read one from.
      if (runningStage !== undefined && runningStage.tracker.attempts > 0) {
        const kind = runningStage.tracker.outputFailureKind;
        stageDetails.push({
          stage: STEP.id,
          provider: this.telemetryLabel(this.detailProvider),
          latency_ms: Date.now() - runningStage.startedAt,
          attempts: runningStage.tracker.attempts,
          ...(kind !== undefined ? { output_failure_kind: kind } : {}),
        });
      }
      const totalAttempts = stageDetails.reduce((s, d) => s + (d.attempts ?? 0), 0);

      // Summed over completed steps only: the failed step's entry carries no usage, and
      // its presence must not turn "no step completed" into a zero.
      const tokenUsage = stageDetails.some((d) => d.token_usage !== undefined)
        ? {
            input_tokens: stageDetails.reduce((s, d) => s + (d.token_usage?.input_tokens ?? 0), 0),
            output_tokens: stageDetails.reduce((s, d) => s + (d.token_usage?.output_tokens ?? 0), 0),
          }
        : undefined;

      this.sendTelemetry({
        status: 'error',
        latencyMs,
        textLength: question.length,
        provider: this.telemetryLabel(this.detailProvider),
        tokenUsage,
        errorCode: error instanceof Error ? error.name : 'UnknownError',
        failedStage: runningStage !== undefined ? STEP.id : undefined,
        totalAttempts: totalAttempts > 0 ? totalAttempts : undefined,
        metadata: stageDetails.length > 0 ? { stage_details: stageDetails } : undefined,
      }).catch(() => undefined);

      if (error instanceof EvaluatorError) throw error;
      throw wrapProviderError(error, this.providerContext(this.detailProvider));
    }
  }

  private async readStandardByCode(statementCode: string, jurisdiction: Jurisdiction): Promise<StandardRead> {
    const standard = await this.kgClient.getLearningComponentsByCode(statementCode, {
      jurisdiction,
      academicSubject: KG_SUBJECT,
    });
    // A code can name several standards. Warn so the choice, not the model, is the suspect
    // when a result looks wrong.
    if (standard.ambiguous) {
      this.logger.warn('Statement code matched multiple standards; evaluating the chosen one', {
        evaluator: EVALUATOR_ID,
        statementCode,
        jurisdiction,
        chosenUuid: standard.uuid,
        chosenDescription: standard.description,
        chosenComponentCount: standard.components.length,
      });
    }
    return {
      uuid: standard.uuid,
      statementCode: standard.statementCode,
      components: standard.components,
      undescribedCount: standard.undescribedCount,
    };
  }

  private async readStandardByUuid(caseIdentifierUUID: string): Promise<StandardRead> {
    const standard = await this.kgClient.getAcademicStandard(caseIdentifierUUID);
    // A UUID can name a standard from any subject, so refuse one before a math rubric judges it.
    if (standard.academicSubject != null && standard.academicSubject !== KG_SUBJECT) {
      throw new InputValidationError(
        `Standard ${caseIdentifierUUID} is a ${standard.academicSubject} standard; ` +
        `${EVALUATOR_ID} judges ${KG_SUBJECT} standards. Pass the UUID of a mathematics standard.`,
      );
    }
    if (standard.statementCode == null) {
      this.logger.warn('Standard carries no statement code; the result reports an empty one', {
        evaluator: EVALUATOR_ID,
        standard: caseIdentifierUUID,
      });
    }
    const { components, undescribedCount } = await this.kgClient.getLearningComponentSet(standard.uuid);
    return { uuid: standard.uuid, statementCode: standard.statementCode, components, undescribedCount };
  }

  private async runCoarseFilter(
    question: string,
    statementCodes: string[],
    jurisdiction: Jurisdiction,
  ): Promise<Set<string>> {
    try {
      // Fetch standard descriptions concurrently so the model has real content to
      // reason about rather than opaque codes like "3.MD.C.7.d".
      const infos = await Promise.all(
        statementCodes.map((code) =>
          this.kgClient.getStandardInfo(code, { jurisdiction, academicSubject: KG_SUBJECT })
            .catch(() => null)
        ),
      );
      const standardList = statementCodes
        .map((code, i) => {
          const desc = infos[i]?.description;
          return desc ? `${code}: ${desc}` : code;
        })
        .join('\n');

      // Retried like any other model call — the providers no longer retry internally —
      // but with no tracker: the filter is not a telemetered stage, and it fails open.
      const response = await callWithRetry(
        () =>
          this.coarseProvider.generateStructured({
            messages: [
              { role: 'user', content: getCoarseFilterPrompt({ question, standards: standardList }) },
            ],
            schema: CoarseFilterSchema,
            temperature: COARSE_TEMPERATURE,
          }),
        {
          maxRetries: this.config.maxRetries,
          ...this.providerContext(this.coarseProvider),
          logger: this.logger,
          backoff: this.config.llmProvider === undefined,
        },
      );

      const relevant = new Set<string>();
      for (const entry of response.data.standards) {
        if (entry.relevant) relevant.add(entry.standard);
      }
      // Any code the model omitted is treated as relevant to avoid silent false negatives.
      const returnedCodes = new Set(response.data.standards.map((e) => e.standard));
      for (const code of statementCodes) {
        if (!returnedCodes.has(code)) relevant.add(code);
      }
      // An ambiguous code was described by one arbitrary candidate, so filtering on
      // that description could drop a code a sibling candidate makes relevant. Fail
      // open and let detail evaluation decide, which also surfaces the warning.
      statementCodes.forEach((code, i) => {
        if (infos[i]?.ambiguous) relevant.add(code);
      });
      return relevant;
    } catch (err) {
      this.logger.warn('Coarse filter failed, passing all standards to detail eval', {
        evaluator: MathStandardsAlignmentEvaluator.metadata.id,
        operation: 'runCoarseFilter',
        error: err instanceof Error ? err : new Error(String(err)),
      });
      return new Set(statementCodes);
    }
  }

  /** A caller's progress callback must not be able to fail an evaluation. */
  private notifyProgress(
    onProgress: ((completed: number, total: number) => void) | undefined,
    completed: number,
    total: number,
  ): void {
    if (!onProgress) return;
    try {
      onProgress(completed, total);
    } catch (err) {
      this.logger.warn('onProgress callback threw; continuing', {
        evaluator: EVALUATOR_ID,
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }

}

export async function evaluateMathStandardsAlignment(
  input: MathStandardsAlignmentInput,
  config: MathStandardsAlignmentEvaluatorConfig,
): Promise<EvaluationResult<MathStandardsAlignmentResult>> {
  return new MathStandardsAlignmentEvaluator(config).evaluate(input);
}
