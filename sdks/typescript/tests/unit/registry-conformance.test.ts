import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import * as exported from '../../src/evaluators/index.js';
import * as packageRoot from '../../src/index.js';
import {
  GradeLevelAppropriatenessEvaluator,
  BackgroundKnowledgeDemandsEvaluator,
  MeaningComplexityEvaluator,
  MeaningDirectnessEvaluator,
  OrganizationalStructureEvaluator,
  PurposeClarityEvaluator,
  ReferenceKnowledgeDemandsEvaluator,
  SentenceStructureEvaluator,
  VocabularyComplexityEvaluator,
  MathStandardsAlignmentEvaluator,
} from '../../src/evaluators/index.js';
import { RevisionAccuracyEvaluator } from '../../src/evaluators/feedback/ela-writing/revision-accuracy.js';
import { RevisionActionabilityEvaluator } from '../../src/evaluators/feedback/ela-writing/revision-actionability.js';
import { RevisionManageabilityEvaluator } from '../../src/evaluators/feedback/ela-writing/revision-manageability.js';
import { StrengthAcknowledgmentEvaluator } from '../../src/evaluators/feedback/ela-writing/strength-acknowledgment.js';
import { StudentResponseSpecificityEvaluator } from '../../src/evaluators/feedback/ela-writing/student-response-specificity.js';
import { ToneAppropriatenessEvaluator } from '../../src/evaluators/feedback/ela-writing/tone-appropriateness.js';
import { WithholdingAnswersEvaluator } from '../../src/evaluators/feedback/ela-writing/withholding-answers.js';
import { CriticalThinkingEvaluator } from '../../src/evaluators/durable-skills/ela-writing/critical-thinking.js';
import { RevisionAccuracyOutputSchema } from '../../src/schemas/feedback/ela-writing/revision-accuracy.js';
import { RevisionActionabilityOutputSchema } from '../../src/schemas/feedback/ela-writing/revision-actionability.js';
import { RevisionManageabilityOutputSchema } from '../../src/schemas/feedback/ela-writing/revision-manageability.js';
import { StrengthAcknowledgmentOutputSchema } from '../../src/schemas/feedback/ela-writing/strength-acknowledgment.js';
import { StudentResponseSpecificityOutputSchema } from '../../src/schemas/feedback/ela-writing/student-response-specificity.js';
import { ToneAppropriatenessOutputSchema } from '../../src/schemas/feedback/ela-writing/tone-appropriateness.js';
import { WithholdingAnswersOutputSchema } from '../../src/schemas/feedback/ela-writing/withholding-answers.js';
import { CriticalThinkingOutputSchema } from '../../src/schemas/durable-skills/ela-writing/critical-thinking.js';
import { GraphicsAccuracyEvaluator } from '../../src/evaluators/graphics/math/graphics-accuracy.js';
import { ClassroomReadinessEvaluator } from '../../src/evaluators/instructional-materials/multisubject/classroom-readiness.js';
import { SubjectMatterAccuracyEvaluator } from '../../src/evaluators/instructional-materials/multisubject/subject-matter-accuracy.js';
import { ClassroomReadinessOutputSchema } from '../../src/schemas/instructional-materials/multisubject/classroom-readiness.js';
import { SubjectMatterAccuracyOutputSchema } from '../../src/schemas/instructional-materials/multisubject/subject-matter-accuracy.js';
import { GraphicsAccuracyOutputSchema } from '../../src/schemas/graphics/math/graphics-accuracy.js';
import { GraphicsComplexityEvaluator } from '../../src/evaluators/graphics/ela/graphics-complexity.js';
import { GraphicsComplexityResponseSchema } from '../../src/schemas/graphics/ela/graphics-complexity.js';
import { QTC_FAMILY } from '../../src/batch/families/qtc.js';
import { InputValidationError } from '../../src/errors.js';
import { readOutcome } from '../../src/schemas/outcome.js';
import { runPreprocessingStep } from '../../src/features/preprocessing.js';
import type { EvaluationResult } from '../../src/schemas/index.js';
import { BackgroundKnowledgeDemandsOutputSchema } from '../../src/schemas/text-complexity/ela-reading/background-knowledge-demands.js';
import { GradeLevelAppropriatenessOutputSchema } from '../../src/schemas/text-complexity/ela-reading/grade-level-appropriateness.js';
import { MeaningComplexityOutputSchema } from '../../src/schemas/text-complexity/ela-reading/meaning-complexity.js';
import { MeaningDirectnessOutputSchema } from '../../src/schemas/text-complexity/ela-reading/meaning-directness.js';
import { OrganizationalStructureOutputSchema } from '../../src/schemas/text-complexity/ela-reading/organizational-structure.js';
import { PurposeClarityOutputSchema } from '../../src/schemas/text-complexity/ela-reading/purpose-clarity.js';
import { ReferenceKnowledgeDemandsOutputSchema } from '../../src/schemas/text-complexity/ela-reading/reference-knowledge-demands.js';
import { VocabularyComplexityOutputSchema } from '../../src/schemas/text-complexity/ela-reading/vocabulary-complexity.js';
import { SentenceStructureOutputSchema } from '../../src/schemas/text-complexity/ela-reading/sentence-structure.js';

interface EvaluatorClass {
  metadata: {
    id: string;
    stableId: string;
    idHistory: readonly string[];
    name: string;
    description: string;
    supportedGrades: readonly string[];
    defaultProviders: readonly string[];
  };
}
import {
  formatAsHTML,
  type BatchOutput,
  type ReportMeta,
} from '../../src/batch/index.js';

/** Records every (provider, model) an evaluator asks for at construction. */
const constructed: Array<{ type: string; model: string }> = [];

/** Records the generation settings and schema of every LLM call an evaluator makes. */
const llmCalls: Array<{
  temperature?: number;
  messages?: Array<{ role: string; content: string }>;
  schema?: { shape?: Record<string, unknown> };
}> = [];

