import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JSONParseError, NoObjectGeneratedError } from 'ai';
import type { TelemetryEvent } from '../../../src/telemetry/types.js';
import { LLMRefusalError } from '../../../src/errors.js';
import { PurposeClarityEvaluator } from '../../../src/evaluators/text-complexity/ela-reading/purpose-clarity.js';

/**
 * What an evaluation's event says about its attempts (telemetry Phase B1): per-stage
 * `attempts` and `output_failure_kind`, the failed stage's own entry, `failed_stage`, and
 * `total_attempts` — driven end to end through a single-step evaluator, so the wrapper,
 * the classifier, and the emitter are exercised together.
 */

const sent: TelemetryEvent[] = [];
const generateStructured = vi.fn();

vi.mock('../../../src/telemetry/client.js', () => ({
  TelemetryClient: class {
    send = async (event: TelemetryEvent): Promise<void> => {
      sent.push(event);
    };
  },
}));

vi.mock('../../../src/providers/index.js', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  createProvider: vi.fn(() => ({
    label: 'google:stub',
    generateStructured,
    generateText: vi.fn(),
  })),
}));

const TEXT =
  'When going to the beach, find out which ones have lifeguards. Rip currents are like ' +
  'fast-flowing rivers that can pull even strong swimmers away from the beach.';

const RESPONSE = {
  data: { purpose_clarity_score: 'moderately_complex', reasoning: 'stub' },
  model: 'stub',
  usage: { inputTokens: 10, outputTokens: 5 },
  latencyMs: 40,
};

const unparseable = () =>
  new NoObjectGeneratedError({
    message: 'No object generated.',
    cause: new JSONParseError({ text: '{"a":', cause: new Error('unexpected end') }),
    text: '{"a":',
    response: { id: 'r', timestamp: new Date(0), modelId: 'stub' },
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } as never,
    finishReason: 'stop' as never,
  });

async function evaluate(expectRejects = false) {
  const evaluator = new PurposeClarityEvaluator({ googleApiKey: 'k' });
  const run = evaluator.evaluate({ text: TEXT, grade_level: '5' });
  await (expectRejects ? expect(run).rejects.toThrow() : run);
  expect(sent).toHaveLength(1);
  return sent[0];
}

beforeEach(() => {
  sent.length = 0;
  generateStructured.mockReset();
});

describe('attempt telemetry on a single-step evaluator', () => {
  it('first-try success reports one attempt and no failure fields', async () => {
    generateStructured.mockResolvedValue(RESPONSE);

    const event = await evaluate();

    expect(event.status).toBe('success');
    expect(event.total_attempts).toBe(1);
    expect(event.failed_stage).toBeUndefined();
    const [stage] = event.metadata!.stage_details!;
    expect(stage.attempts).toBe(1);
    expect(stage.output_failure_kind).toBeUndefined();
  });

  it('a recovered resample reports both attempts and what it recovered from', async () => {
    generateStructured.mockRejectedValueOnce(unparseable()).mockResolvedValue(RESPONSE);

    const event = await evaluate();

    expect(event.status).toBe('success');
    expect(event.total_attempts).toBe(2);
    expect(event.failed_stage).toBeUndefined();
    const [stage] = event.metadata!.stage_details!;
    expect(stage.attempts).toBe(2);
    expect(stage.output_failure_kind).toBe('malformed_json');
    // The successful attempt's usage, counted once.
    expect(event.token_usage).toEqual({ input_tokens: 10, output_tokens: 5 });
  });

  it("a recovered resample's stage latency covers both attempts, not just the last", async () => {
    // The first attempt burns 30ms of real time before failing; the recovery then
    // reports a 1ms response. The stage's latency_ms is wall clock across the attempts
    // (the schema's "including its retries"), so the 30ms must be in it — reporting the
    // final response's own latency would say 1.
    generateStructured
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        throw unparseable();
      })
      .mockResolvedValue({ ...RESPONSE, latencyMs: 1 });

    const event = await evaluate();

    expect(event.status).toBe('success');
    const [stage] = event.metadata!.stage_details!;
    expect(stage.attempts).toBe(2);
    expect(stage.latency_ms).toBeGreaterThanOrEqual(30);
  });

  it('exhausted resampling reports the failed stage, its attempts, and the kind', async () => {
    generateStructured.mockRejectedValue(unparseable());

    const event = await evaluate(true);

    expect(event.status).toBe('error');
    expect(event.error_code).toBe('LLMOutputProcessingError');
    expect(event.failed_stage).toBe('evaluate_purpose_clarity');
    expect(event.total_attempts).toBe(3); // 1 + the default maxRetries of 2
    const [stage] = event.metadata!.stage_details!;
    expect(stage.stage).toBe('evaluate_purpose_clarity');
    expect(stage.attempts).toBe(3);
    expect(stage.output_failure_kind).toBe('malformed_json');
    // No attempt completed, so there is no usage to report — absent, not zero.
    expect(stage.token_usage).toBeUndefined();
    expect(event.token_usage).toBeUndefined();
  });

  it('a refusal reports one attempt, declined, and is not retried', async () => {
    generateStructured.mockRejectedValue(
      new LLMRefusalError('declined', { dependency: 'google' }),
    );

    const event = await evaluate(true);

    expect(generateStructured).toHaveBeenCalledTimes(1);
    expect(event.status).toBe('error');
    expect(event.error_code).toBe('LLMRefusalError');
    expect(event.failed_stage).toBe('evaluate_purpose_clarity');
    expect(event.total_attempts).toBe(1);
    expect(event.metadata!.stage_details![0].output_failure_kind).toBe('declined');
  });

  it('a validation failure reports no stage, no attempts, and no failed_stage', async () => {
    const event = await (async () => {
      const evaluator = new PurposeClarityEvaluator({ googleApiKey: 'k' });
      await expect(evaluator.evaluate({ text: TEXT, grade_level: '2' } as never)).rejects.toThrow();
      return sent[0];
    })();

    expect(generateStructured).not.toHaveBeenCalled();
    expect(event.status).toBe('error');
    expect(event.failed_stage).toBeUndefined();
    expect(event.total_attempts).toBeUndefined();
    expect(event.metadata).toBeUndefined();
  });
});
