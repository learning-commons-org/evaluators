/**
 * Canonical error taxonomy.
 *
 * Errors classify by **fault domain** — who must act — not by mechanism:
 * caller (`ConfigurationError`, `InputValidationError`), our own evaluation
 * logic (`EvaluationError`), or an external system (`DependencyError`).
 *
 * `retryable` is data, not hierarchy: callers read the flag rather than
 * memorizing which classes retry. Strategy follows the category — dependency
 * failures back off, evaluation failures resample immediately.
 */
import {
  APICallError,
  JSONParseError,
  NoObjectGeneratedError,
  TypeValidationError,
} from 'ai';
import type { OutputFailureKind } from './telemetry/types.generated.js';

/**
 * Canonical ID of an external system, for `DependencyError.dependency`.
 *
 * Closed on purpose: an integration we add must be named here rather than
 * landing in a catch-all. `custom` is not that catch-all — it means the caller
 * injected their own `llmProvider`, so the vendor is theirs to know, not ours.
 * A `modelOverride` still reports its real vendor, since it is one of ours.
 *
 * Named per service, so `knowledge-graph` rather than `learning-commons`: the
 * one Learning Commons key authorizes several services, and a failure needs to
 * name the one that failed. Further Learning Commons services get their own IDs.
 *
 * The provider arm must stay in step with the `Provider` enum, which cannot be
 * imported here without a cycle.
 */
export type DependencyId = 'openai' | 'google' | 'anthropic' | 'knowledge-graph' | 'custom';

/**
 * The subset of {@link DependencyId} that can appear as an LLM provider label's
 * prefix. `knowledge-graph` never does — that client raises its own errors — and
 * `custom` is the fallback for a label none of these match, not a match itself.
 */
export const PROVIDER_DEPENDENCIES: ReadonlySet<string> = new Set<DependencyId>([
  'openai',
  'google',
  'anthropic',
]);

export interface DependencyErrorOptions {
  dependency: DependencyId;
  statusCode?: number | null;
  requestId?: string | null;
  /** Model in use, when the dependency is an LLM provider. */
  model?: string | null;
  /** Overrides the class default; a 5xx forces `true`. */
  retryable?: boolean;
  cause?: unknown;
}

export abstract class EvaluatorError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.retryable = retryable;
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

/** Caller: missing or invalid key, unknown provider or model, malformed settings. */
export class ConfigurationError extends EvaluatorError {
  constructor(message: string, cause?: unknown) {
    super(message, false, cause);
    this.name = 'ConfigurationError';
  }
}

/**
 * Caller: text or grade failed validation. Also covers caller-supplied
 * identifiers a dependency rejects — fault domain decides, not subsystem.
 */
export class InputValidationError extends EvaluatorError {
  constructor(message: string, cause?: unknown) {
    super(message, false, cause);
    this.name = 'InputValidationError';
  }
}

/** A caller-supplied standards code that does not exist in the jurisdiction. */
export class StandardNotFoundError extends InputValidationError {
  constructor(message: string, readonly statementCode: string, cause?: unknown) {
    super(message, cause);
    this.name = 'StandardNotFoundError';
  }
}

/** Our own evaluation logic failed after the dependency call succeeded. */
export abstract class EvaluationError extends EvaluatorError {}

/**
 * Model response failed parsing, normalization, or its output schema.
 * Retryable immediately by default: the failure is sampling variance, so backing
 * off only adds latency. The one exception is a completion that stopped at the
 * output limit at temperature 0, which is not variance: the same request stops at
 * the same place again, so it is raised with `retryable: false`.
 */
export class LLMOutputProcessingError extends EvaluationError {
  /**
   * Which way the output failed its contract, for telemetry — set at the raise site when
   * the failure carries no typed AI SDK error {@link outputFailureKindOf} could read it
   * from, such as a completion the provider returned whole but cut off at the output
   * limit. Never read off message text.
   */
  readonly outputFailureKind?: OutputFailureKind;

