import { describe, it, expect } from 'vitest';
import { MeaningComplexityEvaluator } from '../../src/evaluators/text-complexity/ela-reading/meaning-complexity.js';
import FIXTURES from '../../../../evals/text-complexity/ela-reading/meaning-complexity/fixtures.json';
import { runEvaluatorTest, type BaseTestCase } from '../utils/index.js';

/**
 * MeaningComplexity Evaluator Integration Tests
 *
 * The Meaning dimension of qualitative text complexity, for literary texts at grades 4-5.
 *
 * Cases are this evaluator's `fixtures.json`, read directly so they cannot drift from the
 * contract. Per the contract's tolerance, a neighboring complexity level is accepted;
 * `more_context_needed` has no neighbors, so those cases must match exactly.
 *
 * Each case retries up to three times and passes on the first expected match; if none
 * arrives, an adjacent value is accepted. To run these tests:
 * ```bash
 * RUN_INTEGRATION_TESTS=true npm run test:integration
 * ```
 */

const RUN_INTEGRATION = process.env.RUN_INTEGRATION_TESTS === 'true';
// A missing key when integration tests were explicitly requested is a
// misconfiguration, not a reason to quietly pass (matches batch/anthropic-provider).
if (RUN_INTEGRATION && !process.env.GOOGLE_API_KEY) {
  throw new Error('GOOGLE_API_KEY is required when RUN_INTEGRATION_TESTS=true');
}
const describeIntegration = RUN_INTEGRATION ? describe : describe.skip;

// gemini-4-carbon at temperature 1 is slow: a long passage can take ~80s a call, so
// three attempts need more than the two minutes the Gemini Flash suites allow.
const TEST_TIMEOUT_MS = 6 * 60 * 1000;

const LEVELS = ['slightly_complex', 'moderately_complex', 'very_complex', 'exceedingly_complex'];

/** The levels one step away on the four-level scale; none for `more_context_needed`. */
function neighbors(level: string): string[] {
  const i = LEVELS.indexOf(level);
  return i === -1 ? [] : [LEVELS[i - 1], LEVELS[i + 1]].filter((l): l is string => Boolean(l));
}

const TEST_CASES: BaseTestCase[] = FIXTURES.map((fixture) => ({
  id: fixture.id,
  grade: fixture.input.grade_level,
  text: fixture.input.text,
  expected: fixture.expected.complexity_score,
  acceptable: neighbors(fixture.expected.complexity_score),
}));

describeIntegration('MeaningComplexityEvaluator - Integration', () => {
  it('spans more than one complexity level', () => {
    // Cases that all expect the same value would pass for an evaluator stuck on it.
    expect(new Set(TEST_CASES.map((c) => c.expected)).size).toBeGreaterThan(1);
  });

  it.concurrent.each(TEST_CASES)(
    '$id: expects $expected',
    async (testCase) => {
      const evaluator = new MeaningComplexityEvaluator({
        googleApiKey: process.env.GOOGLE_API_KEY!,
        telemetry: false,
      });

      const result = await runEvaluatorTest(testCase, { evaluator });

      expect(result.matched, result.logs.join('\n')).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );
});
