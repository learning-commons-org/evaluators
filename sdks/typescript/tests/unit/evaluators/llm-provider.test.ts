import { describe, it, expect, vi } from 'vitest';
import { GradeLevelAppropriatenessEvaluator } from '../../../src/evaluators/text-complexity/ela-reading/grade-level-appropriateness.js';
import { Provider, type BaseEvaluatorConfig } from '../../../src/evaluators/base.js';
import { APICallError } from 'ai';
import * as providers from '../../../src/providers/index.js';
import { AuthenticationError, ConfigurationError } from '../../../src/errors.js';
import type { LLMProvider } from '../../../src/providers/base.js';

/**
 * Unit tests for the `llmProvider` config option (bring-your-own-provider).
 *
 * Mirrors the Python SDK's `llm_provider` injection: implement the provider
 * interface, inject the instance, and the evaluator routes every LLM call
 * through it — no built-in API keys, no createProvider factory.
 *
 * These tests deliberately do NOT mock `createProvider`: a correctly injected
 * `llmProvider` must bypass it entirely, so the fake provider below is the only
 * model path exercised.
 */

const GLA_DATA = {
  grade_band: '6-8',
  alternative_grade_band: '4-5',
  scaffolding_needed: 'Pre-teach vocabulary; use diagrams',
  reasoning: 'Middle-school-appropriate science prose.',
};

const SAMPLE_TEXT =
  'The mitochondria is the powerhouse of the cell. It produces energy through a process ' +
  'called cellular respiration in eukaryotic organisms.';

function makeFakeProvider(label = 'vertex:gemini-2.5-pro') {
  const generateStructured = vi.fn().mockResolvedValue({
    data: GLA_DATA,
    model: label,
    usage: { inputTokens: 100, outputTokens: 50 },
    latencyMs: 10,
  });
  const provider: LLMProvider = {
    label,
    generateStructured,
    generateText: vi.fn().mockResolvedValue({
      text: '',
      usage: { inputTokens: 0, outputTokens: 0 },
      latencyMs: 0,
    }),
  };
  return { provider, generateStructured };
}

describe('llmProvider — bring-your-own-provider', () => {
  it('constructs with no API key when llmProvider is set', () => {
    const { provider } = makeFakeProvider();
    expect(
      () => new GradeLevelAppropriatenessEvaluator({ llmProvider: provider, telemetry: false })
    ).not.toThrow();
  });

  it('routes evaluation through the injected provider', async () => {
    const { provider, generateStructured } = makeFakeProvider();
    const evaluator = new GradeLevelAppropriatenessEvaluator({
      llmProvider: provider,
      telemetry: false,
    });

    const result = await evaluator.evaluate({ text: SAMPLE_TEXT });

    expect(generateStructured).toHaveBeenCalledTimes(1);
    expect(result.result.grade_band).toBe('6-8');
    expect(result.metadata.model).toBe('vertex:gemini-2.5-pro');
    // The injected provider is the one in use, not a createProvider-built one.
    // @ts-expect-error accessing private property for testing
    expect(evaluator.provider).toBe(provider);
  });

  it('tolerates ambient API keys (they are simply unused)', () => {
    const { provider } = makeFakeProvider();
    expect(
      () =>
        new GradeLevelAppropriatenessEvaluator({
          llmProvider: provider,
          googleApiKey: 'ambient-key-from-env',
          telemetry: false,
        })
    ).not.toThrow();
  });

  it('throws when both llmProvider and modelOverride are set', () => {
    const { provider } = makeFakeProvider();
    expect(
      () =>
        new GradeLevelAppropriatenessEvaluator({
          llmProvider: provider,
          modelOverride: { provider: Provider.OpenAI, model: 'gpt-4o' },
          telemetry: false,
        })
    ).toThrow(ConfigurationError);
  });

  describe('rejects a malformed llmProvider at construction', () => {
    const cases: Array<[string, unknown]> = [
      ['null', null],
      ['a primitive', 'not-a-provider'],
      ['empty object', {}],
      ['missing generateText', { label: 'x', generateStructured: vi.fn() }],
      ['missing generateStructured', { label: 'x', generateText: vi.fn() }],
      ['non-string label', { label: 5, generateStructured: vi.fn(), generateText: vi.fn() }],
      ['method is not a function', { label: 'x', generateStructured: 'nope', generateText: vi.fn() }],
    ];

    it.each(cases)('throws ConfigurationError — %s', (_name, bad) => {
      expect(
        () =>
          new GradeLevelAppropriatenessEvaluator({
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            llmProvider: bad as any,
            telemetry: false,
          })
      ).toThrow(ConfigurationError);
    });
  });

  // Spec §6: a caller-supplied provider is `custom` whatever its label says, so a
  // client the caller labelled after one of our vendors is not reported as that vendor.
  it.each(['vertex:gemini-2.5-pro', 'openai:gpt-4o'])(
    'reports a failure of the injected provider labelled %s as custom',
    async (label) => {
      const { provider, generateStructured } = makeFakeProvider(label);
      generateStructured.mockRejectedValue(Object.assign(new Error('nope'), { statusCode: 401 }));
      const evaluator = new GradeLevelAppropriatenessEvaluator({
        llmProvider: provider,
        telemetry: false,
      });

      const error = await evaluator.evaluate({ text: SAMPLE_TEXT }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AuthenticationError);
      expect(error).toMatchObject({ dependency: 'custom', model: label });
    }
  );
});

describe('model rejection advice follows the model source', () => {
  const notFound = () =>
    new APICallError({
      message: 'no such model',
      url: 'https://api.example.com/v1/chat',
      requestBodyValues: {},
      statusCode: 404,
      responseHeaders: {},
      responseBody: 'no such model',
    });

  const rejectingProvider = (): LLMProvider => ({
    label: 'openai:gpt-4o',
    generateStructured: vi.fn().mockRejectedValue(notFound()),
    generateText: vi.fn().mockRejectedValue(notFound()),
  });

  async function rejection(config: BaseEvaluatorConfig): Promise<ConfigurationError> {
    const evaluator = new GradeLevelAppropriatenessEvaluator({ ...config, telemetry: false });
    const error = await evaluator.evaluate({ text: SAMPLE_TEXT }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).retryable).toBe(false);
    return error as ConfigurationError;
  }

  it('says to upgrade when the bundled default is rejected', async () => {
    vi.spyOn(providers, 'createProvider').mockReturnValue(rejectingProvider());
    const error = await rejection({ googleApiKey: 'k' });
    expect(error.message).toContain('Upgrade the SDK to get the latest default model');
    expect(error.message).toContain('modelOverride');
    vi.restoreAllMocks();
  });

  it('says to check modelOverride when the override is rejected', async () => {
    vi.spyOn(providers, 'createProvider').mockReturnValue(rejectingProvider());
    const error = await rejection({
      openaiApiKey: 'k',
      modelOverride: { provider: Provider.OpenAI, model: 'gpt-typo' },
    });
    expect(error.message).toContain('Check the model ID in modelOverride.');
    expect(error.message).not.toContain('Upgrade');
    vi.restoreAllMocks();
  });

  it('says to check llmProvider when the injected provider is rejected', async () => {
    const error = await rejection({ llmProvider: rejectingProvider() });
    expect(error.message).toContain('Check the model your llmProvider is configured with.');
    expect(error.message).not.toContain('Upgrade');
  });
});
