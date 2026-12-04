import { ZodObject, type ZodType } from 'zod';
import { callWithRetry, type AttemptTracker } from '../providers/index.js';
import type { AttachmentPosition, ImageAttachment, ImageMediaType, LLMProvider } from '../providers/index.js';
import { loadImage, type ImageBounds } from '../features/image-source.js';
import type { EvaluationResult } from '../schemas/index.js';
import type { StageDetail } from '../telemetry/index.js';
import { ConfigurationError, EvaluatorError, wrapProviderError } from '../errors.js';
import { runPreprocessingStep } from '../features/preprocessing.js';
import {
  BaseEvaluator,
  Provider,
  withMaxTokens,
  withReasoningEffort,
  type BaseEvaluatorConfig,
  type EvaluatorMetadata,
} from './base.js';
import { declaredCredentials, type CredentialDeclaringConfig } from './credentials.js';
import { validateInputs, primaryTextField, type DeclaredInputSchema } from './inputs.js';
import { isSourcePassageField, renderSourcePassages, type SourcePassageInput } from './source-passages.js';
import { createPromptRenderers } from '../prompts/create-prompts.js';

/**
 * The parts of a contract a single-step evaluator runs on. Everything the flow needs is
 * declared, so the only per-evaluator code left is naming the four artefacts below.
 */
export interface SingleStepContract extends CredentialDeclaringConfig {
  evaluator: {
    id: string;
    stable_id: string;
    /** Omitted when the evaluator has never been renamed. Python defaults this to []. */
    id_history?: string[];
    name: string;
    description: string;
    /** Required of every contract, so a config.json omitting it fails to compile here. */
    supported_grades: string[];
  };
  steps: Array<{
    id: string;
    model: { provider: string; name: string };
    generation?: { temperature?: number | null; reasoning_effort?: string; max_output_tokens?: number };
    prompt: { placeholders: Record<string, { source?: string } | undefined> };
    required_credentials?: string[];
    optional?: boolean;
    /** Inputs whose files are attached to the user turn as content parts; see `config.schema.json`. */
    attachments?: ReadonlyArray<{ input: string; kind: string; position: string }>;
  }>;
  preprocessing?: Array<{
    id: string;
    input?: string;
    output?: string;
    implementation: { typescript: { library: string; function: string; post_transform?: { type: string; precision?: number } } };
    required_credentials?: string[];
  }>;
  outcome?: { score: string; reasoning: string };
}

export interface SingleStepDefinition<TInput, TResult> {
  contract: SingleStepContract;
  inputSchema: DeclaredInputSchema;
  /** What the caller receives. */
  outputSchema: ZodType<TResult>;
  /**
   * What the model is asked for, when the contract marks output properties `x-model-only`:
   * `outputSchema`'s fields plus those, which are stripped before the result is returned.
   */
  responseSchema?: ZodObject;
  /**
   * Fills in what the contract says an omitted optional input means. Runs after validation
   * and before preprocessing, so it sees well-formed inputs and anything it throws is
   * telemetered like any other failure.
   */
  prepareInputs?: (input: TInput) => TInput;
  /** The contract's `system.txt`, verbatim. Placeholders are substituted per call. */
  systemPrompt: string;
  /** The contract's `user.txt`, verbatim. */
  userPrompt: string;
}

/** Keyed by the union, so a new `ImageMediaType` fails to compile until it is listed here. */
const SUPPORTED_FORMATS: Record<ImageMediaType, true> = { 'image/png': true, 'image/jpeg': true, 'image/webp': true };

/** Keyed by the union for the same reason. */
const SUPPORTED_POSITIONS: Record<AttachmentPosition, true> = { before_text: true, after_text: true };

/**
 * The step's attached inputs, each paired with the `x-image` bounds on its items.
 *
 * Read from the contract, and refused at module load if a declaration cannot be honoured:
 * an attached input without complete bounds, or of a kind this SDK cannot send, would
 * otherwise reach the model unchecked or not at all. A missing or misspelled bound would
 * compare against `undefined` and silently pass, so every field is checked here.
 */
