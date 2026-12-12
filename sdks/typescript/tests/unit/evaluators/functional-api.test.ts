import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  evaluateMeaningComplexity,
  evaluateMeaningDirectness,
  evaluateGradeLevelAppropriateness,
  evaluateReferenceKnowledgeDemands,
  evaluateOrganizationalStructure,
  evaluatePurposeClarity,
  evaluateSentenceStructure,
  evaluateBackgroundKnowledgeDemands,
  evaluateVocabularyComplexity,
  evaluateRevisionAccuracy,
  evaluateRevisionActionability,
  evaluateRevisionManageability,
  evaluateStrengthAcknowledgment,
  evaluateStudentResponseSpecificity,
  evaluateToneAppropriateness,
  evaluateWithholdingAnswers,
  evaluateCriticalThinking,
  evaluateClassroomReadiness,
  evaluateSubjectMatterAccuracy,
} from '../../../src/evaluators/index.js';
import type { LLMProvider } from '../../../src/providers/base.js';
import { join } from 'node:path';
import {
  CLASSROOM_READINESS_RUBRIC,
  SUBJECT_MATTER_ACCURACY_RUBRIC,
} from '../../../src/evaluators/instructional-materials/multisubject/rubric.js';

/**
 * The functional wrappers are public API — every one is re-exported from the
 * package root — but nothing exercised them, so a wrapper passing the wrong
 * argument through to its evaluator would have shipped unnoticed.
 */

const mockProvider: LLMProvider = {
  label: 'google:gemini-3-flash-preview',
  // The instructional-materials evaluators attach a PDF and refuse a provider that can't.
  supportsAttachments: true,
  supportsPdfAttachments: true,
  generateStructured: vi.fn(),
  generateText: vi.fn(),
};

vi.mock('../../../src/providers/index.js', () => ({
  createProvider: vi.fn(() => mockProvider),
}));

vi.mock('../../../src/telemetry/client.js', () => ({
  TelemetryClient: class MockTelemetryClient {
    send = vi.fn().mockResolvedValue(undefined);
  },
}));

// Superset of every evaluator's output shape, so one stub serves all of them.
const RESPONSE = {
  data: {
    complexity_score: 'very_complex',
    grade_band: '6-8',
    alternative_grade_band: '9-10',
    scaffolding_needed: 'none',
    reasoning: 'because',
    grade_context: 'above grade',
    details: { detailed_summary: [], adjustment_and_scaffolding: [], recommended_use_cases: [] },
    assumption: 'students know this',
    // Sentence Structure computes engineered features from its first-stage
    // output, so every count it divides by has to be present and non-zero.
    num_sentences: 2,
    num_words: 20,
    flesch_kincaid_grade: 9.1,
    sentence_word_counts: [12, 8],
    num_simple_sentences: 1,
    num_compound_sentences: 1,
    num_complex_sentences: 0,
    num_compound_complex_sentences: 0,
    num_other_sentences: 0,
    num_independent_clauses: 2,
    num_subordinate_clauses: 1,
    num_total_clauses: 3,
    num_sentences_with_subordinate: 1,
    num_sentences_with_multiple_subordinates: 0,
    num_sentences_with_embedded_clauses: 0,
    num_prepositional_phrases: 2,
    num_participle_phrases: 0,
    num_appositive_phrases: 0,
    num_simple_transitions: 1,
    num_sophisticated_transitions: 0,
    words_in_simple_sentences: 12,
    words_in_compound_sentences: 8,
    words_in_complex_sentences: 0,
    words_in_compound_complex_sentences: 0,
    words_in_other_sentences: 0,
    num_one_concept_sentences: 1,
    num_multi_concept_sentences: 1,
    num_cleft_sentences: 0,
    max_clauses_in_any_sentence: 2,
    // The feedback family's verdict.
    quality_score: 1,
  },
  model: 'gemini-3-flash-preview',
  usage: { inputTokens: 10, outputTokens: 5 },
  latencyMs: 1,
};

const TEXT =
  'The author sustains irony throughout the passage to critique the hypocrisy of civilized society.';
const GRADE_LEVEL = '10';
const CONFIG = {
  googleApiKey: 'k',
  openaiApiKey: 'k',
  anthropicApiKey: 'k',
  telemetry: false as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockProvider.generateStructured).mockResolvedValue(RESPONSE);
  vi.mocked(mockProvider.generateText).mockResolvedValue({
    text: 'plain text answer',
    usage: { inputTokens: 3, outputTokens: 2 },
    latencyMs: 1,
  });
});

