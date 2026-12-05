import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MeaningComplexityEvaluator } from '../../../src/evaluators/text-complexity/ela-reading/meaning-complexity.js';
import type { LLMProvider } from '../../../src/providers/base.js';

// Mock providers
const createMockProvider = (config?: { type?: string; model?: string }): LLMProvider => ({
  label: config?.type && config?.model ? `${config.type}:${config.model}` : 'mock:model',
  generateStructured: vi.fn(),
  generateText: vi.fn(),
});

vi.mock('../../../src/providers/index.js', () => ({
  createProvider: vi.fn((config) => createMockProvider(config)),
}));

vi.mock('../../../src/telemetry/client.js', () => ({
  TelemetryClient: class MockTelemetryClient {
    send = vi.fn().mockResolvedValue(undefined);
  },
}));

const DETAILS = {
  detailed_summary: [
    {
      factor: 'Implied moral',
      description: 'The fox crossing alone hints at independence without naming it.',
      effect_on_complexity_dimension: 'Readers must infer the lesson from the ending.',
    },
  ],
  adjustment_and_scaffolding: [
    {
      scaffolding_need: 'Implied moral',
      suggestion: 'Ask students what the fox learned and how they know.',
    },
  ],
  recommended_use_cases: [
    {
      opportunity: 'Theme inference',
      suggestion: 'Pair with a fable that states its moral to compare.',
    },
  ],
};

const llmResponse = (data: Record<string, unknown>) => ({
  data,
  model: 'gemini-4-carbon',
  usage: { inputTokens: 250, outputTokens: 120 },
  latencyMs: 900,
});

describe('MeaningComplexityEvaluator - Constructor Validation', () => {
  it('should throw with specific message when Google API key is missing', () => {
    expect(() => new MeaningComplexityEvaluator({ googleApiKey: '' })).toThrow(
      `Missing required credential: googleApiKey. Required by ${MeaningComplexityEvaluator.metadata.name}.`
    );
  });
});

describe('MeaningComplexityEvaluator - Metadata', () => {
  it('should have correct metadata', () => {
    expect(MeaningComplexityEvaluator.metadata.id).toBe('text_complexity.ela_reading.meaning_complexity');
    expect(MeaningComplexityEvaluator.metadata.idHistory).toEqual([]);
    expect(MeaningComplexityEvaluator.metadata.defaultProviders).toEqual(['google']);
    expect(MeaningComplexityEvaluator.metadata.supportedGrades).toEqual(['4', '5']);
  });
});

describe('MeaningComplexityEvaluator - Evaluation Flow', () => {
  let evaluator: MeaningComplexityEvaluator;
  let mockProvider: LLMProvider;

  beforeEach(() => {
    vi.clearAllMocks();

    evaluator = new MeaningComplexityEvaluator({
      googleApiKey: 'test-google-key',
      telemetry: false,
    });

    // @ts-expect-error Accessing private property for testing
    mockProvider = evaluator.provider;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should map the response, call the provider once, and bind text, grade and fk_score at temperature 1', async () => {
    const testText = 'The fox waited by the river until the moon rose, and then it crossed alone.';
    vi.mocked(mockProvider.generateStructured).mockResolvedValue(
      llmResponse({
        complexity_score: 'moderately_complex',
        reasoning: 'One implied lesson sits under a literal story.',
        details: DETAILS,
      })
    );

    const result = await evaluator.evaluate({ text: testText, grade_level: '4' });

    expect(result.result.complexity_score).toBe('moderately_complex');
    expect(result.result.details).toEqual(DETAILS);
    expect(result.metadata.model).toBe('google:gemini-4-carbon');
    expect(result.metadata.tokenUsage.inputTokens).toBe(250);
    expect(result.metadata.tokenUsage.outputTokens).toBe(120);

    expect(mockProvider.generateStructured).toHaveBeenCalledTimes(1);
    const call = vi.mocked(mockProvider.generateStructured).mock.calls[0];
    expect(call[0].messages[1].content).toMatch(
      new RegExp(`^Analyze:\\nText: ${testText}\\nGrade: 4\\nFK Score: -?\\d+(\\.\\d+)?$`)
    );
    expect(call[0].schema).toBeDefined();
    expect(call[0].temperature).toBe(1);
  });

  it('should return more_context_needed verbatim', async () => {
    vi.mocked(mockProvider.generateStructured).mockResolvedValue(
      llmResponse({
        complexity_score: 'more_context_needed',
        reasoning: 'The excerpt is too short to judge its meaning.',
        details: { detailed_summary: [], adjustment_and_scaffolding: [], recommended_use_cases: [] },
      })
    );

    const result = await evaluator.evaluate({ text: 'She smiled.', grade_level: '5' });
    expect(result.result.complexity_score).toBe('more_context_needed');
  });

  it('should propagate LLM API errors', async () => {
    vi.mocked(mockProvider.generateStructured).mockRejectedValue(new Error('API timeout'));

    await expect(
      evaluator.evaluate({ text: 'The cat sat on the mat outside.', grade_level: '5' })
    ).rejects.toThrow('API timeout');
  });

  it.each([
    ['an empty text', { text: '', grade_level: '4' }],
    ['a grade below 4', { text: 'The cat sat.', grade_level: '3' }],
    ['a grade above 5', { text: 'The cat sat.', grade_level: '6' }],
  ])('should not call the provider for %s', async (_label, input) => {
    // @ts-expect-error grade_level outside the declared enum is the point of the test
    await expect(evaluator.evaluate(input)).rejects.toThrow();
    expect(mockProvider.generateStructured).not.toHaveBeenCalled();
  });
});
