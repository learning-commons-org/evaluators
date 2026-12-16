import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import SMA_CONFIG from '../../../../../evals/instructional-materials/multisubject/subject-matter-accuracy/config.json';
import CR_CONFIG from '../../../../../evals/instructional-materials/multisubject/classroom-readiness/config.json';
import { SubjectMatterAccuracyEvaluator } from '../../../src/evaluators/instructional-materials/multisubject/subject-matter-accuracy.js';
import { ClassroomReadinessEvaluator } from '../../../src/evaluators/instructional-materials/multisubject/classroom-readiness.js';
import { Provider } from '../../../src/evaluators/base.js';
import { ConfigurationError, InputValidationError, LLMOutputProcessingError } from '../../../src/errors.js';
import {
  CLASSROOM_READINESS_RUBRIC,
  SUBJECT_MATTER_ACCURACY_RUBRIC,
  type Rubric,
} from '../../../src/evaluators/instructional-materials/multisubject/rubric.js';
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

interface Rating {
  dimension_id: string;
  dimension: string;
  essential: boolean;
  explanation: string;
  score: 'PASS' | 'FAIL' | 'N/A';
}

/** One rating per dimension of `subject`'s rubric, as a well-behaved model returns them. */
const ratingsFor = (rubric: Rubric, subject: string): Rating[] =>
  rubric[subject].map((d) => ({
    dimension_id: d.dimension_id,
    dimension: d.dimension,
    essential: d.essential,
    explanation: `Rated ${d.dimension_id} on item 3.`,
    score: d.essential ? 'FAIL' : 'N/A',
  }));

const SUBJECTS = ['math', 'ela', 'science'] as const;

type Variant = {
  name: string;
  Evaluator: typeof SubjectMatterAccuracyEvaluator | typeof ClassroomReadinessEvaluator;
  config: typeof SMA_CONFIG;
  dir: string;
  rubric: Rubric;
};

const VARIANTS: Variant[] = [
  {
    name: 'SubjectMatterAccuracyEvaluator',
    Evaluator: SubjectMatterAccuracyEvaluator,
    config: SMA_CONFIG,
    dir: join(EVALS, 'subject-matter-accuracy'),
    rubric: SUBJECT_MATTER_ACCURACY_RUBRIC,
  },
  {
    name: 'ClassroomReadinessEvaluator',
    Evaluator: ClassroomReadinessEvaluator,
    config: CR_CONFIG as typeof SMA_CONFIG,
    dir: join(EVALS, 'classroom-readiness'),
    rubric: CLASSROOM_READINESS_RUBRIC,
  },
];

