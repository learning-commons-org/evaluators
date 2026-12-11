import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import SMA_CONFIG from '../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/config.json';
import CR_CONFIG from '../../../../../evals/instructional-materials/multisubject/classroom-readiness/config.json';
import { SubjectMatterAccuracyEvaluator } from '../../../src/evaluators/instructional-materials/multisubject/subject-matter-accuracy.js';
import { ClassroomReadinessEvaluator } from '../../../src/evaluators/instructional-materials/multisubject/classroom-readiness.js';
import { Provider } from '../../../src/evaluators/base.js';
import { ConfigurationError, InputValidationError } from '../../../src/errors.js';
import type { LLMProvider } from '../../../src/providers/base.js';
import { readOutcome } from '../../../src/schemas/outcome.js';

const EVALS = join(process.cwd(), '..', '..', 'evals/instructional-materials/multisubject');
/** A valid three-page PDF from the SDK's own test fixtures, so no contract worksheet is needed. */
const PDF = join(process.cwd(), 'tests/fixtures/pdfs/3-pages.pdf');
const PDF_BYTES = new Uint8Array(readFileSync(PDF));

const createMockProvider = (config?: { type?: string; model?: string }): LLMProvider => ({
  label: config?.type && config?.model ? `${config.type}:${config.model}` : 'mock:model',
  supportsAttachments: true,
  supportsPdfAttachments: true,
  generateStructured: vi.fn(),
  generateText: vi.fn(),
});

vi.mock('../../../src/providers/index.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...(actual as object), createProvider: vi.fn((config) => createMockProvider(config)) };
});

vi.mock('../../../src/telemetry/client.js', () => ({
  TelemetryClient: class MockTelemetryClient {
    send = vi.fn().mockResolvedValue(undefined);
  },
}));

const RATINGS = {
  dimension_ratings: [
    {
      dimension: 'Task Clarity',
      essential: true,
      explanation: 'Item 3 names the activity without saying what it must contain.',
      label: 'FAIL' as const,
      score: 0 as const,
    },
    { dimension: 'Visuals serve the reading', essential: false, explanation: 'No visuals present.', label: 'N/A' as const, score: null },
  ],
};

const SUBJECTS = ['math', 'ela', 'science'] as const;

type Variant = {
  name: string;
  Evaluator: typeof SubjectMatterAccuracyEvaluator | typeof ClassroomReadinessEvaluator;
  config: typeof SMA_CONFIG;
  dir: string;
};

const VARIANTS: Variant[] = [
  { name: 'SubjectMatterAccuracyEvaluator', Evaluator: SubjectMatterAccuracyEvaluator, config: SMA_CONFIG, dir: join(EVALS, 'subject-matter-accuracy') },
  { name: 'ClassroomReadinessEvaluator', Evaluator: ClassroomReadinessEvaluator, config: CR_CONFIG as typeof SMA_CONFIG, dir: join(EVALS, 'classroom-readiness') },
];

