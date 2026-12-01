import { describe, it, expect, vi } from 'vitest';
import { backoffDelayMs, callWithRetry, type AttemptTracker } from '../../../src/providers/retry.js';
import {
  AuthenticationError,
  LLMOutputProcessingError,
  LLMRefusalError,
  NetworkError,
  RateLimitError,
} from '../../../src/errors.js';

/**
 * The SDK's own retry loop (SPEC §6.3). Category decides strategy — evaluation failures
 * resample immediately, dependency failures back off — and `maxRetries` bounds the total:
 * `1 + maxRetries` calls, whatever mix of failures is hit.
 */

const OPTIONS = { maxRetries: 2, dependency: 'openai' as const, model: 'gpt-x' };

/** A call that fails `failures` times, then answers. */
function flaky<T>(failures: number, error: () => unknown, value: T) {
  let calls = 0;
  return vi.fn(async () => {
    calls += 1;
    if (calls <= failures) throw error();
    return value;
  });
}

const outputFailure = (kind?: 'malformed_json' | 'schema_mismatch') =>
  new LLMOutputProcessingError('output failed', null, undefined, {
    ...(kind !== undefined ? { outputFailureKind: kind } : {}),
  });

describe('callWithRetry — resampling evaluation failures', () => {
  it('resamples a retryable output failure immediately and returns the recovery', async () => {
    const tracker: AttemptTracker = { attempts: 0 };
    const sleep = vi.fn(async () => undefined);
    const call = flaky(2, () => outputFailure('malformed_json'), 'answer');

    await expect(callWithRetry(call, { ...OPTIONS, tracker, sleep })).resolves.toBe('answer');

    expect(call).toHaveBeenCalledTimes(3);
    expect(tracker.attempts).toBe(3);
    // Immediate: resampling never waits.
    expect(sleep).not.toHaveBeenCalled();
    // The recovery does not erase what it recovered from.
    expect(tracker.outputFailureKind).toBe('malformed_json');
  });

  it('throws the last failure once attempts run out, with the attempts recorded', async () => {
    const tracker: AttemptTracker = { attempts: 0 };
    const call = flaky(99, () => outputFailure('schema_mismatch'), 'never');

    await expect(callWithRetry(call, { ...OPTIONS, tracker })).rejects.toBeInstanceOf(
      LLMOutputProcessingError,
    );

    expect(call).toHaveBeenCalledTimes(3); // 1 + maxRetries
    expect(tracker.attempts).toBe(3);
    expect(tracker.outputFailureKind).toBe('schema_mismatch');
  });

  it('keeps the LAST failed attempt’s kind when attempts fail differently', async () => {
    const tracker: AttemptTracker = { attempts: 0 };
    const kinds = ['malformed_json', 'schema_mismatch'] as const;
    let calls = 0;
    const call = vi.fn(async () => {
      throw outputFailure(kinds[calls++]);
    });

    await expect(callWithRetry(call, { ...OPTIONS, maxRetries: 1, tracker })).rejects.toThrow();

    expect(tracker.outputFailureKind).toBe('schema_mismatch');
  });

  it('does not retry an output failure marked not retryable', async () => {
    const tracker: AttemptTracker = { attempts: 0 };
    const truncatedAtTempZero = new LLMOutputProcessingError('cut off', null, undefined, {
      retryable: false,
      outputFailureKind: 'truncated',
    });
    const call = vi.fn(async () => {
      throw truncatedAtTempZero;
    });

    await expect(callWithRetry(call, { ...OPTIONS, tracker })).rejects.toBe(truncatedAtTempZero);

    expect(call).toHaveBeenCalledTimes(1);
    expect(tracker.outputFailureKind).toBe('truncated');
  });

  it('does not retry a refusal, and records it as declined', async () => {
    const tracker: AttemptTracker = { attempts: 0 };
    const call = vi.fn(async () => {
      throw new LLMRefusalError('declined', { dependency: 'anthropic' });
    });

    await expect(callWithRetry(call, { ...OPTIONS, tracker })).rejects.toBeInstanceOf(
      LLMRefusalError,
    );

    expect(call).toHaveBeenCalledTimes(1);
    expect(tracker.outputFailureKind).toBe('declined');
  });
});

