import { createHash } from 'node:crypto';
import { ZodObject, type ZodType } from 'zod';
import type { Attachment, AttachmentPosition, ImageMediaType, LLMProvider, PdfMediaType } from '../providers/index.js';
import { loadImage, type ImageBounds } from '../features/image-source.js';
import { loadPdf, type PdfBounds } from '../features/pdf-source.js';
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
    prompt: {
      /** Only the shape that selects a system prompt by an input's value is read here. */
      messages?: ReadonlyArray<{
        role: string;
        source_path?: string;
        sha256?: string;
        variants?: { input: string; files: Record<string, { source_path: string; sha256?: string }> };
      }>;
      placeholders: Record<string, { source?: string } | undefined>;
    };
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

/**
 * The contract's system prompt text, verbatim: its one `system.txt`, or, when its system
 * message declares `variants`, each variant file keyed by its input value.
 */
export type SystemPrompts = { systemPrompt: string; systemPrompts?: never } | { systemPrompts: Record<string, string>; systemPrompt?: never };

export type SingleStepDefinition<TInput, TResult> = SingleStepFields<TInput, TResult> & SystemPrompts;

interface SingleStepFields<TInput, TResult> {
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
  /**
   * Checks the model's parsed response against what its schema cannot express, with the
   * validated inputs, and returns it, corrected where it may be. Throws
   * `LLMOutputProcessingError` when the response cannot be used; it reaches the caller like a
   * response that failed its schema.
   */
  checkOutput?: (data: TResult, input: TInput) => TResult;
  /** The contract's `user.txt`, verbatim. Placeholders are substituted per call. */
  userPrompt: string;
}

/** Keyed by the union, so a new `ImageMediaType` fails to compile until it is listed here. */
const SUPPORTED_FORMATS: Record<ImageMediaType, true> = { 'image/png': true, 'image/jpeg': true, 'image/webp': true };

/** Keyed by the union for the same reason. */
const SUPPORTED_POSITIONS: Record<AttachmentPosition, true> = { before_text: true, after_text: true };

/** What each attachment kind needs on its input's items: the block's name, formats and bounds. */
const KINDS = {
  image: {
    block: 'x-image',
    formats: SUPPORTED_FORMATS as Record<string, true>,
    pairs: [['min_bytes', 'max_bytes'], ['min_edge', 'max_edge']],
  },
  pdf: {
    block: 'x-pdf',
    formats: { 'application/pdf': true } satisfies Record<PdfMediaType, true> as Record<string, true>,
    pairs: [['min_bytes', 'max_bytes'], ['min_pages', 'max_pages']],
  },
} as const;

/** An attached input as the contract declares it, with the bounds its kind's block gives. */
export type DeclaredAttachment = { input: string; position: AttachmentPosition } & (
  | { kind: 'image'; bounds: ImageBounds }
  | { kind: 'pdf'; bounds: PdfBounds }
);

/**
 * The step's attached inputs, each paired with the bounds its kind declares on its items:
 * `x-image` for an image, `x-pdf` for a PDF.
 *
 * Read from the contract, and refused at module load if a declaration cannot be honoured:
 * an attached input without complete bounds, or of a kind this SDK cannot send, would
 * otherwise reach the model unchecked or not at all. A missing or misspelled bound would
 * compare against `undefined` and silently pass, so every field is checked here.
 *
 * An attached input is `required`, or one alternative of the input schema's root `oneOf`,
 * which `validateInputs` holds to exactly one present: a PDF or images, say. Anything else
 * optional would let a request through with no file at all.
 */
