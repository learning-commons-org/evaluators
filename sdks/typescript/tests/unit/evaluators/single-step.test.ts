import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { attachmentsOf, defineSingleStepEvaluator, requireStep, type SystemPrompts } from '../../../src/evaluators/single-step.js';
import { Provider } from '../../../src/evaluators/base.js';
import {
  EvaluatorError,
  InputValidationError,
  LLMOutputProcessingError,
} from '../../../src/errors.js';
import type { LLMProvider, LLMResponse } from '../../../src/providers/base.js';
import { runPreprocessingStep } from '../../../src/features/preprocessing.js';
import { createProvider } from '../../../src/providers/index.js';

const sent = vi.fn();
const created: Array<{ type: string; model: string; apiKey?: string }> = [];

vi.mock('../../../src/telemetry/client.js', () => ({
  TelemetryClient: class {
    send = sent;
  },
}));

vi.mock('../../../src/providers/index.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    createProvider: vi.fn((config: { type: string; model: string; apiKey?: string }) => {
      created.push(config);
      return {
        label: `${config.type}:${config.model}`,
        generateStructured: vi.fn().mockResolvedValue({
          data: { verdict: 'clear', reasoning: 'because' },
          model: config.model,
          usage: { inputTokens: 7, outputTokens: 3 },
          latencyMs: 12,
        }),
        generateText: vi.fn(),
      };
    }),
  };
});

/**
 * The factory carries the flow every single-step evaluator runs, so what it reads from a
 * contract is tested here directly rather than only through one evaluator's contract.
 */

const OUTPUT_SCHEMA = z.object({ verdict: z.string(), reasoning: z.string() });
type Output = z.infer<typeof OUTPUT_SCHEMA>;

const INPUT_SCHEMA = {
  properties: {
    text: { type: 'string', minLength: 1 },
    grade_level: { type: 'string', enum: ['3', '4', '5'] },
  },
  required: ['text', 'grade_level'],
} as const;

function contract(overrides: Record<string, unknown> = {}) {
  return {
    evaluator: {
      id: 'demo.area.thing',
      stable_id: '11111111-1111-1111-1111-111111111111',
      id_history: ['demo.area.old_thing'],
      name: 'Thing Evaluator',
      description: 'Demonstration contract.',
      // Deliberately wider than this contract's own grade enum, which is the only way to
      // tell which of the two the factory read. A real contract may not do this — the
      // conformance suite requires them to agree wherever both exist — but this one is
      // synthetic and never reaches that check.
      supported_grades: ['3', '4', '5', '6'],
    },
    steps: [
      {
        id: 'evaluate_thing',
        model: { provider: 'google', name: 'gemini-3-flash-preview' },
        generation: { temperature: 0.5 },
        prompt: { placeholders: { text: {}, grade_level: {}, fk_score: {} } },
        required_credentials: ['google_api_key'],
      },
    ],
    outcome: { score: 'verdict', reasoning: 'reasoning' },
    ...overrides,
  };
}

function define(overrides: Record<string, unknown> = {}) {
  return defineSingleStepEvaluator<{ text: string; grade_level: string }, Output>({
    // The synthetic contract is structurally what a real one is; the cast keeps the test
    // from restating every optional field the interface allows.
    contract: contract(overrides) as never,
    inputSchema: INPUT_SCHEMA as never,
    outputSchema: OUTPUT_SCHEMA,
    systemPrompt: 'system: {text} at {grade_level} with {fk_score}',
    userPrompt: 'user: {text} at {grade_level} with {fk_score}',
  });
}

/** Annotated, so a field the provider interface requires cannot be left out. */
const RESPONSE: LLMResponse<Output> = {
  data: { verdict: 'clear', reasoning: 'because' },
  model: 'gemini-3-flash-preview',
  usage: { inputTokens: 7, outputTokens: 3 },
  latencyMs: 12,
};

function fakeProvider(): LLMProvider {
  return {
    label: 'google:gemini-3-flash-preview',
    generateStructured: vi.fn().mockResolvedValue(RESPONSE),
    generateText: vi.fn(),
  };
}

const INPUT = { text: 'The cat sat on the mat.', grade_level: '4' };

// --- what the factory refuses to build ---

describe('defineSingleStepEvaluator rejects a contract it cannot run', () => {
  it('names the step it expected when the convention is not met', () => {
    expect(() => define({ steps: [{ id: 'not_the_convention', model: { provider: 'google', name: 'm' }, prompt: { placeholders: {} } }] })).toThrow(
      'evaluate_thing',
    );
  });

  it('names the evaluator whose contract is wrong', () => {
    expect(() => define({ steps: [{ id: 'wrong', model: { provider: 'google', name: 'm' }, prompt: { placeholders: {} } }] })).toThrow(
      'Thing Evaluator',
    );
  });

  it('rejects a provider the SDK has no adapter for, listing the ones it has', () => {
    expect(() =>
      define({ steps: [{ id: 'evaluate_thing', model: { provider: 'cohere', name: 'm' }, prompt: { placeholders: {} } }] }),
    ).toThrow(/Unsupported provider "cohere".*google/s);
  });
});

// --- what it reads from the contract ---