describe('callWithRetry — backing off dependency failures', () => {
  it('waits the computed backoff before each dependency retry', async () => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    const call = flaky(2, () => new NetworkError('down', { dependency: 'openai' }), 'up');

    await expect(
      callWithRetry(call, { ...OPTIONS, sleep, random: () => 1 }),
    ).resolves.toBe('up');

    // 500 × 2^attempt with random(0.75, 1.0) pinned to 1.
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500, 1000]);
  });

  it('lets retryAfterMs replace the computed delay', async () => {
    const sleep = vi.fn(async () => undefined);
    const call = flaky(
      1,
      () => new RateLimitError('slow down', { dependency: 'openai', retryAfterMs: 1234 }),
      'ok',
    );

    await expect(callWithRetry(call, { ...OPTIONS, sleep })).resolves.toBe('ok');

    expect(sleep).toHaveBeenCalledWith(1234);
  });

  it('does not retry a non-retryable dependency failure', async () => {
    const sleep = vi.fn(async () => undefined);
    const call = vi.fn(async () => {
      throw new AuthenticationError('bad key', { dependency: 'openai' });
    });

    await expect(callWithRetry(call, { ...OPTIONS, sleep })).rejects.toBeInstanceOf(
      AuthenticationError,
    );

    expect(call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('with backoff off, raises a retryable dependency failure at once but still resamples', async () => {
    const tracker: AttemptTracker = { attempts: 0 };
    const sleep = vi.fn(async () => undefined);
    const rateLimited = new RateLimitError('slow down', { dependency: 'custom' });
    const dependency = vi.fn(async () => {
      throw rateLimited;
    });

    await expect(
      callWithRetry(dependency, { ...OPTIONS, backoff: false, sleep, tracker }),
    ).rejects.toBe(rateLimited);
    expect(dependency).toHaveBeenCalledTimes(1);

    const evaluation = flaky(1, () => outputFailure(), 'resampled');
    await expect(
      callWithRetry(evaluation, { ...OPTIONS, backoff: false, sleep }),
    ).resolves.toBe('resampled');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('classifies a raw vendor error before deciding, and throws the classified error', async () => {
    // A bare 429 from a vendor client: retried as a RateLimitError, and when attempts run
    // out, what surfaces is the canonical class — not the raw error.
    const sleep = vi.fn(async () => undefined);
    const call = vi.fn(async () => {
      throw Object.assign(new Error('too many requests'), { statusCode: 429 });
    });

    await expect(
      callWithRetry(call, { ...OPTIONS, maxRetries: 1, sleep }),
    ).rejects.toBeInstanceOf(RateLimitError);

    expect(call).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('maxRetries 0 disables both loops', async () => {
    const outputCall = vi.fn(async () => {
      throw outputFailure();
    });
    await expect(callWithRetry(outputCall, { ...OPTIONS, maxRetries: 0 })).rejects.toThrow();
    expect(outputCall).toHaveBeenCalledTimes(1);

    const sleep = vi.fn(async () => undefined);
    const dependencyCall = vi.fn(async () => {
      throw new NetworkError('down', { dependency: 'openai' });
    });
    await expect(
      callWithRetry(dependencyCall, { ...OPTIONS, maxRetries: 0, sleep }),
    ).rejects.toThrow();
    expect(dependencyCall).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('backoffDelayMs', () => {
  it('doubles from 500ms and caps at 8000ms', () => {
    const delays = [0, 1, 2, 3, 4, 5].map((retry) => backoffDelayMs(retry, null, () => 1));
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
  });

  it('jitters between 0.75 and 1.0 of the computed delay', () => {
    expect(backoffDelayMs(0, null, () => 0)).toBe(375);
    expect(backoffDelayMs(0, null, () => 0.999999)).toBeLessThanOrEqual(500);
  });

  it('retryAfterMs replaces the computed delay without jitter or cap', () => {
    expect(backoffDelayMs(0, 60_000, () => 0)).toBe(60_000);
  });
});