export function attachmentsOf(
  step: SingleStepContract['steps'][number],
  inputSchema: DeclaredInputSchema,
  evaluatorName: string,
): DeclaredAttachment[] {
  return (step.attachments ?? []).map(({ input, kind, position }) => {
    // Annotated on the binding, not the arrow, so a call narrows like a `throw`.
    const refuse: (why: string) => never = (why) => {
      throw new Error(`${evaluatorName} config.json attaches "${input}": ${why}`);
    };
    if (!Object.hasOwn(KINDS, kind)) {
      refuse(`kind "${kind}" is not supported; expected ${Object.keys(KINDS).join(' or ')}.`);
    }
    const { block, formats: accepted, pairs } = KINDS[kind as keyof typeof KINDS];
    if (!Object.hasOwn(SUPPORTED_POSITIONS, position)) {
      refuse(`position "${position}" is not supported; expected ${Object.keys(SUPPORTED_POSITIONS).join(' or ')}.`);
    }
    const spec = inputSchema.properties[input];
    // Non-array, or optional outside a `oneOf`, a request could omit the files and be sent without them.
    if (spec?.type !== 'array') refuse('it must be an array input.');
    const alternative = (inputSchema.oneOf ?? []).some((alt) => alt.required.length === 1 && alt.required[0] === input);
    if (!(inputSchema.required ?? []).includes(input) && !alternative) {
      refuse("it must be listed in `required`, or be an alternative of the input schema's root `oneOf`.");
    }
    if (typeof spec.minItems !== 'number' || spec.minItems < 1) refuse('it must declare `minItems` of at least 1.');
    if (typeof spec.maxItems !== 'number' || spec.maxItems < spec.minItems) {
      refuse('it must declare `maxItems` of at least `minItems`.');
    }
    if (spec.items?.type !== 'string') refuse('its items must be strings (file paths).');
    const declared = spec.items[block] as Record<string, unknown> | undefined;
    if (!declared) refuse(`its items need an \`${block}\` block.`);
    const { formats, detect } = declared;
    if (!Array.isArray(formats) || formats.length === 0 || !formats.every((f) => Object.hasOwn(accepted, f))) {
      refuse(`\`${block}.formats\` must be a non-empty list drawn from ${Object.keys(accepted).join(', ')}.`);
    }
    if (detect !== 'signature') refuse(`\`${block}.detect\` must be "signature".`);
    for (const [lo, hi] of pairs) {
      for (const key of [lo, hi]) {
        if (typeof declared[key] !== 'number') refuse(`\`${block}.${key}\` must be a number.`);
      }
      if ((declared[lo] as number) > (declared[hi] as number)) refuse(`\`${block}.${lo}\` exceeds \`${hi}\`.`);
    }
    // Every bound was checked above; TypeScript cannot narrow through the loop.
    return { input, position: position as AttachmentPosition, kind, bounds: declared as unknown } as DeclaredAttachment;
  });
}

/**
 * The system prompt for a call's inputs: the definition's one `systemPrompt`, or, when the
 * step's system message declares `variants`, the `systemPrompts` entry for the caller's value
 * of that input.
 *
 * Refused at module load unless the variant input is required with an `enum` equal to the
 * variant keys, and `systemPrompts` holds exactly those keys, so every valid input has one
 * system prompt.
 */