describe.each(VARIANTS)('$name', ({ Evaluator, config, dir }) => {
  const step = config.steps[0];
  const input = (overrides: Record<string, unknown> = {}) =>
    ({ resource_pdf_paths: [PDF], subject: 'math', grade_level: '6', ...overrides }) as Parameters<
      InstanceType<typeof Evaluator>['evaluate']
    >[0];

  describe('construction and metadata', () => {
    it('throws when the Google API key is missing', () => {
      expect(() => new Evaluator({ googleApiKey: '' })).toThrow(/Missing required credential: googleApiKey/);
    });

    it('refuses a bring-your-own provider that does not declare PDF support', () => {
      const imagesOnly: LLMProvider = { label: 'custom:vision', supportsAttachments: true, generateStructured: vi.fn(), generateText: vi.fn() };
      expect(() => new Evaluator({ llmProvider: imagesOnly, telemetry: false })).toThrow(ConfigurationError);
      expect(() => new Evaluator({ llmProvider: imagesOnly, telemetry: false })).toThrow(/does not declare support for PDF attachments/);
    });

    it('derives identity from config.json and is Google-only', () => {
      expect(Evaluator.metadata.id).toBe(config.evaluator.id);
      expect(Evaluator.metadata.stableId).toBe(config.evaluator.stable_id);
      expect(Evaluator.metadata.name).toBe(config.evaluator.name);
      expect(Evaluator.metadata.supportedGrades).toEqual(config.evaluator.supported_grades);
      expect(Evaluator.metadata.defaultProviders).toEqual([Provider.Google]);
    });

    it('declares no outcome, because there is no single verdict', () => {
      expect('outcome' in config).toBe(false);
      expect(Evaluator.metadata.outcome).toBeUndefined();
    });
  });

  describe('the model call', () => {
    let evaluator: InstanceType<typeof Evaluator>;
    let mockProvider: LLMProvider;

    beforeEach(() => {
      vi.clearAllMocks();
      evaluator = new Evaluator({ googleApiKey: 'test-key', telemetry: false });
      // @ts-expect-error accessing private for testing
      mockProvider = evaluator.provider;
      vi.mocked(mockProvider.generateStructured).mockResolvedValue({
        data: RATINGS,
        model: step.model.name,
        usage: { inputTokens: 900, outputTokens: 150 },
        latencyMs: 700,
      });
    });

    afterEach(() => vi.restoreAllMocks());

    const call = () => vi.mocked(mockProvider.generateStructured).mock.calls[0][0];

    it('attaches the PDF ahead of the text and keeps its path out of the prompt', async () => {
      await evaluator.evaluate(input());
      expect(call().attachments).toEqual([{ type: 'pdf', data: PDF_BYTES, mediaType: 'application/pdf', position: 'before_text' }]);
      for (const message of call().messages) expect(message.content).not.toContain(PDF);
    });

    // Python reads each subject's file by the path the contract names; this holds the
    // TypeScript imports to the same files, so a swapped import cannot send the wrong rubric.
    it.each(SUBJECTS)('sends the contract’s %s system prompt for that subject', async (subject) => {
      await evaluator.evaluate(input({ subject }));
      const files = (step.prompt.messages[0] as { variants: { files: Record<string, { source_path: string }> } }).variants.files;
      expect(call().messages[0].content).toBe(readFileSync(join(dir, files[subject].source_path), 'utf-8'));
    });

    it('fills the subject and grade into the user prompt', async () => {
      await evaluator.evaluate(input({ subject: 'science', grade_level: '7' }));
      const template = readFileSync(join(dir, 'user.txt'), 'utf-8');
      expect(call().messages[1].content).toBe(template.replace('{subject}', 'science').replace('{grade_level}', '7'));
    });

    it('omits the temperature, as the contract declares', async () => {
      expect(step.generation.temperature).toBeNull();
      await evaluator.evaluate(input());
      expect(call().temperature).toBeNull();
    });

    it('maps the response onto the envelope, with no outcome to read', async () => {
      const result = await evaluator.evaluate(input());
      expect(result.evaluator).toBe(config.evaluator.id);
      expect(result.result).toEqual(RATINGS);
      expect(result.metadata.model).toBe(`${step.model.provider}:${step.model.name}`);
      expect(readOutcome(result, Evaluator.metadata.outcome).score).toBeUndefined();
    });
  });

  describe('input validation', () => {
    let evaluator: InstanceType<typeof Evaluator>;
    let mockProvider: LLMProvider;

    beforeEach(() => {
      vi.clearAllMocks();
      evaluator = new Evaluator({ googleApiKey: 'test-key', telemetry: false });
      // @ts-expect-error accessing private for testing
      mockProvider = evaluator.provider;
    });

    const reject = async (inputs: Record<string, unknown>, match: RegExp) => {
      // @ts-expect-error deliberately invalid input
      await expect(evaluator.evaluate(inputs)).rejects.toThrow(InputValidationError);
      // @ts-expect-error deliberately invalid input
      await expect(evaluator.evaluate(inputs)).rejects.toThrow(match);
      expect(mockProvider.generateStructured).not.toHaveBeenCalled();
    };

    it('rejects a subject outside its enum', () => reject({ resource_pdf_paths: [PDF], subject: 'history' }, /subject/));
    it('rejects a missing subject', () => reject({ resource_pdf_paths: [PDF] }, /subject is required/));
    it('rejects a missing PDF', () => reject({ subject: 'math' }, /resource_pdf_paths is required/));
    it('rejects a single path passed as a string', () =>
      reject({ resource_pdf_paths: PDF, subject: 'math' }, /resource_pdf_paths must be an array/));
    it('rejects more than one PDF', () => reject({ resource_pdf_paths: [PDF, PDF], subject: 'math' }, /at most 1 item; received 2/));
    it('rejects a file that is not a PDF by its bytes', () =>
      reject({ resource_pdf_paths: [join(dir, 'user.txt')], subject: 'math' }, /is not a readable PDF/));
    it('rejects a missing file', () =>
      reject({ resource_pdf_paths: [join(dir, 'nope.pdf')], subject: 'math' }, /resource_pdf_paths\[0\]: could not read file/));
  });
});