export function attachmentsOf(
  step: SingleStepContract['steps'][number],
  inputSchema: DeclaredInputSchema,
  evaluatorName: string,
): Array<{ input: string; position: AttachmentPosition; bounds: ImageBounds }> {
  return (step.attachments ?? []).map(({ input, kind, position }) => {
    // Annotated on the binding, not the arrow, so a call narrows like a `throw`.
    const refuse: (why: string) => never = (why) => {
      throw new Error(`${evaluatorName} config.json attaches "${input}": ${why}`);
    };
    if (kind !== 'image') refuse(`kind "${kind}" is not supported; this SDK sends only images.`);
    if (!Object.hasOwn(SUPPORTED_POSITIONS, position)) {
      refuse(`position "${position}" is not supported; expected ${Object.keys(SUPPORTED_POSITIONS).join(' or ')}.`);
    }
    const spec = inputSchema.properties[input];
    // Optional or non-array, a request could omit the images and be sent without them.
    if (spec?.type !== 'array') refuse('it must be an array input.');
    if (!(inputSchema.required ?? []).includes(input)) refuse('it must be listed in `required`.');
    if (typeof spec.minItems !== 'number' || spec.minItems < 1) refuse('it must declare `minItems` of at least 1.');
    if (typeof spec.maxItems !== 'number' || spec.maxItems < spec.minItems) {
      refuse('it must declare `maxItems` of at least `minItems`.');
    }
    if (spec.items?.type !== 'string') refuse('its items must be strings (file paths).');
    const declared = spec.items['x-image'] as Partial<ImageBounds> | undefined;
    if (!declared) refuse('its items need an `x-image` block.');
    const { formats, detect } = declared;
    if (!Array.isArray(formats) || formats.length === 0 || !formats.every((f) => Object.hasOwn(SUPPORTED_FORMATS, f))) {
      refuse(`\`x-image.formats\` must be a non-empty list drawn from ${Object.keys(SUPPORTED_FORMATS).join(', ')}.`);
    }
    if (detect !== 'signature') refuse('`x-image.detect` must be "signature".');
    for (const key of ['min_bytes', 'max_bytes', 'min_edge', 'max_edge'] as const) {
      if (typeof declared[key] !== 'number') refuse(`\`x-image.${key}\` must be a number.`);
    }
    // The loop above checked every bound; TypeScript cannot narrow through it.
    const bounds = declared as ImageBounds;
    if (bounds.min_bytes > bounds.max_bytes) refuse('`x-image.min_bytes` exceeds `max_bytes`.');
    if (bounds.min_edge > bounds.max_edge) refuse('`x-image.min_edge` exceeds `max_edge`.');
    return { input, position: position as AttachmentPosition, bounds };
  });
}

/**
 * The class `defineSingleStepEvaluator` returns.
 *
 * Spelled out rather than inferred because an anonymous class cannot carry the base's
 * protected members into the emitted declarations (TS4094).
 */
export interface SingleStepEvaluatorClass<TInput, TResult> {
  new (config: BaseEvaluatorConfig): BaseEvaluator & {
    evaluate(input: TInput): Promise<EvaluationResult<TResult>>;
  };
  readonly metadata: EvaluatorMetadata;
}

/**
 * The step a contract declares under `id`, or a failure naming the one that was expected.
 *
 * Shared because a multi-step evaluator needs the same lookup for each of its steps, and a
 * second copy is a second thing that can disagree about what a missing step means.
 */
export function requireStep<T extends { id: string }>(
  steps: readonly T[],
  id: string,
  evaluatorName: string,
): T {
  const step = steps.find((s) => s.id === id);
  if (!step) {
    throw new Error(`Step "${id}" not found in ${evaluatorName} config.json`);
  }
  return step;
}

/** Step id convention: `evaluate_{slug}`, where slug is the last segment of the id. */
function stepFor(contract: SingleStepContract) {
  const id = `evaluate_${contract.evaluator.id.split('.').pop()}`;
  return requireStep(contract.steps, id, contract.evaluator.name);
}

function vendorOf(step: { model: { provider: string } }, name: string): Provider {
  const vendor = Object.values(Provider).find((p) => p === step.model.provider);
  if (!vendor) {
    throw new Error(
      `Unsupported provider "${step.model.provider}" declared by ${name}. ` +
        `Supported: ${Object.values(Provider).join(', ')}.`,
    );
  }
  return vendor;
}

/**
 * Builds the evaluator class for a contract with one model call.
 *
 * The flow: validate, preprocess, render, call, envelope, telemetry, error wrap. Anything
 * that varies is read from the contract rather than passed in, so an evaluator cannot
 * drift from what its contract declares.
 *
 * @example
 * ```typescript
 * export class PurposeClarityEvaluator extends defineSingleStepEvaluator<
 *   PurposeClarityInput,
 *   PurposeClarityResult
 * >({
 *   contract: CONFIG,
 *   inputSchema: INPUT_SCHEMA,
 *   outputSchema: PurposeClarityOutputSchema,
 *   systemPrompt: SYSTEM_PROMPT,
 *   userPrompt: USER_PROMPT_TEMPLATE,
 * }) {}
 * ```
 */