describe('defineSingleStepEvaluator reads its behaviour from the contract', () => {
  it('derives metadata rather than restating it', () => {
    const E = define();

    expect(E.metadata.id).toBe('demo.area.thing');
    expect(E.metadata.stableId).toBe('11111111-1111-1111-1111-111111111111');
    expect(E.metadata.idHistory).toEqual(['demo.area.old_thing']);
    expect(E.metadata.name).toBe('Thing Evaluator');
  });

  it('takes supported grades from the contract, not the grade input', () => {
    // The contract declares four grades and the input enum three, so this fails if the
    // factory goes back to deriving the field from the input schema.
    expect(define().metadata.supportedGrades).toEqual(['3', '4', '5', '6']);
  });

  it('takes the default provider from the declared step, not a hardcoded vendor', () => {
    expect(define().metadata.defaultProviders).toEqual([Provider.Google]);
  });

  it('requires the credentials the step declares', () => {
    expect(define().metadata.requiredCredentials).toEqual(['google_api_key']);
  });

  it('sends the temperature the step declares', async () => {
    const provider = fakeProvider();
    await new (define())({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

    expect(vi.mocked(provider.generateStructured).mock.calls[0][0].temperature).toBe(0.5);
  });

  describe('output cap', () => {
    const capStep = (cap: number) => ({
      steps: [
        {
          id: 'evaluate_thing',
          model: { provider: 'openai', name: 'gpt-5.5' },
          generation: { temperature: 0, max_output_tokens: cap },
          prompt: { placeholders: { text: {}, grade_level: {}, fk_score: {} } },
        },
      ],
    });
    /** The request the last built-in provider was sent. */
    const lastRequest = () => {
      const provider = vi.mocked(createProvider).mock.results.at(-1)!.value as LLMProvider;
      return vi.mocked(provider.generateStructured).mock.calls[0][0];
    };

    it('sends the cap the step declares to its own model, as maxTokens', async () => {
      await new (define(capStep(4096)))({ openaiApiKey: 'k', telemetry: false }).evaluate(INPUT);

      expect(lastRequest().maxTokens).toBe(4096);
    });

    it('leaves the key off when the step declares none', async () => {
      await new (define())({ googleApiKey: 'k', telemetry: false }).evaluate(INPUT);

      expect(lastRequest()).not.toHaveProperty('maxTokens');
    });

    it('drops it under modelOverride', async () => {
      const evaluator = new (define(capStep(4096)))({
        anthropicApiKey: 'k',
        telemetry: false,
        modelOverride: { provider: Provider.Anthropic, model: 'claude-opus-5-5' },
      });
      await evaluator.evaluate(INPUT);

      expect(lastRequest()).not.toHaveProperty('maxTokens');
    });

    it('does not hand it to an injected llmProvider', async () => {
      const provider = fakeProvider();
      await new (define(capStep(4096)))({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

      expect(vi.mocked(provider.generateStructured).mock.calls[0][0]).not.toHaveProperty('maxTokens');
    });
  });

  describe('reasoning effort', () => {
    const effortStep = (effort: string) => ({
      steps: [
        {
          id: 'evaluate_thing',
          model: { provider: 'openai', name: 'gpt-5.5' },
          generation: { temperature: null, reasoning_effort: effort },
          prompt: { placeholders: { text: {}, grade_level: {}, fk_score: {} } },
        },
      ],
    });
    /** The request the last built-in provider was sent. */
    const lastRequest = () => {
      const provider = vi.mocked(createProvider).mock.results.at(-1)!.value as LLMProvider;
      return vi.mocked(provider.generateStructured).mock.calls[0][0];
    };

    it('sends the reasoning effort the step declares to its own model', async () => {
      await new (define(effortStep('none')))({ openaiApiKey: 'k', telemetry: false }).evaluate(INPUT);

      expect(lastRequest().reasoningEffort).toBe('none');
    });

    it('leaves the key off when the step declares none', async () => {
      await new (define())({ googleApiKey: 'k', telemetry: false }).evaluate(INPUT);

      expect(lastRequest()).not.toHaveProperty('reasoningEffort');
    });

    it('drops it under modelOverride', async () => {
      const evaluator = new (define(effortStep('high')))({
        anthropicApiKey: 'k',
        telemetry: false,
        modelOverride: { provider: Provider.Anthropic, model: 'claude-opus-5-5' },
      });
      await evaluator.evaluate(INPUT);

      expect(lastRequest()).not.toHaveProperty('reasoningEffort');
    });

    it('does not hand it to an injected llmProvider', async () => {
      const provider = fakeProvider();
      await new (define(effortStep('none')))({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

      expect(vi.mocked(provider.generateStructured).mock.calls[0][0]).not.toHaveProperty('reasoningEffort');
    });
  });

  it('renders an integer input as its decimal text', async () => {
    const provider = fakeProvider();
    const E = defineSingleStepEvaluator<{ text: string; source_count: number }, Output>({
      contract: contract({
        steps: [
          {
            id: 'evaluate_thing',
            model: { provider: 'google', name: 'm' },
            prompt: { placeholders: { text: {}, source_count: {} } },
          },
        ],
      }) as never,
      inputSchema: {
        properties: {
          text: { type: 'string', minLength: 1 },
          source_count: { type: 'integer', minimum: 1 },
        },
        required: ['text', 'source_count'],
      },
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'sources: {source_count}',
    });

    await new E({ llmProvider: provider, telemetry: false }).evaluate({
      text: 'An essay.',
      source_count: 2,
    });

    const messages = vi.mocked(provider.generateStructured).mock.calls[0][0].messages;
    expect(messages[1].content).toBe('sources: 2');
  });

  it('omits an optional top-level null instead of binding the word null', async () => {
    const provider = fakeProvider();
    // The shape the generator emits for a property left out of `required`: a type alias,
    // not an interface, which is what `export type ExampleInput = { ... }` is.
    type ExampleInput = {
      text: string;
      figure_labels?: string | null;
    };
    const E = defineSingleStepEvaluator<ExampleInput, Output>({
      contract: contract({
        steps: [
          {
            id: 'evaluate_thing',
            model: { provider: 'google', name: 'm' },
            prompt: { placeholders: { text: {}, figure_labels: {} } },
          },
        ],
      }) as never,
      inputSchema: {
        properties: {
          text: { type: 'string', minLength: 1 },
          figure_labels: { type: 'string', minLength: 1 },
        },
        required: ['text'],
      },
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: '{text}|{figure_labels}',
    });

    await new E({ llmProvider: provider, telemetry: false }).evaluate({
      text: 'A passage.',
      figure_labels: null,
    });

    const messages = vi.mocked(provider.generateStructured).mock.calls[0][0].messages;
    expect(messages[1].content).toBe('A passage.|{figure_labels}');
  });

  it('fills {sources} from input.source_passages and counts the list', async () => {
    const provider = fakeProvider();
    const first = { title: 'A Car-Free Downtown', text: 'Air quality improved.' };
    const second = {
      title: 'The Cost of Going Car-Free',
      author: 'City staff',
      text: 'Deliveries can be harmed.',
    };
    const byAuthor = { author: 'A parent', text: 'Our street got quieter.' };
    const untitled = { text: 'Shops reported fewer customers.' };
    const schema = {
      properties: {
        source_passages: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/$defs/SourcePassage' },
        },
      },
      required: ['source_passages'],
      $defs: {
        SourcePassage: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: {
            title: { type: 'string', minLength: 1 },
            author: { type: 'string', minLength: 1 },
            text: { type: 'string', minLength: 1 },
          },
        },
      },
    };
    const E = defineSingleStepEvaluator<{ source_passages: Record<string, unknown>[] }, Output>({
      contract: contract({
        preprocessing: [
          {
            id: 'count_source_passages',
            input: 'source_passages',
            output: 'source_count',
            implementation: { typescript: { library: 'builtins', function: 'length' } },
          },
        ],
        steps: [
          {
            id: 'evaluate_thing',
            model: { provider: 'google', name: 'm' },
            prompt: {
              placeholders: {
                sources: { source: 'input.source_passages' },
                source_count: { source: 'preprocessing.source_count' },
              },
            },
          },
        ],
      }) as never,
      inputSchema: schema,
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'count: {source_count}\n{sources}',
    });

    const evaluate = (passages: Record<string, unknown>[]) =>
      new E({ llmProvider: provider, telemetry: false }).evaluate({ source_passages: passages });

    // Title and author, title only, author only, neither: the same four passages and the
    // same expected text as the Python test, which is the cross-SDK guarantee.
    await evaluate([second, first, byAuthor, untitled]);
    const rendered = vi.mocked(provider.generateStructured).mock.calls[0][0].messages[1].content;
    expect(rendered).toBe(
      'count: 4\n' +
        '### Source 1: The Cost of Going Car-Free — by City staff\n\n' +
        'Deliveries can be harmed.\n\n' +
        '### Source 2: A Car-Free Downtown\n\n' +
        'Air quality improved.\n\n' +
        '### Source 3 — by A parent\n\n' +
        'Our street got quieter.\n\n' +
        '### Source 4\n\n' +
        'Shops reported fewer customers.',
    );

    await evaluate([first, second]);
    const swapped = vi.mocked(provider.generateStructured).mock.calls[1][0].messages[1].content;
    expect(swapped).toContain('count: 2');
    expect(swapped).toContain('### Source 1: A Car-Free Downtown');
    expect(swapped).toContain('### Source 2: The Cost of Going Car-Free — by City staff');
    expect(swapped.indexOf('Source 1')).toBeLessThan(swapped.indexOf('Source 2'));
  });

  it('binds an array that is not a source passage as JSON, without null keys', async () => {
    const provider = fakeProvider();
    // An interface, as the generator emits, rather than a Record.
    interface Note {
      label?: string | null;
      text: string;
    }
    const notes: Note[] = [
      { label: null, text: 'A note.' },
      { label: 'B', text: 'Another note.' },
    ];
    const E = defineSingleStepEvaluator<{ notes: Note[] }, Output>({
      contract: contract({
        steps: [
          {
            id: 'evaluate_thing',
            model: { provider: 'google', name: 'm' },
            prompt: { placeholders: { notes: { source: 'input.notes' } } },
          },
        ],
      }) as never,
      inputSchema: {
        properties: {
          notes: { type: 'array', minItems: 1, items: { $ref: '#/$defs/Note' } },
        },
        required: ['notes'],
        $defs: {
          Note: {
            type: 'object',
            additionalProperties: false,
            required: ['text'],
            properties: {
              label: { type: 'string', minLength: 1 },
              text: { type: 'string', minLength: 1 },
            },
          },
        },
      },
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: '{notes}',
    });

    await new E({ llmProvider: provider, telemetry: false }).evaluate({ notes });

    const messages = vi.mocked(provider.generateStructured).mock.calls[0][0].messages;
    expect(messages[1].content).toBe('[{"text":"A note."},{"label":"B","text":"Another note."}]');
  });

  it('sends no temperature when the step declares none', async () => {
    const provider = fakeProvider();
    const E = define({
      steps: [{ id: 'evaluate_thing', model: { provider: 'google', name: 'm' }, prompt: { placeholders: {} } }],
    });
    await new E({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

    expect(vi.mocked(provider.generateStructured).mock.calls[0][0].temperature).toBeUndefined();
  });

  it('runs each declared preprocessing step and passes it under its own id', async () => {
    const provider = fakeProvider();
    const E = define({
      preprocessing: [
        {
          id: 'fk_score',
          implementation: {
            typescript: {
              library: 'text-readability',
              function: 'fleschKincaidGrade',
              post_transform: { type: 'round', precision: 2 },
            },
          },
        },
      ],
    });

    await new E({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

    const messages = vi.mocked(provider.generateStructured).mock.calls[0][0].messages;
    const expected = String(
      runPreprocessingStep(INPUT.text, {
        library: 'text-readability',
        function: 'fleschKincaidGrade',
        post_transform: { type: 'round', precision: 2 },
      }),
    );

    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    // Both templates carry the placeholder, so both must be rendered.
    expect(messages[0].content).toContain(expected);
    expect(messages[1].content).toContain(expected);
    expect(messages[1].content).not.toContain('{fk_score}');
    // The declared inputs are substituted too, not only the preprocessed one.
    expect(messages[1].content).toContain(INPUT.text);
    expect(messages[1].content).toContain(INPUT.grade_level);
  });

  it('refuses a preprocessing library it has no adapter for', async () => {
    const E = define({
      preprocessing: [
        { id: 'x', implementation: { typescript: { library: 'not-installed', function: 'f' } } },
      ],
    });

    await expect(
      new E({ llmProvider: fakeProvider(), telemetry: false }).evaluate(INPUT),
    ).rejects.toThrow(/Unsupported preprocessing library "not-installed"/);
  });
});

// --- the envelope ---

describe('defineSingleStepEvaluator picks a system prompt variant by an input value', () => {
  const GRADES = { '3': 'grade 3', '4': 'grade 4', '5': 'grade 5' };
  const variantSteps = (input = 'grade_level', keys: readonly string[] = Object.keys(GRADES)) => [
    {
      ...contract().steps[0],
      prompt: {
        messages: [
          { role: 'system', variants: { input, files: Object.fromEntries(keys.map((k) => [k, { source_path: `system_${k}.txt` }])) } },
          { role: 'user', source_path: 'user.txt' },
        ],
        placeholders: { text: {}, grade_level: {}, fk_score: {} },
      },
    },
  ];
  const defineWith = (
    prompts: { systemPrompt: string } | { systemPrompts: Record<string, string> },
    steps: unknown = variantSteps(),
    inputSchema: unknown = INPUT_SCHEMA,
  ) =>
    defineSingleStepEvaluator<{ text: string; grade_level: string }, Output>({
      contract: contract({ steps }) as never,
      inputSchema: inputSchema as never,
      outputSchema: OUTPUT_SCHEMA,
      userPrompt: 'user: {text}',
      ...prompts,
    } as never);

  it('sends the variant for the caller value', async () => {
    const provider = fakeProvider();
    const evaluator = new (defineWith({ systemPrompts: GRADES }))({ llmProvider: provider, telemetry: false });
    await evaluator.evaluate({ ...INPUT, grade_level: '3' });
    await evaluator.evaluate({ ...INPUT, grade_level: '5' });

    const sent = vi.mocked(provider.generateStructured).mock.calls.map(([request]) => request.messages[0]);
    expect(sent).toEqual([
      { role: 'system', content: 'grade 3' },
      { role: 'system', content: 'grade 5' },
    ]);
  });

  it('types systemPrompt and systemPrompts as exclusive', () => {
    // @ts-expect-error -- a definition passes one or the other
    const both: SystemPrompts = { systemPrompt: 'system', systemPrompts: GRADES };
    expect(both).toBeDefined();
  });

  it('refuses systemPrompts that miss or add a variant', () => {
    for (const systemPrompts of [{ '3': 'a', '4': 'b' }, { ...GRADES, '6': 'd' }]) {
      expect(() => defineWith({ systemPrompts })).toThrow('pass `systemPrompts` keyed by ["3","4","5"]');
    }
  });

  it('refuses a single systemPrompt for a contract with variants, and the reverse', () => {
    expect(() => defineWith({ systemPrompt: 'system' })).toThrow('pass `systemPrompts`');
    expect(() => defineWith({ systemPrompts: GRADES }, contract().steps)).toThrow('pass `systemPrompt`');
  });

  it('refuses a variant text that is not the file the contract names for its key', () => {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const steps = variantSteps();
    const files = steps[0].prompt.messages[0].variants!.files as Record<string, { source_path: string; sha256?: string }>;
    for (const [key, text] of Object.entries(GRADES)) files[key].sha256 = sha(text);

    expect(() => defineWith({ systemPrompts: GRADES }, steps)).not.toThrow();
    expect(() => defineWith({ systemPrompts: { ...GRADES, '3': GRADES['5'], '5': GRADES['3'] } }, steps)).toThrow(
      '`systemPrompts.3` is not the text of system_3.txt',
    );
  });

  it('refuses a single systemPrompt that is not the file the contract names', () => {
    const steps = [
      {
        ...contract().steps[0],
        prompt: {
          messages: [{ role: 'system', source_path: 'system.txt', sha256: createHash('sha256').update('system').digest('hex') }],
          placeholders: {},
        },
      },
    ];
    expect(() => defineWith({ systemPrompt: 'system' }, steps)).not.toThrow();
    expect(() => defineWith({ systemPrompt: 'another' }, steps)).toThrow('`systemPrompt` is not the text of system.txt');
  });

  it('refuses variants that differ from the input enum', () => {
    expect(() => defineWith({ systemPrompts: { '3': 'a', '4': 'b' } }, variantSteps('grade_level', ['3', '4']))).toThrow(
      'has system prompt variants ["3","4"], but "grade_level" accepts ["3","4","5"]',
    );
  });

  it('refuses a variant input that is not required with an enum', () => {
    const optional = { ...INPUT_SCHEMA, required: ['text'] };
    expect(() => defineWith({ systemPrompts: GRADES }, variantSteps(), optional)).toThrow('not a required input with an enum');
    expect(() => defineWith({ systemPrompts: GRADES }, variantSteps('text'))).toThrow('not a required input with an enum');
  });
});

describe('defineSingleStepEvaluator returns the result envelope', () => {
  it('reports the evaluator, payload, model and token usage', async () => {
    const provider = fakeProvider();
    const result = await new (define())({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

    expect(result.evaluator).toBe('demo.area.thing');
    expect(result.result).toEqual({ verdict: 'clear', reasoning: 'because' });
    expect(result.metadata.model).toBe('google:gemini-3-flash-preview');
    expect(result.metadata.tokenUsage).toEqual({ inputTokens: 7, outputTokens: 3 });
    expect(result.metadata.processingTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('validates inputs against the schema before calling the model', async () => {
    const provider = fakeProvider();

    await expect(
      new (define())({ llmProvider: provider, telemetry: false }).evaluate({
        text: '',
        grade_level: '4',
      }),
    ).rejects.toThrow(InputValidationError);
    expect(provider.generateStructured).not.toHaveBeenCalled();
  });

  it('rejects a grade the schema does not declare', async () => {
    await expect(
      new (define())({ llmProvider: fakeProvider(), telemetry: false }).evaluate({
        text: 'ok',
        grade_level: '9',
      }),
    ).rejects.toThrow(InputValidationError);
  });

  it('rejects an unknown input field', async () => {
    await expect(
      new (define())({ llmProvider: fakeProvider(), telemetry: false }).evaluate({
        text: 'ok',
        grade_level: '4',
        extra: 'no',
      } as never),
    ).rejects.toThrow(InputValidationError);
  });
});

// --- errors ---

describe('defineSingleStepEvaluator error handling', () => {
  it('passes an evaluator error through untouched', async () => {
    const provider = fakeProvider();
    const raised = new LLMOutputProcessingError('schema mismatch');
    vi.mocked(provider.generateStructured).mockRejectedValue(raised);

    await expect(
      new (define())({ llmProvider: provider, telemetry: false }).evaluate(INPUT),
    ).rejects.toBe(raised);
  });

  it('wraps a provider failure that is not already an evaluator error', async () => {
    const provider = fakeProvider();
    vi.mocked(provider.generateStructured).mockRejectedValue(new Error('socket hang up'));

    // A raw Error also has name 'Error', so assert the class the SDK is required to
    // surface — otherwise "rethrow everything untouched" passes this test.
    await expect(
      new (define())({ llmProvider: provider, telemetry: false }).evaluate(INPUT),
    ).rejects.toBeInstanceOf(EvaluatorError);
  });
});

// --- the paths llmProvider injection bypasses ---

describe('defineSingleStepEvaluator picks the key for the declared vendor', () => {
  // Every evaluator used to name `config.googleApiKey` itself. The vendor now comes from
  // the contract, so the key has to be selected from it too, and nothing else covers that.
  beforeEach(() => {
    created.length = 0;
    sent.mockClear();
    sent.mockResolvedValue(undefined);
  });

  it('hands a Google step the Google key', () => {
    new (define())({ googleApiKey: 'g-key', openaiApiKey: 'o-key', telemetry: false });

    expect(created[0]).toMatchObject({ type: 'google', apiKey: 'g-key' });
  });

  it('hands an OpenAI step the OpenAI key', () => {
    const E = define({
      steps: [
        {
          id: 'evaluate_thing',
          model: { provider: 'openai', name: 'gpt-4.1' },
          prompt: { placeholders: {} },
          required_credentials: ['openai_api_key'],
        },
      ],
    });
    new E({ googleApiKey: 'g-key', openaiApiKey: 'o-key', telemetry: false });

    expect(created[0]).toMatchObject({ type: 'openai', apiKey: 'o-key' });
  });

  it('constructs the model the step declares', () => {
    new (define())({ googleApiKey: 'g-key', telemetry: false });

    expect(created[0].model).toBe('gemini-3-flash-preview');
  });
});

describe('defineSingleStepEvaluator telemetry', () => {
  beforeEach(() => {
    created.length = 0;
    sent.mockClear();
    sent.mockResolvedValue(undefined);
  });

  it('reports a success with its token usage and stage', async () => {
    await new (define())({ googleApiKey: 'k' }).evaluate(INPUT);

    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0][0]).toMatchObject({
      status: 'success',
      token_usage: { input_tokens: 7, output_tokens: 3 },
    });
  });

  it('names the step in stage_details so a multi-step successor stays comparable', async () => {
    await new (define())({ googleApiKey: 'k' }).evaluate(INPUT);

    const event = sent.mock.calls[0][0] as { metadata?: { stage_details?: Array<{ stage: string }> } };
    expect(event.metadata?.stage_details?.[0]?.stage).toBe('evaluate_thing');
  });

  it('reports a validation failure as an error event, not silence', async () => {
    // §4: validation runs inside the error-handling boundary.
    await expect(
      new (define())({ googleApiKey: 'k' }).evaluate({ text: '', grade_level: '4' }),
    ).rejects.toThrow(InputValidationError);

    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0][0]).toMatchObject({
      status: 'error',
      error_code: 'InputValidationError',
    });
  });
});

// --- observability must not break the evaluation ---

describe('defineSingleStepEvaluator survives its own reporting failing', () => {
  beforeEach(() => {
    created.length = 0;
    sent.mockClear();
  });

  it('returns the result when telemetry cannot be sent', async () => {
    // Telemetry is fire-and-forget; a collector being down is not the caller's problem.
    sent.mockRejectedValue(new Error('collector unreachable'));

    const result = await new (define())({ googleApiKey: 'k' }).evaluate(INPUT);

    expect(result.result).toEqual({ verdict: 'clear', reasoning: 'because' });
  });

  it('propagates the original failure when error telemetry cannot be sent', async () => {
    sent.mockRejectedValue(new Error('collector unreachable'));

    // The caller must see the validation error, not the telemetry one.
    await expect(
      new (define())({ googleApiKey: 'k' }).evaluate({ text: '', grade_level: '4' }),
    ).rejects.toThrow(InputValidationError);
  });

  it('reports the tokens already spent when a failure follows a completed step', async () => {
    // The only way past the model call and into the catch: a caller-supplied logger that
    // throws. Contrived, but it is what makes the token aggregation in the catch reachable
    // — and a caller that loses spend data on failure would have a real complaint.
    sent.mockResolvedValue(undefined);
    const logger = {
      debug: vi.fn(),
      info: vi.fn((message: string) => {
        if (message.includes('completed successfully')) throw new Error('logger blew up');
      }),
      warn: vi.fn(),
      error: vi.fn(),
    };

    await expect(new (define())({ googleApiKey: 'k', logger }).evaluate(INPUT)).rejects.toThrow();

    // Success telemetry is sent before the completion log, so this evaluation reports
    // twice — a success then an error. Pre-existing ordering, noted rather than changed.
    const events = sent.mock.calls.map(([e]) => e as { status: string; token_usage?: unknown });
    expect(events.map((e) => e.status)).toEqual(['success', 'error']);
    expect(events[1].token_usage).toEqual({ input_tokens: 7, output_tokens: 3 });
  });
});

// --- the shared step lookup ---

describe('requireStep', () => {
  // Both the factory and Sentence Structure resolve steps through this, so a missing step
  // has to fail the same way for either.
  const steps = [{ id: 'first' }, { id: 'second' }];

  it('returns the step declared under the id', () => {
    expect(requireStep(steps, 'second', 'Thing Evaluator')).toBe(steps[1]);
  });

  it('names the step it wanted and the evaluator whose contract lacks it', () => {
    expect(() => requireStep(steps, 'third', 'Thing Evaluator')).toThrow(
      'Step "third" not found in Thing Evaluator config.json',
    );
  });
});

// --- attachments ---

const X_IMAGE = {
  formats: ['image/png', 'image/jpeg', 'image/webp'],
  detect: 'signature',
  min_bytes: 64,
  max_bytes: 5242880,
  min_edge: 16,
  max_edge: 2560,
};

const IMAGE_INPUT_SCHEMA = {
  properties: {
    figures: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', minLength: 1, 'x-image': X_IMAGE } },
    text: { type: 'string', minLength: 1 },
  },
  required: ['figures', 'text'],
};

const imageStep = (attachments: unknown) => ({
  id: 'evaluate_thing',
  model: { provider: 'google', name: 'gemini-3-flash-preview' },
  prompt: { placeholders: { text: {} } },
  attachments,
});

describe('attachmentsOf refuses a declaration it cannot honour', () => {
  const withBounds = (xImage: unknown) => ({
    properties: { figures: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', 'x-image': xImage } } },
    required: ['figures'],
  });
  const declare = (attachments: unknown, schema: unknown) =>
    () => attachmentsOf(imageStep(attachments) as never, schema as never, 'Thing Evaluator');

  it('accepts a complete declaration', () => {
    expect(declare([{ input: 'figures', kind: 'image', position: 'before_text' }], withBounds(X_IMAGE))()).toEqual([
      { input: 'figures', position: 'before_text', kind: 'image', bounds: X_IMAGE },
    ]);
  });

  it('refuses a kind other than image', () => {
    expect(declare([{ input: 'figures', kind: 'document' }], withBounds(X_IMAGE))).toThrow(/kind "document" is not supported/);
  });

  it('refuses a position it cannot place, and a declaration with none', () => {
    expect(declare([{ input: 'figures', kind: 'image', position: 'inline' }], withBounds(X_IMAGE))).toThrow(
      /position "inline" is not supported; expected before_text or after_text/,
    );
    expect(declare([{ input: 'figures', kind: 'image' }], withBounds(X_IMAGE))).toThrow(/position "undefined" is not supported/);
  });

  it('refuses an attached input with no x-image on its items', () => {
    expect(declare([{ input: 'figures', kind: 'image', position: 'before_text' }], withBounds(undefined))).toThrow(/need an `x-image` block/);
  });

  it('refuses a bound that is missing or misspelled, which would otherwise pass silently', () => {
    const noMinEdge: Record<string, unknown> = { ...X_IMAGE };
    delete noMinEdge.min_edge;
    expect(declare([{ input: 'figures', kind: 'image', position: 'before_text' }], withBounds(noMinEdge))).toThrow(/`x-image.min_edge` must be a number/);
    expect(declare([{ input: 'figures', kind: 'image', position: 'before_text' }], withBounds({ ...X_IMAGE, detect: 'extension' }))).toThrow(/must be "signature"/);
  });

  it('refuses an unsupported or empty format list and inverted bounds', () => {
    const one = [{ input: 'figures', kind: 'image', position: 'before_text' }];
    expect(declare(one, withBounds({ ...X_IMAGE, formats: ['png'] }))).toThrow(/`x-image.formats` must be/);
    expect(declare(one, withBounds({ ...X_IMAGE, formats: [] }))).toThrow(/`x-image.formats` must be/);
    expect(declare(one, withBounds({ ...X_IMAGE, min_edge: 3000 }))).toThrow(/min_edge` exceeds `max_edge/);
    expect(declare(one, withBounds({ ...X_IMAGE, min_bytes: 9e9 }))).toThrow(/min_bytes` exceeds `max_bytes/);
  });

  it('refuses an attached input that could be omitted: not an array, not required, or minItems below 1', () => {
    const one = [{ input: 'figures', kind: 'image', position: 'before_text' }];
    const schema = (patch: (s: ReturnType<typeof withBounds>) => void) => {
      const s = withBounds(X_IMAGE);
      patch(s);
      return s;
    };
    expect(declare(one, schema((s) => { (s.properties.figures as { type: string }).type = 'string'; }))).toThrow(/must be an array input/);
    expect(declare(one, schema((s) => { s.required = []; }))).toThrow(/must be listed in `required`/);
    expect(declare(one, schema((s) => { s.properties.figures.minItems = 0; }))).toThrow(/`minItems` of at least 1/);
  });

  it('refuses an unbounded or inverted item count, and items that are not file paths', () => {
    const one = [{ input: 'figures', kind: 'image', position: 'before_text' }];
    const schema = (patch: (figures: Record<string, unknown>) => void) => {
      const s = withBounds(X_IMAGE);
      patch(s.properties.figures as Record<string, unknown>);
      return s;
    };
    expect(declare(one, schema((f) => { delete f.maxItems; }))).toThrow(/`maxItems` of at least `minItems`/);
    expect(declare(one, schema((f) => { f.minItems = 2; f.maxItems = 1; }))).toThrow(/`maxItems` of at least `minItems`/);
    expect(declare(one, schema((f) => { (f.items as Record<string, unknown>).type = 'number'; }))).toThrow(/items must be strings/);
  });

  it('fails when the evaluator is defined, not when it is first called', () => {
    expect(() =>
      defineSingleStepEvaluator({
        contract: contract({ steps: [imageStep([{ input: 'figures', kind: 'image', position: 'before_text' }])] }) as never,
        inputSchema: { properties: { figures: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string' } } }, required: ['figures'] } as never,
        outputSchema: OUTPUT_SCHEMA,
        systemPrompt: 'system',
        userPrompt: 'user',
      }),
    ).toThrow(/need an `x-image` block/);
  });
});

describe('defineSingleStepEvaluator attaches several images in array order', () => {
  const dir = join(process.cwd(), 'tests/fixtures/images');

  /** Real images in three formats, so each attachment is distinct and the order is observable. */
  const fixture = (name: string) => {
    const path = join(dir, name);
    return { path, bytes: new Uint8Array(readFileSync(path)) };
  };

  it('loads every path, in order, and keeps them out of the prompt text', async () => {
    const E = defineSingleStepEvaluator<{ figures: string[]; text: string }, Output>({
      contract: contract({ steps: [imageStep([{ input: 'figures', kind: 'image', position: 'before_text' }])] }) as never,
      inputSchema: IMAGE_INPUT_SCHEMA as never,
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'user: {text}',
    });
    const provider = { ...fakeProvider(), supportsAttachments: true };
    const evaluator = new E({ llmProvider: provider, telemetry: false });

    const a = fixture('512x256.png');
    const b = fixture('512x256.jpg');
    const c = fixture('512x256.webp');
    await evaluator.evaluate({ figures: [a.path, b.path, c.path], text: 'Three figures.' });

    const call = vi.mocked(provider.generateStructured).mock.calls[0][0];
    expect(call.attachments?.map((p) => p.data)).toEqual([a.bytes, b.bytes, c.bytes]);
    expect(call.messages[1].content).toBe('user: Three figures.');
    expect(call.messages[1].content).not.toContain(dir);
  });
});

describe('defineSingleStepEvaluator with model-only fields', () => {
  const RESPONSE_SCHEMA = OUTPUT_SCHEMA.extend({ working: z.string() });
  const defineWithResponse = (outputSchema: z.ZodType<Output> = OUTPUT_SCHEMA) =>
    defineSingleStepEvaluator<{ text: string; grade_level: string }, Output>({
      contract: contract() as never,
      inputSchema: INPUT_SCHEMA as never,
      outputSchema,
      responseSchema: RESPONSE_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'user: {text}',
    });

  it('asks the model for the response schema and returns only the output fields', async () => {
    const provider = fakeProvider();
    vi.mocked(provider.generateStructured).mockResolvedValue({ ...RESPONSE, data: { ...RESPONSE.data, working: 'notes' } });
    const result = await new (defineWithResponse())({ llmProvider: provider, telemetry: false }).evaluate(INPUT);

    expect(vi.mocked(provider.generateStructured).mock.calls[0][0].schema).toBe(RESPONSE_SCHEMA);
    expect(result.result).toEqual({ verdict: 'clear', reasoning: 'because' });
  });

  it('refuses a non-object output schema, which it could not strip the response to', () => {
    expect(() => defineWithResponse(z.any() as never)).toThrow(/needs an object outputSchema/);
  });
});

describe('defineSingleStepEvaluator with prepareInputs', () => {
  type In = { text: string; grade_level: string };
  const definePrepared = (prepareInputs: (i: In) => In) =>
    defineSingleStepEvaluator<In, Output>({
      contract: contract() as never,
      inputSchema: INPUT_SCHEMA as never,
      outputSchema: OUTPUT_SCHEMA,
      prepareInputs,
      systemPrompt: 'system',
      userPrompt: 'user: {text}',
    });

  it('renders what it returns, and runs only on inputs that passed validation', async () => {
    const provider = fakeProvider();
    const prepare = vi.fn((i: In) => ({ ...i, text: i.text.toUpperCase() }));
    const E = definePrepared(prepare);

    await expect(new E({ llmProvider: provider, telemetry: false }).evaluate({ ...INPUT, grade_level: '9' })).rejects.toThrow(
      InputValidationError,
    );
    expect(prepare).not.toHaveBeenCalled();

    await new E({ llmProvider: provider, telemetry: false }).evaluate(INPUT);
    expect(vi.mocked(provider.generateStructured).mock.calls[0][0].messages[1].content).toBe('user: THE CAT SAT ON THE MAT.');
  });

  it('reports what it throws as an evaluation failure, before any model call', async () => {
    sent.mockClear();
    const provider = fakeProvider();
    const E = definePrepared(() => {
      throw new InputValidationError('bad labels');
    });

    await expect(new E({ llmProvider: provider }).evaluate(INPUT)).rejects.toThrow('bad labels');
    expect(provider.generateStructured).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' })));
  });
});

describe('defineSingleStepEvaluator tags each image with its declared position', () => {
  it.each(['before_text', 'after_text'] as const)('%s', async (position) => {
    const E = defineSingleStepEvaluator<{ figures: string[]; text: string }, Output>({
      contract: contract({ steps: [imageStep([{ input: 'figures', kind: 'image', position }])] }) as never,
      inputSchema: IMAGE_INPUT_SCHEMA as never,
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'user: {text}',
    });
    const provider = { ...fakeProvider(), supportsAttachments: true };
    await new E({ llmProvider: provider, telemetry: false }).evaluate({
      figures: [join(process.cwd(), 'tests/fixtures/images/512x256.png')],
      text: 'One figure.',
    });

    expect(vi.mocked(provider.generateStructured).mock.calls[0][0].attachments?.map((a) => a.position)).toEqual([position]);
  });
});

const X_PDF = {
  formats: ['application/pdf'],
  detect: 'signature',
  min_bytes: 64,
  max_bytes: 1048576,
  min_pages: 1,
  max_pages: 3,
};

/** A PDF or images, never both: a `oneOf` over two attached inputs. */
const EITHER_INPUT_SCHEMA = {
  properties: {
    resource_pdf_paths: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'string', minLength: 1, 'x-pdf': X_PDF } },
    image_paths: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', minLength: 1, 'x-image': X_IMAGE } },
    text: { type: 'string', minLength: 1 },
  },
  required: ['text'],
  oneOf: [{ required: ['resource_pdf_paths'] }, { required: ['image_paths'] }],
};
const ATTACH_EITHER = [
  { input: 'resource_pdf_paths', kind: 'pdf', position: 'before_text' },
  { input: 'image_paths', kind: 'image', position: 'before_text' },
];

describe('attachmentsOf with PDFs and either-or inputs', () => {
  const pdfOnly = (xPdf: unknown, required = ['docs']) => ({
    properties: { docs: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'string', 'x-pdf': xPdf } } },
    required,
  });
  const declare = (attachments: unknown, schema: unknown) =>
    () => attachmentsOf(imageStep(attachments) as never, schema as never, 'Thing Evaluator');
  const one = [{ input: 'docs', kind: 'pdf', position: 'after_text' }];

  it('accepts a complete PDF declaration', () => {
    expect(declare(one, pdfOnly(X_PDF))()).toEqual([{ input: 'docs', position: 'after_text', kind: 'pdf', bounds: X_PDF }]);
  });

  it('accepts each alternative of a root oneOf, though neither is required', () => {
    expect(declare(ATTACH_EITHER, EITHER_INPUT_SCHEMA)().map((a) => [a.input, a.kind])).toEqual([
      ['resource_pdf_paths', 'pdf'],
      ['image_paths', 'image'],
    ]);
  });

  it('refuses an optional attached input that is not a oneOf alternative', () => {
    expect(declare(one, pdfOnly(X_PDF, []))).toThrow(/must be listed in `required`, or be an alternative of the input schema's root `oneOf`/);
    expect(declare(one, { ...pdfOnly(X_PDF, []), oneOf: [{ required: ['docs', 'other'] }] })).toThrow(/must be listed in `required`/);
  });

  it("refuses a PDF input whose items carry no x-pdf, even with an image's bounds", () => {
    expect(declare(one, pdfOnly(undefined))).toThrow(/need an `x-pdf` block/);
    const imageBounds = { properties: { docs: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'string', 'x-image': X_IMAGE } } }, required: ['docs'] };
    expect(declare(one, imageBounds)).toThrow(/need an `x-pdf` block/);
  });

  it('refuses a missing or misspelled PDF bound, a non-PDF format, and inverted bounds', () => {
    const noMaxPages: Record<string, unknown> = { ...X_PDF };
    delete noMaxPages.max_pages;
    expect(declare(one, pdfOnly(noMaxPages))).toThrow(/`x-pdf.max_pages` must be a number/);
    expect(declare(one, pdfOnly({ ...X_PDF, formats: ['image/png'] }))).toThrow(/`x-pdf.formats` must be a non-empty list drawn from application\/pdf/);
    expect(declare(one, pdfOnly({ ...X_PDF, detect: 'extension' }))).toThrow(/`x-pdf.detect` must be "signature"/);
    expect(declare(one, pdfOnly({ ...X_PDF, min_pages: 4 }))).toThrow(/`x-pdf.min_pages` exceeds `max_pages`/);
    expect(declare(one, pdfOnly({ ...X_PDF, min_bytes: 9e9 }))).toThrow(/`x-pdf.min_bytes` exceeds `max_bytes`/);
  });

  it('names both kinds when it refuses another', () => {
    expect(declare([{ input: 'docs', kind: 'video', position: 'before_text' }], pdfOnly(X_PDF))).toThrow(
      /kind "video" is not supported; expected image or pdf/,
    );
  });
});

describe('defineSingleStepEvaluator attaches a PDF or images, as the caller chooses', () => {
  type In = { resource_pdf_paths?: string[] | null; image_paths?: string[] | null; text: string };
  const E = defineSingleStepEvaluator<In, Output>({
    contract: contract({ steps: [imageStep(ATTACH_EITHER)] }) as never,
    inputSchema: EITHER_INPUT_SCHEMA as never,
    outputSchema: OUTPUT_SCHEMA,
    systemPrompt: 'system',
    userPrompt: 'user: {text}',
  });
  const PDF = join(process.cwd(), 'tests/fixtures/pdfs/3-pages.pdf');
  const PNG = join(process.cwd(), 'tests/fixtures/images/512x256.png');
  const JPG = join(process.cwd(), 'tests/fixtures/images/512x256.jpg');
  const capable = () => ({ ...fakeProvider(), supportsAttachments: true, supportsPdfAttachments: true });
  const sentAttachments = (provider: LLMProvider) =>
    vi.mocked(provider.generateStructured).mock.calls[0][0].attachments?.map((a) => [a.type, a.mediaType]);

  it('sends the PDF, and no images, when the caller passes a PDF', async () => {
    const provider = capable();
    await new E({ llmProvider: provider, telemetry: false }).evaluate({ resource_pdf_paths: [PDF], text: 'A worksheet.' });
    expect(sentAttachments(provider)).toEqual([['pdf', 'application/pdf']]);
    expect(vi.mocked(provider.generateStructured).mock.calls[0][0].attachments?.[0].data).toEqual(new Uint8Array(readFileSync(PDF)));
  });

  it('sends the images, and no PDF, when the caller passes images', async () => {
    const provider = capable();
    await new E({ llmProvider: provider, telemetry: false }).evaluate({ image_paths: [PNG, JPG], resource_pdf_paths: null, text: 'Two pages.' });
    expect(sentAttachments(provider)).toEqual([['image', 'image/png'], ['image', 'image/jpeg']]);
  });

  it('refuses neither or both before any model call', async () => {
    const provider = capable();
    const evaluator = new E({ llmProvider: provider, telemetry: false });
    await expect(evaluator.evaluate({ text: 'Nothing.' })).rejects.toThrow(
      'Provide exactly one of resource_pdf_paths, image_paths; received none.',
    );
    await expect(evaluator.evaluate({ resource_pdf_paths: [PDF], image_paths: [PNG], text: 'Both.' })).rejects.toThrow(
      'Provide exactly one of resource_pdf_paths, image_paths; received resource_pdf_paths, image_paths.',
    );
    expect(provider.generateStructured).not.toHaveBeenCalled();
  });

  it('refuses a file that is not a PDF, sent as the PDF, before any model call', async () => {
    const provider = capable();
    await expect(new E({ llmProvider: provider, telemetry: false }).evaluate({ resource_pdf_paths: [PNG], text: 'An image.' })).rejects.toThrow(
      /resource_pdf_paths\[0\]: ".*512x256\.png" is not a readable PDF/,
    );
    expect(provider.generateStructured).not.toHaveBeenCalled();
  });

  it('refuses a PDF outside its page bounds before any model call', async () => {
    const provider = capable();
    const tooLong = defineSingleStepEvaluator<In, Output>({
      contract: contract({ steps: [imageStep(ATTACH_EITHER)] }) as never,
      inputSchema: {
        ...EITHER_INPUT_SCHEMA,
        properties: {
          ...EITHER_INPUT_SCHEMA.properties,
          resource_pdf_paths: { ...EITHER_INPUT_SCHEMA.properties.resource_pdf_paths, items: { type: 'string', 'x-pdf': { ...X_PDF, max_pages: 2 } } },
        },
      } as never,
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'user: {text}',
    });
    await expect(new tooLong({ llmProvider: provider, telemetry: false }).evaluate({ resource_pdf_paths: [PDF], text: 'Long.' })).rejects.toThrow(
      /resource_pdf_paths\[0\]: ".*" has 3 pages; it must have 1 to 2/,
    );
    expect(provider.generateStructured).not.toHaveBeenCalled();
  });

  it('refuses a provider that does not declare PDF support, even one that takes images', () => {
    expect(() => new E({ llmProvider: { ...fakeProvider(), supportsAttachments: true }, telemetry: false })).toThrow(
      'Thing can attach PDFs to a request, and the configured provider "google:gemini-3-flash-preview" does not declare support for PDF attachments.',
    );
    expect(() => new E({ llmProvider: { ...fakeProvider(), supportsPdfAttachments: true }, telemetry: false })).toThrow(
      'Thing can attach images to a request, and the configured provider',
    );
  });

  it('asks only for PDF support when the contract attaches only PDFs', async () => {
    const PdfOnly = defineSingleStepEvaluator<{ resource_pdf_paths: string[]; text: string }, Output>({
      contract: contract({ steps: [imageStep(ATTACH_EITHER.slice(0, 1))] }) as never,
      inputSchema: { ...EITHER_INPUT_SCHEMA, properties: { ...EITHER_INPUT_SCHEMA.properties }, required: ['resource_pdf_paths', 'text'], oneOf: undefined } as never,
      outputSchema: OUTPUT_SCHEMA,
      systemPrompt: 'system',
      userPrompt: 'user: {text}',
    });
    const provider = { ...fakeProvider(), supportsPdfAttachments: true };
    await new PdfOnly({ llmProvider: provider, telemetry: false }).evaluate({ resource_pdf_paths: [PDF], text: 'A worksheet.' });
    expect(sentAttachments(provider)).toEqual([['pdf', 'application/pdf']]);
    expect(() => new PdfOnly({ llmProvider: fakeProvider(), telemetry: false })).toThrow(
      'Thing attaches PDFs to each request, and the configured provider',
    );
  });
});