describe.each(VARIANTS)('$name', ({ Evaluator, config, dir, rubric }) => {
  const step = config.steps[0];
  type Input = Parameters<InstanceType<typeof Evaluator>['evaluate']>[0];
  const input = (overrides: Record<string, unknown> = {}) =>
    ({ resource_pdf_paths: [PDF], subject: 'math', grade_level: '6', ...overrides }) as Input;
  /** The page images of one of the contract's synthetic worksheets, in page order. */
  const pagesDir = join(dir, 'resources/synthetic-math-g8-30');
  const PAGES = readdirSync(pagesDir)
    .filter((f) => /^page-\d+\.png$/.test(f))
    .sort()
    .map((f) => join(pagesDir, f));
  const pageInput = (overrides: Record<string, unknown> = {}) =>
    ({ resource_image_paths: PAGES, subject: 'math', grade_level: '8', ...overrides }) as Input;
  const RATINGS = { dimension_ratings: ratingsFor(rubric, 'math') };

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
    const answer = (ratings: Rating[]) =>
      vi.mocked(mockProvider.generateStructured).mockResolvedValue({
        data: { dimension_ratings: ratings },
        model: step.model.name,
        usage: { inputTokens: 900, outputTokens: 150 },
        latencyMs: 700,
      });

    it('attaches the PDF ahead of the text and keeps its path out of the prompt', async () => {
      await evaluator.evaluate(input());
      expect(call().attachments).toEqual([{ type: 'pdf', data: PDF_BYTES, mediaType: 'application/pdf', position: 'before_text' }]);
      for (const message of call().messages) expect(message.content).not.toContain(PDF);
    });

    // Python reads each subject's file by the path the contract names; this holds the
    // TypeScript imports to the same files, so a swapped import cannot send the wrong rubric.
    it.each(SUBJECTS)('sends the contract’s %s system prompt for that subject', async (subject) => {
      answer(ratingsFor(rubric, subject));
      await evaluator.evaluate(input({ subject }));
      const files = (step.prompt.messages[0] as { variants: { files: Record<string, { source_path: string }> } }).variants.files;
      expect(call().messages[0].content).toBe(readFileSync(join(dir, files[subject].source_path), 'utf-8'));
    });

    it('fills the subject and grade into the user prompt', async () => {
      answer(ratingsFor(rubric, 'science'));
      await evaluator.evaluate(input({ subject: 'science', grade_level: '7' }));
      const template = readFileSync(join(dir, 'prompts/user.txt'), 'utf-8');
      expect(call().messages[1].content).toBe(template.replace('{subject}', 'science').replace('{grade_level}', '7'));
    });

    it('accepts every grade from 6 to 8', async () => {
      for (const grade of ['6', '7', '8']) await evaluator.evaluate(input({ grade_level: grade }));
      expect(mockProvider.generateStructured).toHaveBeenCalledTimes(3);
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

    it('attaches page images in page order and keeps their paths out of the prompt', async () => {
      await evaluator.evaluate(pageInput());
      expect(call().attachments).toEqual(
        PAGES.map((page) => ({ type: 'image', data: new Uint8Array(readFileSync(page)), mediaType: 'image/png', position: 'before_text' })),
      );
      for (const message of call().messages) for (const page of PAGES) expect(message.content).not.toContain(page);
    });
  });

  describe('the rubric check', () => {
    let evaluator: InstanceType<typeof Evaluator>;
    let mockProvider: LLMProvider;

    beforeEach(() => {
      vi.clearAllMocks();
      evaluator = new Evaluator({ googleApiKey: 'test-key', telemetry: false });
      // @ts-expect-error accessing private for testing
      mockProvider = evaluator.provider;
    });

    const answer = (ratings: Rating[]) =>
      vi.mocked(mockProvider.generateStructured).mockResolvedValue({
        data: { dimension_ratings: ratings },
        model: step.model.name,
        usage: { inputTokens: 900, outputTokens: 150 },
        latencyMs: 700,
      });

    it('sets names and essential from the rubric and returns rubric order', async () => {
      const answered = ratingsFor(rubric, 'math')
        .reverse()
        .map((r) => ({ ...r, essential: !r.essential }));
      // Two names swapped: each still one the schema accepts, but on the wrong dimension.
      [answered[0].dimension, answered[1].dimension] = [answered[1].dimension, answered[0].dimension];
      answer(answered);
      const { result } = await evaluator.evaluate(input());
      expect(mockProvider.generateStructured).toHaveBeenCalledTimes(1);
      const math = rubric.math;
      expect(result.dimension_ratings.map((r) => r.dimension_id)).toEqual(math.map((d) => d.dimension_id));
      expect(result.dimension_ratings.map((r) => r.essential)).toEqual(math.map((d) => d.essential));
      expect(result.dimension_ratings.map((r) => r.dimension)).toEqual(math.map((d) => d.dimension));
      // Scores and explanations are the model's own, untouched.
      const byId = new Map(answered.map((r) => [r.dimension_id, r]));
      for (const r of result.dimension_ratings) {
        expect(r.score).toBe(byId.get(r.dimension_id)!.score);
        expect(r.explanation).toBe(byId.get(r.dimension_id)!.explanation);
      }
    });

    it.each([
      ['missing', (rs: Rating[]) => rs.slice(0, -1)],
      ['repeated', (rs: Rating[]) => [...rs, rs[0]]],
      ['other subject', (rs: Rating[]) => [...rs.slice(0, -1), ratingsFor(rubric, 'ela')[0]]],
    ] as const)('raises when a dimension is %s', async (_fault, fault) => {
      answer(fault(ratingsFor(rubric, 'math')));
      await expect(evaluator.evaluate(input())).rejects.toThrow(LLMOutputProcessingError);
      await expect(evaluator.evaluate(input())).rejects.toThrow(/do not match the math rubric/);
    });

    it('reports the usage of a refused response in the error event', async () => {
      // The model answered and the call was billed, so the error event counts it.
      const telemetered = new Evaluator({ googleApiKey: 'test-key' });
      // @ts-expect-error accessing private for testing
      const provider: LLMProvider = telemetered.provider;
      vi.mocked(provider.generateStructured).mockResolvedValue({
        data: { dimension_ratings: ratingsFor(rubric, 'math').slice(1) },
        model: step.model.name,
        usage: { inputTokens: 900, outputTokens: 150 },
        latencyMs: 700,
      });
      await expect(telemetered.evaluate(input())).rejects.toThrow(LLMOutputProcessingError);
      // @ts-expect-error accessing private for testing
      const send = vi.mocked(telemetered.telemetryClient.send);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const [event] = send.mock.calls[0];
      expect(event.status).toBe('error');
      expect(event.error_code).toBe('LLMOutputProcessingError');
      expect(event.token_usage).toEqual({ input_tokens: 900, output_tokens: 150 });
      expect(event.metadata?.stage_details).toEqual([
        expect.objectContaining({ stage: step.id, token_usage: { input_tokens: 900, output_tokens: 150 } }),
      ]);
    });

    it('holds the rubric table equal to the contract’s rubric.json', () => {
      const declared = JSON.parse(readFileSync(join(dir, 'rubric.json'), 'utf-8')) as Record<string, unknown>;
      const subjects = Object.fromEntries(Object.entries(declared).filter(([k]) => !k.startsWith('$')));
      expect(JSON.parse(JSON.stringify(rubric))).toEqual(subjects);
    });

    it('holds the rubric ids and names equal to the output schema’s enums', () => {
      const output = JSON.parse(readFileSync(join(dir, 'output_schema.json'), 'utf-8'));
      const rating = output.$defs.DimensionRating.properties;
      const all = Object.values(rubric).flat();
      expect(all.map((d) => d.dimension_id).sort()).toEqual([...rating.dimension_id.enum].sort());
      expect([...new Set(all.map((d) => d.dimension))].sort()).toEqual([...rating.dimension.enum].sort());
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

    it('rejects a subject outside its enum', () => reject({ resource_pdf_paths: [PDF], subject: 'history', grade_level: '6' }, /subject/));
    it('rejects a missing subject', () => reject({ resource_pdf_paths: [PDF], grade_level: '6' }, /subject is required/));
    it('rejects a missing grade', () => reject({ resource_pdf_paths: [PDF], subject: 'math' }, /grade_level is required/));
    it.each(['5', '9', '12'])('rejects grade %s, outside 6 to 8', (grade) =>
      reject({ resource_pdf_paths: [PDF], subject: 'math', grade_level: grade }, /grade_level/));
    it('rejects neither a PDF nor images', () =>
      reject({ subject: 'math', grade_level: '6' }, /Provide exactly one of resource_pdf_paths, resource_image_paths; received none/));
    it('rejects both a PDF and images', () =>
      reject({ resource_pdf_paths: [PDF], resource_image_paths: PAGES, subject: 'math', grade_level: '6' }, /received resource_pdf_paths, resource_image_paths/));
    it('rejects a page that is not an image by its bytes', () =>
      reject({ resource_image_paths: [PAGES[0], PDF], subject: 'math', grade_level: '6' }, /resource_image_paths\[1\]/));
    it('rejects more than 25 pages', () =>
      reject({ resource_image_paths: Array(26).fill(PAGES[0]), subject: 'math', grade_level: '6' }, /at most 25 items; received 26/));
    it('rejects a single path passed as a string', () =>
      reject({ resource_pdf_paths: PDF, subject: 'math', grade_level: '6' }, /resource_pdf_paths must be an array/));
    it('rejects more than one PDF', () => reject({ resource_pdf_paths: [PDF, PDF], subject: 'math', grade_level: '6' }, /at most 1 item; received 2/));
    it('rejects a file that is not a PDF by its bytes', () =>
      reject({ resource_pdf_paths: [join(dir, 'prompts/user.txt')], subject: 'math', grade_level: '6' }, /is not a readable PDF/));
    it('rejects a missing file', () =>
      reject({ resource_pdf_paths: [join(dir, 'nope.pdf')], subject: 'math', grade_level: '6' }, /resource_pdf_paths\[0\]: could not read file/));
  });
});