/** One item of an array input: a string, such as an attached file's path, or an object. */
export type EvaluatorInputItem = string | object;

/**
 * A caller-supplied value. Arrays stay structured until the prompt binder serializes them.
 * `null` is an absent optional, the same as leaving the key out. `undefined` is the same
 * absence on an optional generated property.
 */
export type EvaluatorInputValue = string | number | null | readonly EvaluatorInputItem[];

/** The caller field a placeholder reads. Anything other than an input source is filled later. */
function inputField(name: string, source: string | undefined): string | undefined {
  if (source === undefined || source === 'input') return name;
  if (source.startsWith('input.')) return source.slice('input.'.length);
  return undefined;
}

/**
 * Prompt text for one value. Objects and arrays are JSON so the prompt never sees a language
 * repr. A `null` key is dropped, as an absent optional is, so the text matches Python's.
 */
function promptText(value: Exclude<EvaluatorInputValue, null>): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).filter(([, field]) => field !== null));
  });
}

/** Prompt text for one caller field. A `SourcePassage` list becomes the heading markdown. */
function promptValue(
  field: string,
  value: Exclude<EvaluatorInputValue, null>,
  schema: DeclaredInputSchema,
): string {
  if (isSourcePassageField(schema, field) && Array.isArray(value)) {
    return renderSourcePassages(value as readonly SourcePassageInput[]);
  }
  return promptText(value);
}

function listLength(value: EvaluatorInputValue | undefined): string {
  if (!Array.isArray(value)) {
    throw new Error('A length computation requires an array.');
  }
  return String(value.length);
}

export function defineSingleStepEvaluator<
  TInput extends Record<string, EvaluatorInputValue | undefined>,
  TResult,