vi.mock('../../src/providers/index.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  // The instructional-materials evaluators require every dimension of the subject's rubric,
  // so their schemas are answered with the math rubric, the subject INVOKE sends them.
  const { SUBJECT_MATTER_ACCURACY_RUBRIC, CLASSROOM_READINESS_RUBRIC } = await import(
    '../../src/evaluators/instructional-materials/multisubject/rubric.js'
  );
  const { SubjectMatterAccuracyOutputSchema } = await import(
    '../../src/schemas/instructional-materials/multisubject/subject-matter-accuracy.js'
  );
  const { ClassroomReadinessOutputSchema } = await import(
    '../../src/schemas/instructional-materials/multisubject/classroom-readiness.js'
  );
  const rubricFor = new Map<unknown, typeof SUBJECT_MATTER_ACCURACY_RUBRIC>([
    [SubjectMatterAccuracyOutputSchema, SUBJECT_MATTER_ACCURACY_RUBRIC],
    [ClassroomReadinessOutputSchema, CLASSROOM_READINESS_RUBRIC],
  ]);
  return {
    ...actual,
    createProvider: vi.fn((config: { type: string; model: string }) => {
      constructed.push({ type: config.type, model: config.model });
      return {
        label: `${config.type}:${config.model}`,
        // Stands in for the real provider, which attaches images; without this the image
        // evaluator refuses the mock at construction and its checks never run.
        supportsAttachments: true,
        // And PDFs, for the instructional-materials evaluators.
        supportsPdfAttachments: true,
        generateStructured: vi.fn(async (request: (typeof llmCalls)[number]) => {
          llmCalls.push({ temperature: request.temperature, messages: request.messages, schema: request.schema });
          const rubric = rubricFor.get(request.schema);
          if (rubric) {
            return {
              data: {
                dimension_ratings: rubric.math.map((d) => ({ ...d, explanation: 'stub', score: 'PASS' })),
              },
              model: config.model,
              usage: { inputTokens: 1, outputTokens: 1 },
              latencyMs: 1,
            };
          }
          return {
            // One stub per field the model was asked for, so what an evaluator returns
            // shows which of them it keeps. A list field gets an empty list: Sentence
            // Structure's feature computation folds over one between its two steps, and a
            // string there would stop the run before the step that sets the reported model.
            data: Object.fromEntries(
              Object.entries(request.schema?.shape ?? {}).map(([field, type]) => [
                field,
                (type as { type?: string } | undefined)?.type === 'array' ? [] : `stub ${field}`,
              ]),
            ),
            model: config.model,
            usage: { inputTokens: 1, outputTokens: 1 },
            latencyMs: 1,
          };
        }),
        generateText: vi.fn(async () => ({
          text: '{}',
          model: config.model,
          usage: { inputTokens: 1, outputTokens: 1 },
          latencyMs: 1,
        })),
      };
    }),
  };
});

/**
 * Asserts each evaluator against the contract it claims to implement.
 *
 * Nearly every defect this suite exists to catch has the same shape: a registry fact
 * was copied into SDK code, the registry moved, and the copy silently kept working
 * with the old value. Reading the contract at test time is the only way to notice.
 *
 * The contract directory is derived from `metadata.id`, never listed: dots become path
 * separators and underscores become hyphens. So an evaluator added later is covered the
 * moment it appears in EVALUATORS below.
 *
 * Coverage runs evaluator to contract only. Evaluators reach each surface on its own
 * schedule and the contract under `evals/` is always the first, so a contract with no
 * TypeScript evaluator is a normal intermediate state, not a gap for this suite to
 * report — an evals-only change must not fail the SDK's tests.
 */

/**
 * Every evaluator the SDK exports, discovered rather than listed: anything with a
 * static `metadata.id` is an evaluator. A hand-maintained array silently gives an
 * omitted evaluator zero coverage, which is the failure this suite exists to prevent.
 */
const EVALUATORS = (Object.values(exported) as unknown[])
  .filter(
    (v): v is EvaluatorClass =>
      typeof v === 'function' && typeof (v as unknown as EvaluatorClass).metadata?.id === 'string',
  )
  .sort((a, b) => a.metadata.id.localeCompare(b.metadata.id));

// ---------------------------------------------------------------------------
// Known gaps
//
// Each entry is a divergence that exists today and is scheduled to be closed —
// a record of work outstanding, never a decision that the divergence is correct.
//
// Entries are self-cleaning: for an allowlisted evaluator the assertion is inverted,
// so closing the gap fails the test until the entry is deleted. An allowlist that
// silently outlives its gap is how this class of bug survives in the first place.
// ---------------------------------------------------------------------------

const GLA_ID = GradeLevelAppropriatenessEvaluator.metadata.id;
const MATH_ID = MathStandardsAlignmentEvaluator.metadata.id;
const BKD_ID = BackgroundKnowledgeDemandsEvaluator.metadata.id;
const MD_ID = MeaningDirectnessEvaluator.metadata.id;
const SENTENCE_ID = SentenceStructureEvaluator.metadata.id;

/** Evaluators whose constructed models or temperatures differ from their contract. */
const MODEL_GAPS = new Set<string>([
  // Empty: every evaluator constructs the model its contract declares.
]);

/** Evaluators whose `supportedGrades` does not match the grades their contract declares. */
const GRADE_GAPS = new Set<string>([
  // Empty: every evaluator publishes the grades its contract declares.
]);




/**
 * Grade bands the report's own band list does not contain.
 *
 * An unresolved band is reported as the verdict "Off Target", not as an error, so a
 * schema regenerated from its contract would silently mislabel every text in that band.
 */
const BAND_GAPS = new Set<string>([
  // Empty: the report recognises every band the contracts declare.
]);

/**
 * Evaluators sending a temperature their contract does not declare.
 */
const TEMPERATURE_GAPS = new Set<string>([
  // Empty: every evaluator sends the temperature its contract declares.
]);

/**
 * Evaluators whose schema module does not export `<Evaluator>OutputSchema`, and so has no
 * `<Evaluator>Result` for a caller to name the payload with.
 */
const RESULT_NAME_GAPS = new Set<string>([
  // Assembles its payload from per-component results, so there is no single schema.
  MATH_ID,
]);

/**
 * Evaluators whose schema offers different values than the contract declares.
 */
const ENUM_VALUE_GAPS = new Set<string>([
  // Empty: every evaluator offers exactly the values its contract declares.
]);

/**
 * Evaluators that do not compute a declared preprocessing step the way the contract says.
 */