  constructor(
    message: string,
    readonly validationErrors: unknown[] | null = null,
    cause?: unknown,
    options: { retryable?: boolean; outputFailureKind?: OutputFailureKind } = {}
  ) {
    super(message, options.retryable ?? true, cause);
    this.name = 'LLMOutputProcessingError';
    this.outputFailureKind = options.outputFailureKind;
  }
}

/** An external system failed. Which system is data (`dependency`), not a class. */
export abstract class DependencyError extends EvaluatorError {
  readonly dependency: DependencyId;
  readonly statusCode: number | null;
  readonly requestId: string | null;
  readonly model: string | null;

  constructor(message: string, classRetryable: boolean, options: DependencyErrorOptions) {
    const statusCode = options.statusCode ?? null;
    const is5xx = statusCode !== null && statusCode >= 500;
    super(message, options.retryable ?? (is5xx || classRetryable), options.cause);
    this.dependency = options.dependency;
    this.statusCode = statusCode;
    this.requestId = options.requestId ?? null;
    this.model = options.model ?? null;
  }
}

export class AuthenticationError extends DependencyError {
  constructor(message: string, options: DependencyErrorOptions) {
    super(message, false, options);
    this.name = 'AuthenticationError';
  }
}

export class RateLimitError extends DependencyError {
  readonly retryAfterMs: number | null;