>(
  definition: SingleStepDefinition<TInput, TResult>,
): SingleStepEvaluatorClass<TInput, TResult> {
  const { contract, inputSchema, outputSchema, responseSchema, prepareInputs, systemPrompt, userPrompt } = definition;

  const STEP = stepFor(contract);
  const VENDOR = vendorOf(STEP, contract.evaluator.name);
  const ATTACHMENTS = attachmentsOf(STEP, inputSchema, contract.evaluator.name);
  const REASONING_EFFORT = STEP.generation?.reasoning_effort;
  const MAX_OUTPUT_TOKENS = STEP.generation?.max_output_tokens;
  const PREPROCESSING = contract.preprocessing ?? [];
  // With model-only fields, the model fills in `responseSchema` and the caller receives
  // only the fields `outputSchema` names.
  if (responseSchema && !(outputSchema instanceof ZodObject)) {
    throw new Error(`${contract.evaluator.name}: a responseSchema needs an object outputSchema to strip it to.`);
  }
  const RETURNED_FIELDS = responseSchema ? Object.keys((outputSchema as ZodObject).shape) : undefined;
  const SENT_SCHEMA: ZodType = responseSchema ?? outputSchema;
  // An attached input holds file paths, not prose; the primary text is the first field that
  // is neither attached nor an enum.
  const ATTACHED_FIELDS = new Set(ATTACHMENTS.map((a) => a.input));
  const TEXT_FIELD = primaryTextField({
    ...inputSchema,
    properties: Object.fromEntries(
      Object.entries(inputSchema.properties).filter(([name]) => !ATTACHED_FIELDS.has(name)),
    ),
  });
  const PROMPTS = createPromptRenderers(
    systemPrompt,
    userPrompt,
    Object.keys(STEP.prompt.placeholders),
  );

  // The contract names every evaluator "<Thing> Evaluator"; logs read as "<Thing>".
  const LABEL = contract.evaluator.name.replace(/ Evaluator$/, '');

  const METADATA = {
    id: contract.evaluator.id,
    stableId: contract.evaluator.stable_id,
    idHistory: contract.evaluator.id_history ?? [],
    name: contract.evaluator.name,
    description: contract.evaluator.description,
    outcome: contract.outcome,
    requiredCredentials: declaredCredentials(contract),
    // What the evaluator targets, which its contract states outright. Deriving it from the
    // grade input instead published `[]` for every evaluator that takes no grade — the
    // feedback family and Grade Level Appropriateness — asserting they target no grades.
    // The accepted set is still the input enum, and `validateInputs` is what enforces it.
    supportedGrades: contract.evaluator.supported_grades as readonly string[],
    defaultProviders: [VENDOR] as const,
  };

  return class SingleStepEvaluator extends BaseEvaluator {
    static readonly metadata = METADATA;

    protected provider: LLMProvider;

    constructor(config: BaseEvaluatorConfig) {
      super(config);
      this.provider = this.createConfiguredProvider(VENDOR, STEP.model.name, this.keyFor(VENDOR, config));
      // Refused here, not at call time: a provider that ignores attachments would otherwise
      // judge the claim with no image and return a confident verdict about nothing.
      if (ATTACHMENTS.length > 0 && !this.provider.supportsAttachments) {
        throw new ConfigurationError(
          `${LABEL} attaches images to each request, and the configured provider ` +
            `"${this.provider.label}" does not declare support for attachments.`,
        );
      }
    }

    private keyFor(vendor: Provider, config: BaseEvaluatorConfig): string | undefined {
      const keys: Record<Provider, string | undefined> = {
        [Provider.OpenAI]: config.openaiApiKey,
        [Provider.Google]: config.googleApiKey,
        [Provider.Anthropic]: config.anthropicApiKey,
      };
      return keys[vendor];
    }

    async evaluate(input: TInput): Promise<EvaluationResult<TResult>> {
      let text = '';
      let gradeLevel = '';
      const startTime = Date.now();
      const stageDetails: StageDetail[] = [];
      // Set while the model step is running, so a failure can name it (`failed_stage`)
      // and report what its attempts did; cleared once the step's calls are over.
      let runningStage: { startedAt: number; tracker: AttemptTracker } | undefined;

      try {
        // Inside the try so a validation failure is telemetered as an error event,
        // and before the inputs are read so a non-object is reported as one.
        validateInputs(input, inputSchema);
        const all = (prepareInputs ? prepareInputs(input) : input) as Record<string, EvaluatorInputValue>;
        // Attached inputs are files, never prompt text. A null optional is absent, so it
        // is not bound as the word "null".
        const fields = Object.fromEntries(
          Object.entries(all).filter(([name, value]) => !ATTACHED_FIELDS.has(name) && value != null),
        );
        const rawText = TEXT_FIELD ? fields[TEXT_FIELD] : '';
        text = typeof rawText === 'string' ? rawText : '';
        gradeLevel = typeof fields.grade_level === 'string' ? fields.grade_level : '';

        this.logger.info(`Starting ${LABEL} evaluation`, {
          evaluator: METADATA.id,
          operation: 'evaluate',
          gradeLevel,
          textLength: text.length,
        });

        // Count a list before rendering it. The length of the markdown would be a
        // character count, and `{source_count}` is the number of passages.
        const computed: Record<string, string> = {};
        for (const step of PREPROCESSING) {
          const impl = step.implementation.typescript;
          const value =
            impl.library === 'builtins' && impl.function === 'length'
              ? listLength(fields[step.input ?? ''])
              : String(runPreprocessingStep(text, impl));
          computed[step.output ?? step.id] = value;
        }

        // Placeholders are filled from the source the contract names. `input` reads the
        // field of the same name; `input.<field>` reads a caller field under a different
        // name. Integers bind as decimal text. A `SourcePassage` list is rendered as the
        // markdown the prompt already uses. Other arrays bind as JSON, never as
        // `String(object)`.
        const promptInputs: Record<string, string> = {};
        for (const [name, placeholder] of Object.entries(STEP.prompt.placeholders)) {
          if (!placeholder) continue;
          const source = placeholder.source;
          if (source?.startsWith('preprocessing.')) {
            const value = computed[source.slice('preprocessing.'.length)];
            if (value !== undefined) promptInputs[name] = value;
            continue;
          }
          const field = inputField(name, source);
          if (field === undefined) continue;
          const value = fields[field];
          // A missing key and an explicit null are both absent. Binding null would put the
          // letters "null" in the prompt; Python omits the field instead.
          if (value !== undefined && value !== null) {
            promptInputs[name] = promptValue(field, value, inputSchema);
          }
        }
        for (const step of PREPROCESSING) {
          promptInputs[step.id] = computed[step.output ?? step.id];
        }

        // Attached files are read here, in array order, after validation and before any
        // paid call; the provider places each before or after the text as declared.
        const attachments: ImageAttachment[] = [];
        for (const { input: name, position, bounds } of ATTACHMENTS) {
          const paths = all[name] as string[];
          for (const [i, path] of paths.entries()) {
            attachments.push({ ...(await loadImage(`${name}[${i}]`, path, bounds)), position });
          }
        }

        const tracker: AttemptTracker = { attempts: 0 };
        runningStage = { startedAt: Date.now(), tracker };
        const response = await callWithRetry(
          () =>
            this.provider.generateStructured({
              messages: [
                { role: 'system', content: PROMPTS.getSystemPrompt(promptInputs) },
                { role: 'user', content: PROMPTS.getUserPrompt(promptInputs) },
              ],
              ...(attachments.length ? { attachments } : {}),
              schema: SENT_SCHEMA,
              temperature: STEP.generation?.temperature,
              ...withReasoningEffort(this.effectiveReasoningEffort(REASONING_EFFORT)),
              ...withMaxTokens(this.effectiveMaxOutputTokens(MAX_OUTPUT_TOKENS)),
            }),
          {
            maxRetries: this.config.maxRetries,
            ...this.providerContext(this.provider),
            logger: this.logger,
            tracker,
            // An injected provider owns its own dependency retries; see retry.ts.
            backoff: this.config.llmProvider === undefined,
          },
        );
        const stageStartedAt = runningStage.startedAt;
        runningStage = undefined;
        const data = RETURNED_FIELDS
          ? (Object.fromEntries(
              RETURNED_FIELDS.map((field) => [field, (response.data as Record<string, unknown>)[field]]),
            ) as TResult)
          : (response.data as TResult);

        const latencyMs = Date.now() - startTime;
        const tokenUsage = {
          input_tokens: response.usage.inputTokens,
          output_tokens: response.usage.outputTokens,
        };

        stageDetails.push({
          stage: STEP.id,
          provider: this.telemetryLabel(this.provider),
          // Wall clock across the attempts — the schema's "including its retries" —
          // not `response.latencyMs`, which covers only the attempt that succeeded.
          latency_ms: Date.now() - stageStartedAt,
          token_usage: tokenUsage,
          attempts: tracker.attempts,
          ...(tracker.outputFailureKind !== undefined
            ? { output_failure_kind: tracker.outputFailureKind }
            : {}),
        });

        const result: EvaluationResult<TResult> = {
          evaluator: METADATA.id,
          result: data,
          metadata: {
            model: this.provider.label,
            processingTimeMs: latencyMs,
            tokenUsage: {
              inputTokens: tokenUsage.input_tokens,
              outputTokens: tokenUsage.output_tokens,
            },
          },
        };

        this.sendTelemetry({
          status: 'success',
          latencyMs,
          textLength: text.length,
          gradeLevel,
          provider: this.telemetryLabel(this.provider),
          totalAttempts: tracker.attempts,
          tokenUsage,
          metadata: { stage_details: stageDetails },
        }).catch(() => undefined);

        this.logger.info(`${LABEL} evaluation completed successfully`, {
          evaluator: METADATA.id,
          operation: 'evaluate',
          gradeLevel,
          score: METADATA.outcome
            ? (data as Record<string, unknown>)[METADATA.outcome.score]
            : undefined,
          processingTimeMs: latencyMs,
        });

        return result;
      } catch (error) {
        const latencyMs = Date.now() - startTime;

        this.logger.error(`${LABEL} evaluation failed`, {
          evaluator: METADATA.id,
          operation: 'evaluate',
          gradeLevel,
          error: error instanceof Error ? error : undefined,
          processingTimeMs: latencyMs,
        });

        // The failed step still reports what its attempts did, when it made any: this is
        // where a refusal or a persistent schema failure becomes visible. Its latency is
        // wall clock across the attempts; no completed response exists to read one from.
        if (runningStage !== undefined && runningStage.tracker.attempts > 0) {
          stageDetails.push({
            stage: STEP.id,
            provider: this.telemetryLabel(this.provider),
            latency_ms: Date.now() - runningStage.startedAt,
            attempts: runningStage.tracker.attempts,
            ...(runningStage.tracker.outputFailureKind !== undefined
              ? { output_failure_kind: runningStage.tracker.outputFailureKind }
              : {}),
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
          textLength: text.length,
          gradeLevel,
          provider: this.telemetryLabel(this.provider),
          tokenUsage,
          errorCode: error instanceof Error ? error.name : 'UnknownError',
          failedStage: runningStage !== undefined ? STEP.id : undefined,
          totalAttempts: totalAttempts > 0 ? totalAttempts : undefined,
          metadata: stageDetails.length > 0 ? { stage_details: stageDetails } : undefined,
        }).catch(() => undefined);

        if (error instanceof EvaluatorError) throw error;
        throw wrapProviderError(error, this.providerContext(this.provider));
      }
    }
  };
}