const PREPROCESSING_GAPS = new Set<string>([
  // Multi-step, so it cannot move to the factory until step `condition` semantics are
  // settled; until then it calls the hand-rolled `calculateFleschKincaidGrade` rather than
  // the declared `text-readability.fleschKincaidGrade`. Neither matches Python's textstat:
  // over the fixture corpus the declared library is out by 1.03 grade levels on average
  // and the hand-rolled one by 0.54, so closing this gap alone does not give parity.
  VocabularyComplexityEvaluator.metadata.id,
]);

/**
 * Evaluators whose schema rejects the values its own contract fixtures record.
 */
const FIXTURE_VALUE_GAPS = new Set<string>([
  // Each fixture pins one rubric dimension's label (`{ dimension, label, score }`), not a
  // top-level output field, so `expected` cannot match the `dimension_ratings` payload.
  // How these fixtures assert a single dimension is open on the contract PR (#485).
  ClassroomReadinessEvaluator.metadata.id,
  SubjectMatterAccuracyEvaluator.metadata.id,
]);

/**
 * The Zod schema each evaluator actually sends to the model.
 *
 * This is the side of the comparison the suite was missing: the contract says what the
 * payload should be, and only this says what it is.
 *
 * Math Standards Alignment is absent deliberately — its payload is assembled from
 * per-component results rather than being one model output, so there is no single
 * schema to compare.
 */
const SDK_OUTPUT_SCHEMAS: Record<string, { shape: Record<string, unknown> }> = {
  // The response schema, not the output schema: the model fills in the x-model-only fields too.
  [GraphicsComplexityEvaluator.metadata.id]: GraphicsComplexityResponseSchema,
  [GraphicsAccuracyEvaluator.metadata.id]: GraphicsAccuracyOutputSchema,
  [ClassroomReadinessEvaluator.metadata.id]: ClassroomReadinessOutputSchema,
  [SubjectMatterAccuracyEvaluator.metadata.id]: SubjectMatterAccuracyOutputSchema,
  [RevisionAccuracyEvaluator.metadata.id]: RevisionAccuracyOutputSchema,
  [RevisionActionabilityEvaluator.metadata.id]: RevisionActionabilityOutputSchema,
  [RevisionManageabilityEvaluator.metadata.id]: RevisionManageabilityOutputSchema,
  [StrengthAcknowledgmentEvaluator.metadata.id]: StrengthAcknowledgmentOutputSchema,
  [StudentResponseSpecificityEvaluator.metadata.id]: StudentResponseSpecificityOutputSchema,
  [ToneAppropriatenessEvaluator.metadata.id]: ToneAppropriatenessOutputSchema,
  [WithholdingAnswersEvaluator.metadata.id]: WithholdingAnswersOutputSchema,
  [CriticalThinkingEvaluator.metadata.id]: CriticalThinkingOutputSchema,
  [BackgroundKnowledgeDemandsEvaluator.metadata.id]: BackgroundKnowledgeDemandsOutputSchema,
  [GradeLevelAppropriatenessEvaluator.metadata.id]: GradeLevelAppropriatenessOutputSchema,
  [MeaningComplexityEvaluator.metadata.id]: MeaningComplexityOutputSchema,
  [MeaningDirectnessEvaluator.metadata.id]: MeaningDirectnessOutputSchema,
  [OrganizationalStructureEvaluator.metadata.id]: OrganizationalStructureOutputSchema,
  [PurposeClarityEvaluator.metadata.id]: PurposeClarityOutputSchema,
  [ReferenceKnowledgeDemandsEvaluator.metadata.id]: ReferenceKnowledgeDemandsOutputSchema,
  [VocabularyComplexityEvaluator.metadata.id]: VocabularyComplexityOutputSchema,
  [SentenceStructureEvaluator.metadata.id]: SentenceStructureOutputSchema,
};


// ---------------------------------------------------------------------------
// Contract loading
// ---------------------------------------------------------------------------

const REPO_ROOT = join(process.cwd(), '..', '..');

interface Contract {
  dir: string;
  config: {
    evaluator: {
      id: string;
      stable_id: string;
      id_history?: string[];
      name: string;
      description: string;
      supported_grades: string[];
    };
    steps: Array<{
      id: string;
      condition?: { input: string; in: (string | number)[] };
      model: { provider: string; name: string };
      generation?: { temperature?: number };
      optional?: boolean;
    }>;
    preprocessing?: Array<{
      id: string;
      implementation?: {
        typescript?: {
          library: string;
          function: string;
          post_transform?: { type: string; precision?: number };
        };
      };
    }>;
    outcome?: { score: string; reasoning: string };
  };
  inputSchema: { properties: Record<string, Record<string, unknown>>; required?: string[] };
  outputSchema: {
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    $defs?: Record<string, Record<string, unknown>>;
  };
}

function contractFor(id: string): Contract {
  const dir = join(REPO_ROOT, 'evals', ...id.split('.').map((s) => s.replace(/_/g, '-')));
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf-8'));
  return {
    dir,
    config: read('config.json'),
    inputSchema: read('input_schema.json'),
    outputSchema: read('output_schema.json'),
  };
}

/** Inverted for a known gap, so a fix cannot pass without the entry being removed. */
function expectAgainstContract(
  isKnownGap: boolean,
  actual: unknown,
  expected: unknown,
  what: string,
): void {
  if (isKnownGap) {
    expect(
      actual,
      `${what}: this is on the known-gap allowlist but now matches the contract — delete its entry`,
    ).not.toEqual(expected);
  } else {
    expect(actual, what).toEqual(expected);
  }
}

const cases = EVALUATORS.map((E) => ({ name: E.metadata.name, E }));

/**
 * How to run each text-taking evaluator with inputs its contract accepts.
 *
 * Math is absent: its inputs are a question and a standard code, and it calls the
 * Knowledge Graph before any model. Naming inputs will make this map derivable.
 */
/** Stands in for the teacher comment the feedback family judges. */
const FEEDBACK_TEXT = 'Try adding a topic sentence so the reader knows your argument.';

/** A real figure from the contract's own fixtures, so the image loader runs on real bytes. */
const FIXTURE_IMAGE = join(
  REPO_ROOT,
  'evals/graphics/math/graphics-accuracy/images/apples-in-baskets.png',
);