  constructor(message: string, options: DependencyErrorOptions & { retryAfterMs?: number | null }) {
    // Spread first, then default: a present-but-undefined statusCode must not
    // clobber the 429 this class implies.
    super(message, true, { ...options, statusCode: options.statusCode ?? 429 });
    this.name = 'RateLimitError';
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export class NetworkError extends DependencyError {
  constructor(message: string, options: DependencyErrorOptions) {
    super(message, true, options);
    this.name = 'NetworkError';
  }
}

export class RequestTimeoutError extends DependencyError {
  constructor(message: string, options: DependencyErrorOptions) {
    super(message, true, options);
    this.name = 'RequestTimeoutError';
  }
}

/** Catch-all for LLM-provider failures not mapped above. Retryable iff 5xx. */
export class LLMProviderError extends DependencyError {
  constructor(message: string, options: DependencyErrorOptions) {
    super(message, false, options);
    this.name = 'LLMProviderError';
  }
}

/**
 * Where a caller reports a refusal of input the evaluator should accept. The fix is
 * usually in the evaluator's prompt, so a refusal is reported to us, not worked around.
 */
export const ISSUES_URL = 'https://github.com/learning-commons-org/evaluators/issues';

/** {@link DependencyErrorOptions} without `retryable`: a refusal is never retryable. */
export interface LLMRefusalErrorOptions extends Omit<DependencyErrorOptions, 'retryable'> {
  /** The provider's own label for why it refused, e.g. Anthropic's `reasoning_extraction`. */
  category?: string | null;
  /** The provider's wording for the refusal. */
  explanation?: string | null;
}

/**
 * The LLM provider answered, and its answer was that it will not serve the request.
 *
 * A refusal is the provider's decision about the request, not a malformed
 * completion, so it is a dependency failure rather than an output one, and it is
 * never retryable: the same request is refused again, and each refused call is
 * billed. It takes no `retryable` option, and a status code does not make it
 * retryable. `category` and `explanation` are the provider's, passed through
 * unchanged; both are `null` when the provider gave none.
 */
export class LLMRefusalError extends LLMProviderError {
  readonly category: string | null;
  readonly explanation: string | null;

  constructor(message: string, options: LLMRefusalErrorOptions) {
    super(message, { ...options, retryable: false });
    this.name = 'LLMRefusalError';
    this.category = options.category ?? null;
    this.explanation = options.explanation ?? null;
  }
}

/**
 * The error for a call the provider answered by declining to serve it.
 *
 * The message names the provider, model and category so the failure is diagnosable
 * without reading the fields, and leaves out whichever of the last two is unknown.
 */
export function refused(options: LLMRefusalErrorOptions): LLMRefusalError {
  const details = [`provider: ${options.dependency}`];
  if (options.model) details.push(`model: ${options.model}`);
  if (options.category) details.push(`reason reported: ${options.category}`);
  return new LLMRefusalError(
    `The model declined this request (${details.join(', ')}). Retrying with the same ` +
      "input won't change the result. If you believe this input should be accepted, please " +
      `report it at ${ISSUES_URL} and include the evaluator name, the category, and the ` +
      'request ID.',
    options
  );
}

/** Catch-all for Knowledge Graph failures not mapped above. Retryable iff 5xx. */
export class KnowledgeGraphError extends DependencyError {
  constructor(message: string, options: Omit<DependencyErrorOptions, 'dependency'> = {}) {
    super(message, false, { ...options, dependency: 'knowledge-graph' });
    this.name = 'KnowledgeGraphError';
  }
}

/** Connection-level failures, by Node errno rather than message text. */
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/** Timeouts, by Node errno or the DOMException name `AbortSignal.timeout` raises. */
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
/**
 * Only `TimeoutError`, which is what `AbortSignal.timeout` raises. `AbortError`
 * is deliberate caller cancellation — retrying that would re-issue a request
 * the caller just called off, so it stays in the non-retryable catch-all.
 */
const TIMEOUT_NAMES = new Set(['TimeoutError']);

/** Header names providers use for the request ID, in preference order. */
const REQUEST_ID_HEADERS = ['x-request-id', 'request-id', 'x-amzn-requestid'];

/** Beyond this, a `Retry-After` is more likely malformed than meant. */
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

interface ProviderSignals {
  message: string;
  statusCode: number | null;
  requestId: string | null;
  /** The provider's own retryability verdict, when it gave one. */
  retryable?: boolean;
  retryAfterMs: number | null;
}

/** Walk the cause chain so a wrapped provider error is still classifiable. */
function* causeChain(error: unknown): Generator<unknown> {
  let current = error;
  for (let depth = 0; current != null && depth < 10; depth++) {
    yield current;
    current = (current as { cause?: unknown }).cause;
  }
}

/**
 * A delay is only usable if it is a positive, finite, plausible number of
 * milliseconds. `Number('')` is `0`, and a zero delay reads as "retry now",
 * which is worse than having no hint at all — so anything non-positive, and
 * anything past the ceiling, is discarded.
 */
function usableDelayMs(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(Math.round(value), MAX_RETRY_AFTER_MS);
}

function readRetryAfterMs(headers: Record<string, string> | undefined): number | null {
  if (!headers) return null;
  // `Retry-After` may also be an HTTP-date, which is not a delay we can use.
  const seconds = lookupHeader(headers, 'retry-after');
  if (seconds !== undefined) {
    const fromSeconds = usableDelayMs(Number(seconds) * 1000);
    if (fromSeconds !== null) return fromSeconds;
  }
  const ms = lookupHeader(headers, 'retry-after-ms');
  return ms === undefined ? null : usableDelayMs(Number(ms));
}

/** Header names are case-insensitive; a custom `fetch` may not normalise them. */
function lookupHeader(headers: Record<string, string>, name: string): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const match = Object.keys(headers).find((key) => key.toLowerCase() === name);
  return match === undefined ? undefined : headers[match];
}

/**
 * Every JSON error body reachable from one link of the cause chain.
 *
 * The AI SDK exposes a parsed `data` and the raw `responseBody`, and which one is populated
 * depends on the provider client — so read both rather than trusting either.
 */
function providerErrorBodies(link: unknown): unknown[] {
  const holder = link as { data?: unknown; responseBody?: unknown };
  const bodies: unknown[] = [holder.data];
  if (typeof holder.responseBody === 'string') {
    try {
      bodies.push(JSON.parse(holder.responseBody));
    } catch {
      // A non-JSON body carries no verdict; the status code is all there is.
    }
  }
  return bodies;
}

/**
 * Whether the provider blamed the model id itself, rather than failing to serve it.
 *
 * OpenAI-shaped bodies carry `{ error: { param, code } }`. `param: 'model'` covers a
 * malformed id as well as an unknown one — both are the caller's choice of model, so the
 * same fault domain. Compared against string literals, which excludes non-string values
 * without narrowing them first.
 */
function isModelRejection(error: unknown): boolean {
  for (const link of causeChain(error)) {
    for (const body of providerErrorBodies(link)) {
      const verdict = (body as { error?: { code?: unknown; param?: unknown } } | undefined)?.error;
      if (verdict?.param === 'model' || verdict?.code === 'model_not_found') return true;
    }
  }
  return false;
}

/**
 * Read structured fields off whatever was thrown. Message text is carried for
 * diagnosis but never used to classify.
 */
function readProviderSignals(error: unknown): ProviderSignals {
  const base: ProviderSignals = {
    message: error instanceof Error ? error.message : String(error),
    statusCode: null,
    requestId: null,
    retryAfterMs: null,
  };

  for (const link of causeChain(error)) {
    if (!APICallError.isInstance(link)) continue;
    const headers = link.responseHeaders;
    return {
      ...base,
      statusCode: link.statusCode ?? null,
      requestId:
        headers === undefined
          ? null
          : REQUEST_ID_HEADERS.map((h) => lookupHeader(headers, h)).find((v) => v != null) ?? null,
      retryable: link.isRetryable,
      retryAfterMs: readRetryAfterMs(headers),
    };
  }

  // No AI SDK error in the chain: fall back to the loose properties other
  // clients set. Searched along the chain too, since a bring-your-own provider
  // typically wraps its vendor's error rather than re-raising it.
  for (const link of causeChain(error)) {
    const loose = link as { statusCode?: unknown; status?: unknown };
    const status = typeof loose?.statusCode === 'number' ? loose.statusCode : loose?.status;
    if (typeof status === 'number') return { ...base, statusCode: status };
  }
  return base;
}

/**
 * Which way a failed model call's output failed its contract, or `undefined` for a failure
 * that is not an output failure (or carries no structured signal saying which it is).
 *
 * Read off structured signals only, searched along the cause chain: an explicit kind a
 * raise site set, the typed AI SDK errors, and `NoObjectGeneratedError`'s `finishReason`.
 * Message text is never matched — wording is not a contract, and telemetry carrying a
 * guessed kind is worse than telemetry carrying none. A refusal is `declined` even though
 * it is a dependency error, not an output one: the enum reports why no usable output
 * exists, and "the provider declined to produce one" is the answer the drift dashboards
 * need.
 */
export function outputFailureKindOf(error: unknown): OutputFailureKind | undefined {
  let sawEmptyNoObject = false;
  for (const link of causeChain(error)) {
    if (link instanceof LLMRefusalError) return 'declined';
    if (link instanceof LLMOutputProcessingError && link.outputFailureKind !== undefined) {
      return link.outputFailureKind;
    }
    if (NoObjectGeneratedError.isInstance(link)) {
      if (link.finishReason === 'length') return 'truncated';
      if (link.finishReason === 'content-filter') return 'declined';
      // Which parse or validation step failed is the error's cause; keep walking to find
      // it. A response with no text at all has no such cause, so note that case here.
      if (link.text === undefined || link.text === '') sawEmptyNoObject = true;
      continue;
    }
    if (JSONParseError.isInstance(link)) return 'malformed_json';
    if (TypeValidationError.isInstance(link)) return 'schema_mismatch';
  }
  return sawEmptyNoObject ? 'empty' : undefined;
}

/** Schema/parse failures are the model's fault, not the dependency's. */
function isOutputProcessingFailure(error: unknown): boolean {
  for (const link of causeChain(error)) {
    if (
      NoObjectGeneratedError.isInstance(link) ||
      TypeValidationError.isInstance(link) ||
      JSONParseError.isInstance(link)
    ) {
      return true;
    }
  }
  return false;
}

function findTransportFailure(error: unknown): 'network' | 'timeout' | null {
  for (const link of causeChain(error)) {
    const { code, name } = (link ?? {}) as { code?: string; name?: string };
    if (code !== undefined && TIMEOUT_CODES.has(code)) return 'timeout';
    if (name !== undefined && TIMEOUT_NAMES.has(name)) return 'timeout';
    if (code !== undefined && NETWORK_CODES.has(code)) return 'network';
  }
  return null;
}

/**
 * Where the model a call ran on came from: the default pinned in this SDK
 * version (`bundled`), the caller's `modelOverride` (`override`), or the
 * caller's own `llmProvider` (`injected`).
 */
export type ModelSource = 'bundled' | 'override' | 'injected';

const MODEL_REJECTION_ADVICE: Record<ModelSource | 'unknown', string> = {
  bundled:
    'The model bundled with this SDK version may have been retired. ' +
    'Upgrade the SDK to get the latest default model, ' +
    'or provide a current model in modelOverride.',
  override: 'Check the model ID in modelOverride.',
  injected: 'Check the model your llmProvider is configured with.',
  unknown: 'Check the model ID passed to the provider.',
};

/**
 * Map a dependency failure onto the taxonomy.
 *
 * Classification uses structured signals only — status codes, typed AI SDK
 * errors, and Node errnos, each searched along the cause chain. Message text is
 * never matched: wording is not a contract, and the catch-all is safer than a
 * wrong class.
 *
 * `context.modelSource` says where a rejected model came from and only tunes
 * the advice in a model-not-found `ConfigurationError`; it never changes the
 * class or retry policy. Left unset, the advice is generic.
 */
export function wrapProviderError(
  error: unknown,
  context: { dependency: DependencyId; model?: string | null; modelSource?: ModelSource }
): EvaluatorError {
  const signals = readProviderSignals(error);
  const { message, statusCode } = signals;
  const options: DependencyErrorOptions = {
    dependency: context.dependency,
    statusCode,
    requestId: signals.requestId,
    model: context.model ?? null,
    cause: error,
  };

  // A parse failure carrying an HTTP error status is the server erroring, not
  // the model: the body is an error page, not a malformed completion. Treating
  // it as our own output failure would resample immediately against a service
  // that is already failing, so only unparseable *successful* responses count.
  const httpFailed = statusCode !== null && statusCode >= 400;
  if (!httpFailed && isOutputProcessingFailure(error)) {
    return new LLMOutputProcessingError(message, null, error, {
      outputFailureKind: outputFailureKindOf(error),
    });
  }

  // A rejected model is the caller's configuration, not a service fault: Google and
  // Anthropic answer 404, OpenAI answers 400 with `code: model_not_found`. Restricted to
  // those two statuses so a 401/429/5xx that happens to name `model` keeps the definite
  // policy its status carries.
  if (statusCode === 404 || (statusCode === 400 && isModelRejection(error))) {
    return new ConfigurationError(
      `Model not found or invalid: ${message}. ${MODEL_REJECTION_ADVICE[context.modelSource as ModelSource] ?? MODEL_REJECTION_ADVICE.unknown}`,
      error
    );
  }
  if (statusCode === 401 || statusCode === 403) {
    return new AuthenticationError(message, options);
  }
  if (statusCode === 429) {
    return new RateLimitError(message, { ...options, retryAfterMs: signals.retryAfterMs });
  }

  const transport = statusCode === 408 ? 'timeout' : findTransportFailure(error);
  if (transport === 'timeout') return new RequestTimeoutError(message, options);
  if (transport === 'network') return new NetworkError(message, options);

  // The dependency's own verdict only reaches the catch-all, whose class rule is
  // "retryable iff 5xx" and so genuinely benefits from it. Classes with a
  // definite policy keep theirs — an upstream flag must not make an auth failure
  // retryable. It can only widen: a `false` never defeats the 5xx floor.
  return new LLMProviderError(message || 'API request failed', {
    ...options,
    ...(signals.retryable === true ? { retryable: true } : {}),
  });
}