export function systemPromptOf(
  step: SingleStepContract['steps'][number],
  inputSchema: DeclaredInputSchema,
  prompts: SystemPrompts,
  evaluatorName: string,
): (fields: Record<string, unknown>) => string {
  const message = step.prompt.messages?.find((m) => m.role === 'system');
  const variants = message?.variants;
  // Annotated on the binding, not the arrow, so a call narrows like a `throw`.
  const refuse: (why: string) => never = (why) => {
    throw new Error(`${evaluatorName}: ${why}`);
  };
  // A text imported from the wrong file would otherwise be sent without any error.
  const verify = (text: string, file: { source_path?: string; sha256?: string } | undefined, name: string) => {
    if (file?.sha256 && createHash('sha256').update(text).digest('hex') !== file.sha256) {
      refuse(`${name} is not the text of ${file.source_path}, whose sha256 config.json declares.`);
    }
  };
  if (!variants) {
    const text = prompts.systemPrompt ?? refuse('config.json declares one system prompt; pass `systemPrompt`.');
    verify(text, message, '`systemPrompt`');
    return () => text;
  }
  const { input } = variants;
  const keys = Object.keys(variants.files).sort();
  const sameKeys = (values: readonly string[]) => JSON.stringify([...values].sort()) === JSON.stringify(keys);
  const values = inputSchema.properties[input]?.enum;
  if (!(inputSchema.required ?? []).includes(input) || !values) {
    refuse(`config.json picks the system prompt by "${input}", which is not a required input with an enum.`);
  }
  if (!sameKeys(values)) {
    refuse(`config.json has system prompt variants ${JSON.stringify(keys)}, but "${input}" accepts ${JSON.stringify(values)}.`);
  }
  const texts = prompts.systemPrompts;
  if (!texts || !sameKeys(Object.keys(texts))) {
    refuse(`config.json picks the system prompt by "${input}"; pass \`systemPrompts\` keyed by ${JSON.stringify(keys)}.`);
  }
  for (const key of keys) verify(texts[key], variants.files[key], `\`systemPrompts.${key}\``);
  return (fields) => texts[String(fields[input])];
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
  const { contract, inputSchema, outputSchema, responseSchema, prepareInputs, checkOutput, userPrompt } = definition;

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
  const SYSTEM_PROMPT = systemPromptOf(STEP, inputSchema, definition, contract.evaluator.name);
  const PLACEHOLDER_KEYS = Object.keys(STEP.prompt.placeholders);

  // A required attached input is sent with every request; a `oneOf` alternative only when chosen.
  const attaches = (kind: DeclaredAttachment['kind'], files: string) =>
    ATTACHMENTS.some((a) => a.kind === kind && (inputSchema.required ?? []).includes(a.input))
      ? `attaches ${files} to each request`
      : `can attach ${files} to a request`;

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
      // judge the claim with no file and return a confident verdict about nothing.
      if (ATTACHMENTS.some((a) => a.kind === 'image') && !this.provider.supportsAttachments) {
        throw new ConfigurationError(
          `${LABEL} ${attaches('image', 'images')}, and the configured provider ` +
            `"${this.provider.label}" does not declare support for attachments.`,
        );
      }
      if (ATTACHMENTS.some((a) => a.kind === 'pdf') && !this.provider.supportsPdfAttachments) {
        throw new ConfigurationError(
          `${LABEL} ${attaches('pdf', 'PDFs')}, and the configured provider ` +
            `"${this.provider.label}" does not declare support for PDF attachments.`,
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
        // paid call; the provider places each before or after the text as declared. An
        // input absent here is a `oneOf` alternative the caller did not choose.
        const attachments: Attachment[] = [];
        for (const attachment of ATTACHMENTS) {
          const { input: name, position } = attachment;
          const paths = all[name] as string[] | null | undefined;
          for (const [i, path] of (paths ?? []).entries()) {
            const field = `${name}[${i}]`;
            const file =
              attachment.kind === 'pdf'
                ? await loadPdf(field, path, attachment.bounds)
                : await loadImage(field, path, attachment.bounds);
            attachments.push({ ...file, position });
          }
        }

        const prompts = createPromptRenderers(SYSTEM_PROMPT(fields), userPrompt, PLACEHOLDER_KEYS);
        const response = await this.provider.generateStructured({
          messages: [
            { role: 'system', content: prompts.getSystemPrompt(promptInputs) },
            { role: 'user', content: prompts.getUserPrompt(promptInputs) },
          ],
          ...(attachments.length ? { attachments } : {}),
          schema: SENT_SCHEMA,
          temperature: STEP.generation?.temperature,
          ...withReasoningEffort(this.effectiveReasoningEffort(REASONING_EFFORT)),
          ...withMaxTokens(this.effectiveMaxOutputTokens(MAX_OUTPUT_TOKENS)),
        });
        const returned = RETURNED_FIELDS
          ? (Object.fromEntries(
              RETURNED_FIELDS.map((field) => [field, (response.data as Record<string, unknown>)[field]]),
            ) as TResult)
          : (response.data as TResult);

        const tokenUsage = {
          input_tokens: response.usage.inputTokens,
          output_tokens: response.usage.outputTokens,
        };

        // Recorded before the output check: the model answered and the call was billed, so a
        // response the check refuses is still counted in the error event.
        stageDetails.push({
          stage: STEP.id,
          provider: this.telemetryLabel(this.provider),
          latency_ms: response.latencyMs,
          token_usage: tokenUsage,
        });

        const data = checkOutput ? checkOutput(returned, all as TInput) : returned;
        const latencyMs = Date.now() - startTime;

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

        const tokenUsage =
          stageDetails.length > 0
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
          metadata: stageDetails.length > 0 ? { stage_details: stageDetails } : undefined,
        }).catch(() => undefined);

        if (error instanceof EvaluatorError) throw error;
        throw wrapProviderError(error, this.providerContext(this.provider));
      }
    }
  };
}
