import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SubjectMatterAccuracyEvaluator } from '../../src/evaluators/instructional-materials/multisubject/subject-matter-accuracy.js';
import { ClassroomReadinessEvaluator } from '../../src/evaluators/instructional-materials/multisubject/classroom-readiness.js';
import { LLMOutputProcessingError } from '../../src/errors.js';

/**
 * Subject Matter Accuracy and Classroom Readiness integration tests: the contracts' own
 * fixtures, run for real.
 *
 * Each case is one synthetic classroom resource under `resources/`, attached as a PDF or as
 * page images, with its subject and grade and the designed score for **one** rubric dimension.
 * The evaluator rates every dimension of the subject's rubric in one call; the case passes when
 * the rating for its `dimension_id` carries the expected score. Scores are PASS, FAIL or N/A,
 * with no neighbours, so the match is exact. Each case retries up to three times, since a
 * single call can land on the wrong side of a borderline item. Every response must also pass
 * the SDK's rubric check; a response that fails it counts as a failed attempt.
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
  input: {
    resource_pdf_paths?: string[];
    resource_image_paths?: string[];
    subject: 'math' | 'ela' | 'science';
    grade_level: '6' | '7' | '8' | '9' | '10' | '11' | '12';
  };
  expected: { dimension_id: string; dimension: string; score: 'PASS' | 'FAIL' | 'N/A' };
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
        const { resource_pdf_paths, resource_image_paths, subject, grade_level } = fixture.input;
        const resolve = (paths: string[]) => paths.map((p) => join(dir, p));
        const input = {
          subject,
          grade_level,
          ...(resource_pdf_paths
            ? { resource_pdf_paths: resolve(resource_pdf_paths) }
            : { resource_image_paths: resolve(resource_image_paths!) }),
        };
        const seen: string[] = [];

        for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
          let evaluation;
          try {
            evaluation = await evaluator.evaluate(input);
          } catch (error) {
            if (!(error instanceof LLMOutputProcessingError)) throw error;
            seen.push('rejected by the rubric check');
            continue;
          }
          expect(evaluation.metadata.model).toBe('google:gemini-3.8-flash');
          // The rubric check guarantees every dimension of the subject is present.
          const rating = evaluation.result.dimension_ratings.find(
            (r) => r.dimension_id === fixture.expected.dimension_id,
          )!;
          seen.push(rating.score);
          if (rating.score === fixture.expected.score) return;
        }

        expect.fail(
          `${name} ${fixture.id}: expected ${fixture.expected.dimension_id} = ${fixture.expected.score} in ${ATTEMPTS} attempts; saw ${JSON.stringify(seen)}`,
        );
      },
      TEST_TIMEOUT_MS,
    );
  });
});