/** A valid three-page PDF from the SDK's own test fixtures, so the PDF loader runs on real bytes. */
const FIXTURE_PDF = join(REPO_ROOT, 'sdks/typescript/tests/fixtures/pdfs/3-pages.pdf');

const INVOKE: Record<string, (E: EvaluatorClass, text: string) => Promise<unknown>> = {
  // These take no free text: a PDF and two enumerated choices.
  [ClassroomReadinessEvaluator.metadata.id]: (E) =>
    construct(E).evaluate({ resource_pdf_paths: [FIXTURE_PDF], subject: 'math', grade_level: '6' }),
  [SubjectMatterAccuracyEvaluator.metadata.id]: (E) =>
    construct(E).evaluate({ resource_pdf_paths: [FIXTURE_PDF], subject: 'math', grade_level: '6' }),
  [GraphicsAccuracyEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ image_paths: [FIXTURE_IMAGE], claim: text }),
  [GraphicsComplexityEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ text, grade_level: '5', image_paths: [FIXTURE_IMAGE] }),
  [GLA_ID]: (E, text) => construct(E).evaluate({ text }),
  [BKD_ID]: (E, text) => construct(E).evaluate({ text, grade_level: '5' }),
  [MeaningComplexityEvaluator.metadata.id]: (E, text) => construct(E).evaluate({ text, grade_level: '4' }),
  [MD_ID]: (E, text) => construct(E).evaluate({ text, grade_level: '5' }),
  [OrganizationalStructureEvaluator.metadata.id]: (E, text) => construct(E).evaluate({ text, grade_level: '5' }),
  [PurposeClarityEvaluator.metadata.id]: (E, text) => construct(E).evaluate({ text, grade_level: '5' }),
  [ReferenceKnowledgeDemandsEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ text, grade_level: '5' }),
  [SENTENCE_ID]: (E, text) => construct(E).evaluate({ text, grade_level: '5' }),
  [VocabularyComplexityEvaluator.metadata.id]: (E, text) => construct(E).evaluate({ text, grade_level: '5' }),
  [RevisionAccuracyEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [RevisionActionabilityEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [RevisionManageabilityEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [StrengthAcknowledgmentEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [StudentResponseSpecificityEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [ToneAppropriatenessEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [WithholdingAnswersEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({ student_text: text, feedback_text: FEEDBACK_TEXT }),
  [CriticalThinkingEvaluator.metadata.id]: (E, text) =>
    construct(E).evaluate({
      assignment_text: 'Using the sources, argue whether your town should limit cars downtown.',
      source_passages: CRITICAL_THINKING_PASSAGES,
      essay_text: text,
    }),
};

/**
 * Evaluators with more than one step.
 *
 * The temperature check needs each step's own response stubbed to its own shape, so it
 * skips these. The minimum-length check does not: validation runs before any LLM call.
 */
const MULTI_STEP = new Set<string>([SENTENCE_ID, VocabularyComplexityEvaluator.metadata.id]);

/** The passages the Critical Thinking invoke passes, so a length check can expect this count. */
const CRITICAL_THINKING_PASSAGES = [{ text: 'A passage.' }, { text: 'Another passage.' }];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function construct(E: EvaluatorClass): any {
  return new (E as unknown as new (c: Record<string, unknown>) => unknown)({
    googleApiKey: 'k',
    openaiApiKey: 'k',
    anthropicApiKey: 'k',
    learningCommonsApiKey: 'k',
    telemetry: false,
  });
}

const invocableCases = cases.filter(({ E }) => INVOKE[E.metadata.id]);

describe('the INVOKE map', () => {
  it('covers every evaluator except Math Standards Alignment', () => {
    // An evaluator missing from INVOKE silently drops out of every runtime contract
    // check below (preprocessing, temperature, requested and returned fields), so
    // fail here instead. Math Standards Alignment takes items and a jurisdiction
    // rather than one text, and is covered by its own suites.
    const missing = cases.filter(({ E }) => !INVOKE[E.metadata.id] && E.metadata.id !== MATH_ID);
    expect(missing.map(({ name }) => name)).toEqual([]);
  });
});
const singleStepCases = invocableCases.filter(({ E }) => !MULTI_STEP.has(E.metadata.id));

describe('every evaluator has a contract at the derived path', () => {
  it.each(cases)('$name', ({ E }) => {
    const dir = join(
      REPO_ROOT,
      'evals',
      ...E.metadata.id.split('.').map((s) => s.replace(/_/g, '-')),
    );

    expect(existsSync(join(dir, 'config.json')), `no contract at ${dir}`).toBe(true);
  });
});

describe('evaluator and schema modules sit at the derived path', () => {
  // The module's location is derived from its id by the same rule as its contract's, so
  // a contract that moves takes its module with it and neither can drift from the other.
  // It also removes a collision: two evaluators can share a last id segment.
  //
  // Not covered by the compiler: a module moved *with* its imports fixed typechecks
  // cleanly, and only this notices.
  it.each(cases)('$name', ({ E }) => {
    const relative = E.metadata.id.split('.').map((s) => s.replace(/_/g, '-'));

    for (const kind of ['evaluators', 'schemas']) {
      const module = join(process.cwd(), 'src', kind, ...relative) + '.ts';

      expect(existsSync(module), `no ${kind} module at ${module}`).toBe(true);
    }
  });
});

describe('the payload type is named after the evaluator', () => {
  // A caller reads the payload out of EvaluationResult<T>, so T is public API and needs a
  // name they can import. Deriving it from the evaluator's own name is what makes that
  // predictable, and it is the name the generator emits.
  //
  // Type names are erased at runtime, so this checks the schema export they come from.
  it.each(cases)('$name', ({ E }) => {
    const relative = E.metadata.id.split('.').map((s) => s.replace(/_/g, '-'));
    const module = join(process.cwd(), 'src', 'schemas', ...relative) + '.ts';
    const source = readFileSync(module, 'utf-8');

    const className = relative[relative.length - 1]
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('');

    const declaresSchema = source.includes(`export const ${className}OutputSchema`);
    const declaresResult = source.includes(`export type ${className}Result`);

    if (RESULT_NAME_GAPS.has(E.metadata.id)) {
      expect(
        declaresSchema && declaresResult,
        `${E.metadata.name} now names its payload after itself — drop it from RESULT_NAME_GAPS`,
      ).toBe(false);
      return;
    }

    expect(declaresSchema, `${module} does not export ${className}OutputSchema`).toBe(true);
    expect(declaresResult, `${module} does not export ${className}Result`).toBe(true);

    // Declaring it is not the same as publishing it. Nine of the fifteen schemas reached the
    // barrel and six did not, so callers of those six dimensions had no runtime schema at
    // all — and nothing here noticed, because this test only ever read the schema module.
    expect(
      `${className}OutputSchema` in packageRoot,
      `${className}OutputSchema is declared but not exported from the package`,
    ).toBe(true);
  });
});

describe('identity matches the contract', () => {
  it.each(cases)('$name', ({ E }) => {
    const { config } = contractFor(E.metadata.id);

    expect(E.metadata.id).toBe(config.evaluator.id);
    expect(E.metadata.stableId).toBe(config.evaluator.stable_id);
    expect(E.metadata.idHistory).toEqual(config.evaluator.id_history ?? []);
    expect(E.metadata.name).toBe(config.evaluator.name);
    expect(E.metadata.description).toBe(config.evaluator.description);
  });
});

describe('supported grades match the contract', () => {
  it.each(cases)('$name', ({ E }) => {
    const { config } = contractFor(E.metadata.id);

    // What the evaluator targets, which the contract states outright rather than implying.
    // The grade input's enum is a different question -- the set a caller may pass -- and it
    // is absent for the evaluators that take no grade, which is why deriving this field
    // from it published `[]` for eight of them.
    expectAgainstContract(
      GRADE_GAPS.has(E.metadata.id),
      [...E.metadata.supportedGrades],
      config.evaluator.supported_grades,
      `${E.metadata.name} supportedGrades vs the grades its contract declares`,
    );
  });

  // The two are separate fields with separate jobs, and `config.schema.json` requires them
  // to agree wherever both exist: "when the evaluator accepts one,
  // `input_schema.properties.grade_level.enum` is the accepted set and the two must agree".
  // Nothing checked that directly, so the field the SDK no longer reads could drift.
  it.each(cases)('$name accepts exactly the grades it declares support for', ({ E }) => {
    const { config, inputSchema } = contractFor(E.metadata.id);
    const accepted = inputSchema.properties.grade_level?.enum as string[] | undefined;

    if (accepted === undefined) return;

    expect(
      [...accepted].sort(),
      `${E.metadata.name}: grade_level enum vs evaluator.supported_grades`,
    ).toEqual([...config.evaluator.supported_grades].sort());
  });
});

describe('declared providers match the contract steps', () => {
  it.each(cases)('$name', ({ E }) => {
    const { config } = contractFor(E.metadata.id);
    const declared = new Set(
      config.steps.filter((s) => !s.optional).map((s) => s.model.provider),
    );

    for (const provider of E.metadata.defaultProviders) {
      expect(
        declared.has(provider),
        `${E.metadata.name} declares defaultProvider "${provider}" that no non-optional step uses`,
      ).toBe(true);
    }
  });
});

describe('the schema the SDK sends matches the contract', () => {
  const withSchema = cases.filter(({ E }) => SDK_OUTPUT_SCHEMAS[E.metadata.id]);

  it('covers every evaluator that sends a single schema', () => {
    // Guards the map above from silently falling behind the evaluator list.
    expect(withSchema.length).toBe(EVALUATORS.length - 1);
  });

  it.each(withSchema)('$name', ({ E }) => {
    const { outputSchema } = contractFor(E.metadata.id);
    const sentFields = Object.keys(SDK_OUTPUT_SCHEMAS[E.metadata.id].shape).sort();
    const declared = Object.keys(outputSchema.properties).sort();

    expect(sentFields, `${E.metadata.name} sent payload fields`).toEqual(declared);
  });

  // Field names are only half of it: a field can carry the right name and offer the model
  // the wrong choices. `11-CCR` for a contract declaring `11-12` passed the check above.
  it.each(withSchema)('$name enum values', ({ E }) => {
    const { outputSchema } = contractFor(E.metadata.id);
    const defs = (outputSchema.$defs ?? {}) as Record<string, { enum?: unknown[] }>;
    const shape = SDK_OUTPUT_SCHEMAS[E.metadata.id].shape as Record<string, unknown>;

    const mismatched = Object.entries(outputSchema.properties).flatMap(([field, spec]) => {
      const ref = typeof spec.$ref === 'string' ? spec.$ref.replace('#/$defs/', '') : undefined;
      const declared = (ref ? defs[ref]?.enum : (spec as { enum?: unknown[] }).enum) as
        | unknown[]
        | undefined;
      if (!declared) return [];

      const options = (shape[field] as { options?: unknown[] } | undefined)?.options;
      if (!options) {
        return [`${field}: schema offers no choices, contract declares ${declared.length}`];
      }

      // A string enum becomes z.enum, whose options are the values. An integer enum
      // cannot — Zod enums are strings — so it becomes a union of z.literal, whose
      // options are the literal schemas. Both have to compare against the contract.
      const sent = options.map((option) =>
        option !== null && typeof option === 'object'
          ? (option as { value: unknown }).value
          : option,
      );

      const same = sent.length === declared.length && sent.every((v, i) => v === declared[i]);
      return same
        ? []
        : [`${field}: sent ${JSON.stringify(sent)}, declared ${JSON.stringify(declared)}`];
    });

    if (ENUM_VALUE_GAPS.has(E.metadata.id)) {
      expect(
        mismatched,
        `${E.metadata.name} now offers the declared values — drop it from ENUM_VALUE_GAPS`,
      ).not.toEqual([]);
      return;
    }

    expect(mismatched, `${E.metadata.name} offers values its contract does not declare`).toEqual(
      [],
    );
  });
});

describe('the schema accepts the values the contract fixtures record', () => {
  // The comparison above matches field *names*. This checks the values: a fixture's
  // `expected` is what the model returned for a real input, so a schema that rejects it
  // is a schema the model cannot satisfy.
  //
  // Unit tests cannot catch this — they mock the provider, so the payload is passed
  // through without ever meeting the schema.
  const withSchema = cases.filter(({ E }) => SDK_OUTPUT_SCHEMAS[E.metadata.id]);

  it.each(withSchema)('$name', ({ E }) => {
    const { dir } = contractFor(E.metadata.id);
    const fixtures = JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf-8')) as Array<{
      id: string;
      expected: Record<string, unknown>;
    }>;
    const shape = SDK_OUTPUT_SCHEMAS[E.metadata.id].shape as Record<
      string,
      { safeParse(value: unknown): { success: boolean } }
    >;

    // A field the schema does not have is a failure, not something to skip: the contract
    // recorded the model returning it. Whole-object parsing is not an option here — every
    // `expected` is a partial assertion, missing between one and five required fields.
    const rejected = fixtures.flatMap(({ id, expected }) =>
      Object.entries(expected).flatMap(([field, value]) => {
        const fieldSchema = shape[field];
        if (!fieldSchema) return [`${id}: ${field} is absent from the schema`];
        if (!fieldSchema.safeParse(value).success) {
          return [`${id}: ${field}=${JSON.stringify(value)}`];
        }
        return [];
      }),
    );

    if (FIXTURE_VALUE_GAPS.has(E.metadata.id)) {
      expect(
        rejected,
        `${E.metadata.name} now accepts its fixtures — drop it from FIXTURE_VALUE_GAPS`,
      ).not.toEqual([]);
      return;
    }

    expect(rejected, `${E.metadata.name} rejects its own contract fixtures`).toEqual([]);
  });
});

describe('readOutcome finds a verdict in the payload the SDK actually returns', () => {
  const withSchema = cases.filter(({ E }) => SDK_OUTPUT_SCHEMAS[E.metadata.id]);

  it.each(withSchema)('$name', ({ E }) => {
    // Built from the SDK's own schema, so an override that stops matching what the SDK
    // sends fails here. Building it from the contract instead hid exactly that.
    const shape = SDK_OUTPUT_SCHEMAS[E.metadata.id].shape;
    const payload: Record<string, unknown> = {};
    for (const [field, spec] of Object.entries(shape)) {
      const options = (spec as { options?: unknown[] }).options;
      payload[field] = options ? options[0] : `stub ${field}`;
    }

    const envelope = {
      evaluator: E.metadata.id,
      result: payload,
      metadata: {
        model: 'stub:model',
        processingTimeMs: 0,
        tokenUsage: { inputTokens: 0, outputTokens: 0 },
      },
    } as EvaluationResult;

    // Read from the contract, not from metadata: this asserts the declaration and the
    // payload agree, which is exactly what would drift.
    const { outcome } = contractFor(E.metadata.id).config;

    // An evaluator whose output is not one judgement (the instructional-materials ones rate
    // each rubric dimension) declares no outcome, and reports get an absent score.
    if (!outcome) {
      expect(readOutcome(envelope, outcome).score).toBeUndefined();
      return;
    }
    expect(
      readOutcome(envelope, outcome).score,
      `${E.metadata.name}: the payload the SDK returns has no ${outcome?.score ?? 'declared verdict'}`,
    ).toBeDefined();
  });
});

describe('constructed models match the contract', () => {
  beforeEach(() => {
    constructed.length = 0;
  });

  it.each(cases)('$name', ({ E }) => {
    const { config } = contractFor(E.metadata.id);

    // Every key, so no evaluator fails construction for an unrelated reason.
    new (E as unknown as new (c: Record<string, unknown>) => unknown)({
      googleApiKey: 'k',
      openaiApiKey: 'k',
      anthropicApiKey: 'k',
      learningCommonsApiKey: 'k',
      telemetry: false,
    });

    // A deduped set, so this cannot see which step got which model. Swapping the two
    // grade-conditioned models in vocabulary-complexity would pass here — the
    // temperature check below is per-call but skips multi-step evaluators, so that
    // binding is only covered once the runner drives steps from the contract.
    const asked = [...new Set(constructed.map((c) => `${c.type}:${c.model}`))].sort();
    const declared = [
      ...new Set(config.steps.map((s) => `${s.model.provider}:${s.model.name}`)),
    ].sort();

    expectAgainstContract(
      MODEL_GAPS.has(E.metadata.id),
      asked,
      declared,
      `${E.metadata.name} models`,
    );
  });
});

/**
 * The report data a generated HTML file ships, parsed back out of it.
 *
 * The marker is asserted rather than assumed: absent, `indexOf` gives -1 and the slice
 * reaches `JSON.parse` as garbage, so the failure would name a syntax error instead of the
 * marker that moved. `injectReportData` names it on the write side for the same reason.
 */
interface ParsedReport {
  meta: Record<string, string[] | undefined>;
  fullResults: { rows: Record<string, unknown>[] };
}

function parseReportData(html: string): ParsedReport {
  const marker = 'var REPORT_DATA = ';
  const at = html.indexOf(marker);
  expect(at, `"${marker}" not found in the generated report`).toBeGreaterThan(-1);

  const line = html.slice(at + marker.length, html.indexOf('\n', at));
  return JSON.parse(line.endsWith(';') ? line.slice(0, -1) : line);
}

/**
 * The `meta` the text-complexity report actually ships. Read from the emitted file rather
 * than from the formatter's inputs, so the assertion covers the injection too.
 */
function reportMetaFor(evaluatorIds: string[]): Record<string, string[] | undefined> {
  const output = {
    results: [],
    summary: { totalTasks: 0, successful: 0, failed: 0, durationMs: 1, resultsPerEvaluator: {} },
  } as unknown as BatchOutput;

  const meta = {
    reportId: 'r',
    generatedAt: 'now',
    csvPath: '/tmp/in.csv',
    totalInputRows: 0,
    groupId: QTC_FAMILY.id,
    evaluatorIds,
    evaluatorNames: evaluatorIds,
  } as unknown as ReportMeta;

  return parseReportData(formatAsHTML(output, meta)).meta;
}

describe('the report recognises every grade band the contract declares', () => {
  const glaContract = contractFor(GLA_ID);
  const bands = ((glaContract.outputSchema.$defs?.GradeBand as { enum?: string[] })?.enum ??
    []) as string[];

  it.each(bands.map((band) => ({ band })))('%s', ({ band }) => {
    const output = {
      results: [
        {
          rowIndex: 1,
          text: 'Sample text.',
          gradeLevel: band.split('-')[0],
          evaluatorId: GLA_ID,
          status: 'success',
          score: band,
          reasoning: 'r',
          processingTimeMs: 1,
          originalRow: { text: 'Sample text.', grade_level: band.split('-')[0] },
        },
      ],
      summary: {
        totalTasks: 1,
        successful: 1,
        failed: 0,
        durationMs: 1,
        resultsPerEvaluator: {},
      },
    } as unknown as BatchOutput;

    const meta = {
      reportId: 'r',
      generatedAt: 'now',
      csvPath: '/tmp/in.csv',
      totalInputRows: 1,
      groupId: 'text-complexity',
      evaluatorIds: [GLA_ID],
      evaluatorNames: ['GLA'],
    } as unknown as ReportMeta;

    const data = parseReportData(formatAsHTML(output, meta));

    // A grade inside the band must read as on-band. An unresolved band indexes to -1,
    // which the report renders as the verdict "Off Target" — a plausible-looking answer.
    expectAgainstContract(
      BAND_GAPS.has(band),
      data.fullResults.rows[0].__gla_status,
      'On Band',
      `GLA band "${band}" resolved by the report`,
    );
  });
});

describe('the report can order every family member', () => {
  // The order now travels with the report data, derived from the family definition, so
  // membership cannot drift. What can still break is the wiring: the template reading a
  // literal again, or the formatter not emitting the field. A member the report cannot
  // order sorts to index 999 and lands in arbitrary order — visible only to someone
  // reading the report, which is why this is asserted rather than left to review.
  const template = readFileSync(join(process.cwd(), 'src/batch/report-template.html'), 'utf-8');

  it('takes its ordering from the report data, not a literal in the template', () => {
    expect(template).toContain('REPORT_DATA.meta.evaluatorOrder');
  });

  it('has no second copy of the order to fall out of step', () => {
    // A literal list of ids next to EVALUATOR_ORDER is what this change removed; the
    // mock's own copy is exempt because it stands in for absent data, not for the order.
    const at = template.indexOf('const EVALUATOR_ORDER');
    const declaration = template.slice(at, template.indexOf(';', at));
    expect(declaration).not.toMatch(/text_complexity\./);
  });

  // Only the text-complexity family renders this template: standards has its own report
  // and the feedback family has none yet, so neither consults this ordering.
  //
  // Asserted once, not per member: the emitted order and the family definition are the
  // same list, so there is no independent expectation to compare a member against. What
  // this does catch is the formatter omitting or truncating the field, which is what
  // would put a member back at index 999.
  it('ships every family member in the order the family declares', () => {
    const emitted = reportMetaFor(QTC_FAMILY.members.map((m) => m.id)).evaluatorOrder;

    expect(emitted).toEqual(QTC_FAMILY.members.map((m) => m.id));
  });
});

describe('the reported model matches the contract steps that apply', () => {
  // A step can be conditional on an input, so which model runs depends on that input and
  // the reported model has to follow. Every other invocation in this suite passes
  // grade_level '5', which is why a conditional branch reporting the wrong model survived.
  //
  // Derived from the contract, so an evaluator that gains a conditional step is covered
  // without touching this test.
  const perGrade = cases.flatMap(({ name, E }) => {
    if (!INVOKE[E.metadata.id]) return [];
    const { config } = contractFor(E.metadata.id);
    const grades = [
      ...new Set(config.steps.flatMap((step) => (step.condition?.in ?? []).map(String))),
    ];
    return grades.map((grade) => ({ name, E, grade }));
  });

  it('finds at least one conditional step to exercise', () => {
    // If this fails the suite below is vacuous — either the contracts lost their
    // conditions or the derivation above stopped matching them.
    expect(perGrade.length).toBeGreaterThan(0);
  });

  it.each(perGrade)('$name at grade $grade', async ({ E, grade }) => {
    const { config } = contractFor(E.metadata.id);
    const applies = (step: (typeof config.steps)[number]) =>
      !step.condition ||
      (step.condition.input === 'grade_level' && step.condition.in.map(String).includes(grade));

    const applicable = config.steps
      .filter(applies)
      .map((step) => `${step.model.provider}:${step.model.name}`);
    // Vocabulary Complexity reports every model it called: steps that share a model report
    // it once, in run order (SPEC §3.4). Sentence Structure comes from the multi-step
    // factory, whose envelope names one: the step that produced the result.
    const expected =
      E.metadata.id === SENTENCE_ID
        ? applicable[applicable.length - 1]
        : [...new Set(applicable)].join('+');

    const result = (await construct(E).evaluate({
      text: 'The storm gathered offshore and the harbour emptied before dusk.',
      grade_level: grade,
    })) as { metadata: { model: string } };

    expect(result.metadata.model, `${E.metadata.name} at grade ${grade}`).toBe(expected);
  });
});

describe('every declared preprocessing value reaches the prompt', () => {
  // Preprocessing feeds a number into a sha256-pinned prompt, so a step that silently
  // stops running, or runs a different implementation, changes what the model is asked
  // without changing anything a schema or a hash would notice.
  const withPreprocessing = cases.filter(({ E }) => {
    if (!INVOKE[E.metadata.id]) return false;
    // Sentence Structure's declared libraries (compromise+syllable, raw-loader, custom)
    // have no adapter in runPreprocessingStep, so this check cannot recompute its values.
    if (E.metadata.id === SENTENCE_ID) return false;
    return (contractFor(E.metadata.id).config.preprocessing ?? []).length > 0;
  });

  it('finds evaluators with declared preprocessing', () => {
    expect(withPreprocessing.length).toBeGreaterThan(0);
  });

  const TEXT =
    'A thousand years ago boys and girls did not learn to read. Books were scarce and ' +
    'precious, and only a few men could read them. Each book was written by hand.';

  it.each(withPreprocessing)('$name', async ({ E }) => {
    const { config } = contractFor(E.metadata.id);
    llmCalls.length = 0;

    await INVOKE[E.metadata.id](E, TEXT);

    const prompts = llmCalls.flatMap((c) => (c.messages ?? []).map((m) => m.content)).join('\n');

    const missing = (config.preprocessing ?? [])
      .flatMap((step) => {
        const impl = step.implementation?.typescript;
        if (!impl) return [];
        // A length computation counts the caller's list. Running it on the essay text
        // would be a character count, which is not what the prompt binds.
        const value =
          impl.library === 'builtins' && impl.function === 'length'
            ? String(CRITICAL_THINKING_PASSAGES.length)
            : String(runPreprocessingStep(TEXT, impl));
        return prompts.includes(value) ? [] : [step];
      })
      .map((step) => step.id);

    if (PREPROCESSING_GAPS.has(E.metadata.id)) {
      expect(
        missing,
        `${E.metadata.name} now matches its declared preprocessing — drop it from PREPROCESSING_GAPS`,
      ).not.toEqual([]);
      return;
    }

    expect(missing, `${E.metadata.name}: declared preprocessing absent from the prompt`).toEqual([]);
    // A placeholder left in the prompt means substitution silently did not happen.
    expect(prompts, `${E.metadata.name}: unsubstituted placeholder`).not.toMatch(/\{[a-z_]+\}/);
  });
});

describe('the temperature sent matches the contract', () => {
  beforeEach(() => {
    llmCalls.length = 0;
  });

  it.each(singleStepCases)('$name', async ({ E }) => {
    const { config } = contractFor(E.metadata.id);
    await INVOKE[E.metadata.id](E, 'A sentence long enough to pass validation.');

    expect(llmCalls, `${E.metadata.name} made no LLM call`).toHaveLength(1);

    expectAgainstContract(
      TEMPERATURE_GAPS.has(E.metadata.id),
      llmCalls[0].temperature,
      config.steps[0].generation?.temperature,
      `${E.metadata.name} temperature`,
    );
  });
});

describe('the model is asked for every output field, and the caller gets the unmarked ones', () => {
  // An `x-model-only` field must be filled in by the model and stripped by the SDK. An
  // evaluator that sent its caller-facing schema instead would never ask for the working
  // fields its score is built from, and the result would look no different.
  beforeEach(() => {
    llmCalls.length = 0;
  });

  it.each(singleStepCases)('$name', async ({ E }) => {
    const properties = contractFor(E.metadata.id).outputSchema.properties as Record<
      string,
      { 'x-model-only'?: boolean }
    >;
    const declared = Object.keys(properties).sort();
    const returned = declared.filter((field) => properties[field]['x-model-only'] !== true);

    const { result } = (await INVOKE[E.metadata.id](E, 'A sentence long enough to pass validation.')) as EvaluationResult;

    expect(Object.keys(llmCalls[0].schema?.shape ?? {}).sort(), `${E.metadata.name} asked the model for`).toEqual(declared);
    expect(Object.keys(result as object).sort(), `${E.metadata.name} returned`).toEqual(returned);
  });
});

describe('a declared minimum length is enforced', () => {
  const withMinimum = invocableCases
    .map(({ name, E }) => {
      const { inputSchema } = contractFor(E.metadata.id);
      const min = inputSchema.properties.text?.minLength as number | undefined;
      return { name, E, min };
    })
    .filter((c): c is { name: string; E: EvaluatorClass; min: number } => (c.min ?? 0) > 1);

  it.each(withMinimum)('$name', async ({ E, min }) => {
    // One character short of what the contract declares. Asserting on rejection rather
    // than on the numbers is what lets this self-clean: comparing declared bounds to
    // the SDK's global pair would keep differing however the SDK behaved.
    const tooShort = 'a'.repeat(min - 1);
    const failure = await INVOKE[E.metadata.id](E, tooShort).then(
      () => undefined,
      (error: unknown) => error,
    );
    const rejectedForLength = failure instanceof InputValidationError;

    // Asserting on the error type, not on whether the call resolved: a stubbed provider
    // can fail an evaluation for reasons that have nothing to do with validation.
    expect(
      rejectedForLength,
      `${E.metadata.name} accepts text shorter than the minLength ${min} its contract declares`,
    ).toBe(true);
  });
});

describe('the public surface offers no value a contract does not declare', () => {
  // `TextComplexityLevel` shipped a Title Case enum — 'Slightly complex' — while every
  // contract declares snake_case. Nothing read it, so nothing failed; the only cost fell on
  // callers who typed against it and got values no evaluator returns. This catches the next
  // one at the point it is exported rather than after it ships.
  const declaredValues = new Set<string>();
  for (const { E } of cases) {
    const { outputSchema } = contractFor(E.metadata.id);
    const collect = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(collect);
        return;
      }
      if (node === null || typeof node !== 'object') return;
      const record = node as Record<string, unknown>;
      if (Array.isArray(record.enum)) {
        for (const value of record.enum) if (typeof value === 'string') declaredValues.add(value);
      }
      Object.values(record).forEach(collect);
    };
    collect(outputSchema);
  }

  it('found the values the contracts declare', () => {
    // Without this the assertion below passes for an empty set.
    expect(declaredValues.size).toBeGreaterThan(5);
    expect(declaredValues).toContain('slightly_complex');
  });

  it('exports no verdict-shaped value the contracts never use', async () => {
    const surface = (await import('../../src/index.js')) as Record<string, unknown>;

    // A Zod enum on the public surface whose options describe a verdict must offer the
    // values the contracts declare. Anything else is a spelling only the SDK believes in.
    const offenders: string[] = [];
    for (const [name, exported] of Object.entries(surface)) {
      const options = (exported as { options?: unknown })?.options;
      if (!Array.isArray(options) || options.length === 0) continue;
      if (!options.every((o): o is string => typeof o === 'string')) continue;

      const unknownValues = options.filter((o) => !declaredValues.has(o));
      // Only flag an enum that looks like a verdict: every value unknown to every
      // contract, while a case-folded form of one is declared.
      const looksLikeVerdict = unknownValues.length === options.length &&
        options.some((o) => declaredValues.has(o.toLowerCase().replace(/ /g, '_')));
      if (looksLikeVerdict) offenders.push(`${name}: ${options.join(', ')}`);
    }

    expect(offenders, 'these export values no contract declares').toEqual([]);
  });
});
