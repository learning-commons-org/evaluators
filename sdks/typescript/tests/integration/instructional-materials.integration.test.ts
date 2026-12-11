import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SubjectMatterAccuracyEvaluator } from '../../src/evaluators/instructional-materials/multisubject/subject-matter-accuracy.js';
import { ClassroomReadinessEvaluator } from '../../src/evaluators/instructional-materials/multisubject/classroom-readiness.js';

/**
 * Subject Matter Accuracy and Classroom Readiness integration tests: the contracts' own
 * fixtures, run for real.
 *
 * Each case is one classroom resource (a PDF under `pdfs/`), its subject and grade, and the
 * human-majority label for **one** rubric dimension. The evaluator rates every dimension of
 * the subject's rubric in one call; the case passes when the rating for its dimension carries
 * the expected label. Labels are PASS, FAIL or N/A, with no neighbours, so the match is exact.
 * Each case retries up to three times, since a single call can land on the wrong side of a
 * borderline item.
 *
 * To run:
 * ```bash
 * RUN_INTEGRATION_TESTS=true GOOGLE_API_KEY=... npx vitest run tests/integration/instructional-materials
 * ```
 */

const RUN_INTEGRATION = process.env.RUN_INTEGRATION_TESTS === 'true';
if (RUN_INTEGRATION && !process.env.GOOGLE_API_KEY) {
  throw new Error('GOOGLE_API_KEY is required when RUN_INTEGRATION_TESTS=true');
}
const describeIntegration = RUN_INTEGRATION ? describe : describe.skip;

const EVALS = join(process.cwd(), '..', '..', 'evals/instructional-materials/multisubject');
// A whole worksheet PDF and a rubric of up to 13 dimensions: allow three slow calls.
const TEST_TIMEOUT_MS = 6 * 60 * 1000;
const ATTEMPTS = 3;

interface Fixture {
  id: string;
  description: string;
  input: { resource_pdf_paths: string[]; subject: 'math' | 'ela' | 'science'; grade_level?: '6' | '7' | '8' };
  expected: { dimension: string; label: 'PASS' | 'FAIL' | 'N/A' };
}

const SUITES = [
  { name: 'subject-matter-accuracy', Evaluator: SubjectMatterAccuracyEvaluator },
  { name: 'classroom-readiness', Evaluator: ClassroomReadinessEvaluator },
] as const;

describe.each(SUITES)('$name', ({ name, Evaluator }) => {
  const dir = join(EVALS, name);
  const fixtures: Fixture[] = JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf-8'));

  describeIntegration('contract fixtures, real calls', () => {
    it('has fixtures to run, so nothing below passes vacuously', () => {
      expect(fixtures.length).toBeGreaterThan(0);
    });

    it.concurrent.each(fixtures)(
      '$id — $description',
      async (fixture) => {
        const evaluator = new Evaluator({ googleApiKey: process.env.GOOGLE_API_KEY!, telemetry: false });
        const input = {
          ...fixture.input,
          resource_pdf_paths: fixture.input.resource_pdf_paths.map((p) => join(dir, p)),
        };
        const seen: Array<string | undefined> = [];

        for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
          const { result, metadata } = await evaluator.evaluate(input);
          expect(metadata.model).toBe('google:gemini-3.8-flash');
          const rating = result.dimension_ratings.find((r) => r.dimension === fixture.expected.dimension);
          seen.push(rating?.label);
          if (rating?.label === fixture.expected.label) return;
        }

        expect.fail(
          `${name} ${fixture.id}: expected ${JSON.stringify(fixture.expected.dimension)} = ${fixture.expected.label} in ${ATTEMPTS} attempts; saw ${JSON.stringify(seen)}`,
        );
      },
      TEST_TIMEOUT_MS,
    );
  });
});