describe('functional API wrappers', () => {
  // Each takes ({ text, grade_level }, config); both inputs must reach the LLM.
  it.each([
    ['evaluateMeaningDirectness', evaluateMeaningDirectness],
    ['evaluateReferenceKnowledgeDemands', evaluateReferenceKnowledgeDemands],
    ['evaluateOrganizationalStructure', evaluateOrganizationalStructure],
    ['evaluatePurposeClarity', evaluatePurposeClarity],
    ['evaluateSentenceStructure', evaluateSentenceStructure],
    ['evaluateBackgroundKnowledgeDemands', evaluateBackgroundKnowledgeDemands],
    ['evaluateVocabularyComplexity', evaluateVocabularyComplexity],
  ])('%s forwards its inputs and returns a result', async (_name, fn) => {
    const result = await (
      fn as (i: { text: string; grade_level: string }, c: typeof CONFIG) => Promise<unknown>
    )({ text: TEXT, grade_level: GRADE_LEVEL }, CONFIG);

    expect(result).toBeDefined();
    expect(mockProvider.generateStructured).toHaveBeenCalled();

    // The prompt is where a swapped or dropped argument would actually show up.
    const prompts = vi
      .mocked(mockProvider.generateStructured)
      .mock.calls.flatMap((call) => call[0].messages.map((m) => m.content))
      .join('\n');
    expect(prompts).toContain(GRADE_LEVEL);
  });

  // Grades 4-5 only, so it cannot share the grade-10 table above.
  it('evaluateMeaningComplexity forwards its inputs and returns a result', async () => {
    const result = await evaluateMeaningComplexity({ text: TEXT, grade_level: '4' }, CONFIG);

    expect(result.result.complexity_score).toBe('very_complex');
    const [call] = vi.mocked(mockProvider.generateStructured).mock.calls;
    expect(call[0].messages[1].content).toContain(TEXT);
    expect(call[0].messages[1].content).toContain('Grade: 4');
  });

  // Grade-free by design: it decides the grade level rather than being told one.
  it('evaluateGradeLevelAppropriateness takes no gradeLevel', async () => {
    const result = await evaluateGradeLevelAppropriateness({ text: TEXT }, CONFIG);

    expect(result.result.grade_band).toBe('6-8');
    expect(mockProvider.generateStructured).toHaveBeenCalledTimes(1);
  });

  it('propagates a validation failure rather than swallowing it', async () => {
    await expect(
      evaluateMeaningDirectness({ text: '', grade_level: GRADE_LEVEL }, CONFIG),
    ).rejects.toThrow(/empty|whitespace/i);
  });
});

describe('functional API wrappers — feedback family', () => {
  const STUDENT_TEXT = 'My dog is brown. He runs fast. I like him a lot.';
  const FEEDBACK_TEXT = 'Try adding a topic sentence so the reader knows your argument.';

  // These take ({ student_text, feedback_text }, config): two texts and no grade, so a
  // wrapper that dropped or swapped one would still produce a result.
  it.each([
    ['evaluateRevisionAccuracy', evaluateRevisionAccuracy],
    ['evaluateRevisionActionability', evaluateRevisionActionability],
    ['evaluateRevisionManageability', evaluateRevisionManageability],
    ['evaluateStrengthAcknowledgment', evaluateStrengthAcknowledgment],
    ['evaluateStudentResponseSpecificity', evaluateStudentResponseSpecificity],
    ['evaluateToneAppropriateness', evaluateToneAppropriateness],
    ['evaluateWithholdingAnswers', evaluateWithholdingAnswers],
  ])('%s forwards both texts and returns a result', async (_name, fn) => {
    const result = await (
      fn as (
        i: { student_text: string; feedback_text: string },
        c: typeof CONFIG,
      ) => Promise<unknown>
    )({ student_text: STUDENT_TEXT, feedback_text: FEEDBACK_TEXT }, CONFIG);

    expect(result).toBeDefined();

    const prompts = vi
      .mocked(mockProvider.generateStructured)
      .mock.calls.flatMap((call) => call[0].messages.map((m) => m.content))
      .join('\n');
    expect(prompts).toContain(STUDENT_TEXT);
    expect(prompts).toContain(FEEDBACK_TEXT);
  });
});

