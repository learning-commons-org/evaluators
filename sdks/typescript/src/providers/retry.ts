/**
 * The SDK's retry loop (SPEC §6.3), which replaces the Vercel AI SDK's internal retries.
 *
 * The AI SDK's own loop retried transport failures invisibly and did not retry a response
 * that failed its output schema at all, so neither the attempts made nor why they failed
 * could reach telemetry. Evaluators therefore build their providers with `maxRetries: 0`
 * and run every model call through {@link callWithRetry}, which owns both halves of the
 * strategy the spec binds to the error category:
 *
 * - **Evaluation failures resample.** A retryable `LLMOutputProcessingError` is sampling
 *   variance, so the call is made again immediately — waiting adds latency and nothing
 *   else. One marked `retryable: false` (a completion cut off at temperature 0) is raised
 *   at once: the same request reproduces it.
 * - **Dependency failures back off.** A retryable `DependencyError` waits
 *   `min(500ms × 2^attempt, 8000ms) × random(0.75, 1.0)` first, or exactly `retryAfterMs`
 *   when the provider sent one — the dependency is constrained, and an immediate retry
 *   worsens contention. A non-retryable one is raised at once.
 *
 * Total calls are `1 + maxRetries`, whatever mix of failures is hit; `0` disables both
 * loops. An injected `llmProvider` manages its own dependency retries (its auth, its
 * vendor, its policy), so for one the loop is run with `backoff: false` and only
 * resamples — the evaluation-layer policy no provider can own.
 */
import {
  DependencyError,
  EvaluatorError,
  LLMOutputProcessingError,
  RateLimitError,
  outputFailureKindOf,
  wrapProviderError,
  type DependencyId,
  type ModelSource,
} from '../errors.js';
import type { OutputFailureKind } from '../telemetry/types.generated.js';
import type { Logger } from '../logger.js';

/** First retry's backoff before jitter; doubles per retry (SPEC §6.3). */
const INITIAL_BACKOFF_MS = 500;
/** Ceiling on the computed backoff; `retryAfterMs` is not subject to it. */
const MAX_BACKOFF_MS = 8000;

/**
 * What one stage's calls did, written by {@link callWithRetry} as they happen so the
 * numbers survive the final throw: an evaluator reads the tracker in its error path,
 * where the wrapper's result never arrives.
 */
export interface AttemptTracker {
  /** Calls made so far; after the loop, calls made in all. First-try success is 1. */
  attempts: number;
  /**
   * Why the last output-failing attempt's output failed its contract. Present even when
   * a later attempt recovered, which is what makes a resample that papered over
   * `malformed_json` visible. Failures that are not output failures (a rate limit, a
   * network drop) never set it.
   */
  outputFailureKind?: OutputFailureKind;
}

export interface RetryOptions {
  /** Most retries after the first call; total calls are `1 + maxRetries`. */
  maxRetries: number;
  /** Attribution for {@link wrapProviderError} when a raw vendor error surfaces. */
  dependency: DependencyId;
  model?: string | null;
  modelSource?: ModelSource;
  logger?: Logger;
  /** Mutated in place as calls happen; see {@link AttemptTracker}. */
  tracker?: AttemptTracker;
  /** `false` skips the dependency-backoff half for a provider that owns its own retries. */
  backoff?: boolean;
  /** Test hook: the wait between dependency retries. */
  sleep?: (ms: number) => Promise<void>;
  /** Test hook: the jitter source, `[0, 1)`. */
  random?: () => number;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The delay before retry number `retry` (0-based), in milliseconds.
 *
 * `retryAfterMs` replaces the computed delay outright (SPEC §6.3): the provider said when
 * capacity returns, and jittering or capping that would retry into the same limit.
 */
export function backoffDelayMs(
  retry: number,
  retryAfterMs: number | null,
  random: () => number
): number {
  if (retryAfterMs !== null) return retryAfterMs;
  const computed = Math.min(INITIAL_BACKOFF_MS * 2 ** retry, MAX_BACKOFF_MS);
  return Math.round(computed * (0.75 + 0.25 * random()));
}

/**
 * Await `call`, retrying per the strategy above, and throw the classified error when the
 * attempts run out.
 *
 * Every failure is mapped onto the taxonomy with {@link wrapProviderError} before the
 * retry decision, so the decision reads `retryable` off the canonical class — never a raw
 * vendor error's shape — and what this function throws is what the evaluator's error
 * boundary would have produced anyway, with the raw failure as its `cause`.
 */
export async function callWithRetry<T>(call: () => Promise<T>, options: RetryOptions): Promise<T> {
  const { maxRetries, dependency, model = null, modelSource, logger, tracker } = options;
  const backoff = options.backoff ?? true;
  const sleep = options.sleep ?? wait;
  const random = options.random ?? Math.random;

  let attempt = 0;
  for (;;) {
    attempt += 1;
    if (tracker) tracker.attempts = attempt;
    try {
      return await call();
    } catch (raw) {
      const error =
        raw instanceof EvaluatorError
          ? raw
          : wrapProviderError(raw, { dependency, model, modelSource });
      const kind = outputFailureKindOf(error);
      if (tracker && kind !== undefined) tracker.outputFailureKind = kind;

      const retriesLeft = attempt <= maxRetries;
      if (retriesLeft && error instanceof LLMOutputProcessingError && error.retryable) {
        logger?.debug('Resampling after an output processing failure', {
          operation: 'callWithRetry',
          attempt,
          maxRetries,
          outputFailureKind: kind,
        });
        continue;
      }
      if (retriesLeft && backoff && error instanceof DependencyError && error.retryable) {
        const retryAfterMs = error instanceof RateLimitError ? error.retryAfterMs : null;
        const delayMs = backoffDelayMs(attempt - 1, retryAfterMs, random);
        logger?.debug('Backing off before retrying a dependency failure', {
          operation: 'callWithRetry',
          attempt,
          maxRetries,
          delayMs,
        });
        await sleep(delayMs);
        continue;
      }
      throw error;
    }
  }
}