describe('functional API wrappers — durable skills', () => {
  const ASSIGNMENT = 'Using the sources, argue whether the town should limit cars downtown.';
  const ESSAY = 'Dear city council, the sources disagree about the cost of fewer cars.';

  it('evaluateCriticalThinking renders the passages and derives the source count', async () => {
    const result = await evaluateCriticalThinking(
      {
        assignment_text: ASSIGNMENT,
        source_passages: [
          { title: 'A Car-Free Downtown', text: 'Fewer cars, cleaner air.' },
          { text: 'Shops reported fewer customers.' },
        ],
        essay_text: ESSAY,
      },
      CONFIG,
    );

    expect(result).toBeDefined();

    const prompts = vi
      .mocked(mockProvider.generateStructured)
      .mock.calls.flatMap((call) => call[0].messages.map((m) => m.content))
      .join('\n');
    expect(prompts).toContain('Number of source passages provided: 2');
    expect(prompts).toContain('### Source 1: A Car-Free Downtown');
    expect(prompts).toContain('Fewer cars, cleaner air.');
    expect(prompts).toContain('### Source 2\n\nShops reported fewer customers.');
    expect(prompts).toContain(ASSIGNMENT);
    expect(prompts).toContain(ESSAY);
  });

  it('evaluateCriticalThinking accepts one passage and a response that omits synthesizing_sources', async () => {
    const indicator = {
      evidence: [{ quote: 'the face is a mesa', comment: 'restates the article' }],
      reasoning: 'The essay names the article and stops there.',
      rating: 'exploring' as const,
    };
    vi.mocked(mockProvider.generateStructured).mockResolvedValueOnce({
      data: {
        indicators: {
          evidence_strength: indicator,
          counterarguments: indicator,
          facts_over_opinions: indicator,
          drawing_conclusions: indicator,
        },
        reasoning: 'Median of the four ratings is exploring.',
        critical_thinking_score: 'exploring',
      },
      model: 'gemini-3-flash-preview',
      usage: { inputTokens: 10, outputTokens: 5 },
      latencyMs: 1,
    });

    const result = await evaluateCriticalThinking(
      {
        assignment_text: ASSIGNMENT,
        source_passages: [{ title: 'Unmasking the Face on Mars', text: 'The face is a mesa.' }],
        essay_text: ESSAY,
      },
      CONFIG,
    );

    expect(result.result.critical_thinking_score).toBe('exploring');
    expect(result.result.indicators.synthesizing_sources).toBeUndefined();

    const prompts = vi
      .mocked(mockProvider.generateStructured)
      .mock.calls.flatMap((call) => call[0].messages.map((m) => m.content))
      .join('\n');
    expect(prompts).toContain('Number of source passages provided: 1');
    expect(prompts).toContain('### Source 1: Unmasking the Face on Mars');
  });
});

describe('functional API wrappers — instructional materials', () => {
  const PDF = join(process.cwd(), 'tests/fixtures/pdfs/3-pages.pdf');

  it.each([
    ['evaluateSubjectMatterAccuracy', evaluateSubjectMatterAccuracy],
    ['evaluateClassroomReadiness', evaluateClassroomReadiness],
  ] as const)('%s passes the PDF, subject and grade through', async (name, fn) => {
    // Each evaluator requires every dimension of the subject's rubric.
    const rubric = name === 'evaluateSubjectMatterAccuracy' ? SUBJECT_MATTER_ACCURACY_RUBRIC : CLASSROOM_READINESS_RUBRIC;
    vi.mocked(mockProvider.generateStructured).mockResolvedValueOnce({
      data: { dimension_ratings: rubric.ela.map((d) => ({ ...d, explanation: 'stub', score: 'PASS' })) },
      model: 'gemini-3.8-flash',
      usage: { inputTokens: 1, outputTokens: 1 },
      latencyMs: 1,
    });
    const result = await fn({ resource_pdf_paths: [PDF], subject: 'ela', grade_level: '7' }, CONFIG);

    expect(result).toBeDefined();
    const [request] = vi.mocked(mockProvider.generateStructured).mock.calls[0];
    expect(request.attachments).toHaveLength(1);
    expect(request.attachments?.[0].type).toBe('pdf');
    expect(request.messages[1].content).toContain('Subject: ela');
    expect(request.messages[1].content).toContain('Grade: 7');
  });
});
