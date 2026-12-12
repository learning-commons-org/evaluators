import { LLMOutputProcessingError } from '../../../errors.js';

/**
 * The rubric each instructional-materials evaluator rates against, and the check that applies it.
 *
 * For each subject: every dimension's stable id, display name and whether it is essential
 * (must-pass), in rubric order. The model is asked for all three, but none is a judgment about
 * the resource, so after each call {@link applyRubric} requires exactly the subject's
 * dimensions, each once, sets `dimension` and `essential` from this table, and returns the
 * ratings in rubric order. Scores and explanations are never changed.
 *
 * The tables copy each contract's `rubric.json`, which the SDK does not import because
 * `config.json` does not reference it. A unit test holds the two equal.
 */
export interface RubricDimension {
  readonly dimension_id: string;
  readonly dimension: string;
  readonly essential: boolean;
}

export type Rubric = Readonly<Record<string, readonly RubricDimension[]>>;

export const SUBJECT_MATTER_ACCURACY_RUBRIC: Rubric = {
  math: [
    { dimension_id: 'SMA-M01', dimension: 'Mathematical accuracy of student-facing content', essential: true },
    { dimension_id: 'SMA-M02', dimension: 'Real World Context Makes Mathematical Sense', essential: true },
    { dimension_id: 'SMA-M03', dimension: 'Notation is correct and locale-appropriate', essential: false },
    { dimension_id: 'SMA-M04', dimension: 'Mathematical integrity of figures', essential: false },
    { dimension_id: 'SMA-M05', dimension: 'Construct fidelity', essential: false },
    { dimension_id: 'SMA-M06', dimension: 'Task cannot be solved by surface cues', essential: false },
    { dimension_id: 'SMA-M07', dimension: 'Linguistic load does not exceed the mathematical demand', essential: false },
    { dimension_id: 'SMA-M08', dimension: 'The representation fits this mathematics', essential: false },
    { dimension_id: 'SMA-M09', dimension: 'The numbers are chosen deliberately', essential: false },
    { dimension_id: 'SMA-M10', dimension: 'The mathematics is unpacked, not compressed into a single rule', essential: false },
  ],
  ela: [
    { dimension_id: 'SMA-E01', dimension: 'ELA content is accurate', essential: true },
    { dimension_id: 'SMA-E02', dimension: 'Construct fidelity', essential: false },
    { dimension_id: 'SMA-E03', dimension: 'The text is worth reading', essential: false },
    { dimension_id: 'SMA-E04', dimension: 'The text is in band', essential: false },
    { dimension_id: 'SMA-E05', dimension: 'Questions require this text', essential: false },
    { dimension_id: 'SMA-E06', dimension: 'Writing is grounded in sources', essential: false },
    { dimension_id: 'SMA-E07', dimension: 'The text is the right vehicle for the skill', essential: false },
  ],
  science: [
    { dimension_id: 'SMA-S01', dimension: 'Scientific Accuracy', essential: true },
    { dimension_id: 'SMA-S02', dimension: 'Grade Band Alignment', essential: true },
    { dimension_id: 'SMA-S03', dimension: 'Nature of Science', essential: false },
    { dimension_id: 'SMA-S04', dimension: 'Visual Content Accuracy', essential: true },
    { dimension_id: 'SMA-S05', dimension: 'Safety', essential: true },
  ],
};

export const CLASSROOM_READINESS_RUBRIC: Rubric = {
  math: [
    { dimension_id: 'CR-M01', dimension: 'Task Clarity', essential: true },
    { dimension_id: 'CR-M02', dimension: 'Prompts and Responses', essential: false },
    { dimension_id: 'CR-M03', dimension: 'Student Support and Scaffolding', essential: false },
    { dimension_id: 'CR-M04', dimension: 'Blank Structure Value', essential: false },
    { dimension_id: 'CR-M05', dimension: 'Sufficient Practice', essential: false },
    { dimension_id: 'CR-M06', dimension: 'Answer Key Delivery', essential: false },
    { dimension_id: 'CR-M07', dimension: 'Answer Key Quality', essential: false },
    { dimension_id: 'CR-M08', dimension: 'Concept is elicited, not asserted', essential: false },
    { dimension_id: 'CR-M09', dimension: 'Representations are connected, not merely co-present', essential: false },
    { dimension_id: 'CR-M10', dimension: 'Students must construct an approach for at least some items', essential: false },
    { dimension_id: 'CR-M11', dimension: 'The item set forces strategy discrimination', essential: false },
    { dimension_id: 'CR-M12', dimension: 'Items build on one another', essential: false },
    { dimension_id: 'CR-M13', dimension: 'Usable Middle School Context', essential: false },
  ],
  ela: [
    { dimension_id: 'CR-E01', dimension: 'Task Clarity', essential: true },
    { dimension_id: 'CR-E02', dimension: 'Prompts and Responses', essential: false },
    { dimension_id: 'CR-E03', dimension: 'Student Support and Scaffolding', essential: false },
    { dimension_id: 'CR-E04', dimension: 'Blank Structure Value', essential: false },
    { dimension_id: 'CR-E05', dimension: 'Sufficient Practice', essential: false },
    { dimension_id: 'CR-E06', dimension: 'Answer Key Delivery', essential: false },
    { dimension_id: 'CR-E07', dimension: 'Answer Key Quality', essential: false },
    { dimension_id: 'CR-E08', dimension: 'Questions build toward the whole text', essential: true },
    { dimension_id: 'CR-E09', dimension: 'Scaffolds match this text\'s demands', essential: false },
    { dimension_id: 'CR-E10', dimension: 'Sentence work connects to real writing', essential: false },
    { dimension_id: 'CR-E11', dimension: 'The organiser reflects textual structure', essential: false },
    { dimension_id: 'CR-E12', dimension: 'Answer guidance fits open response', essential: true },
    { dimension_id: 'CR-E13', dimension: 'Visuals serve the reading', essential: false },
  ],
  science: [
    { dimension_id: 'CR-S01', dimension: 'Task Clarity', essential: true },
    { dimension_id: 'CR-S02', dimension: 'Prompts and Responses', essential: false },
    { dimension_id: 'CR-S03', dimension: 'Student Support and Scaffolding', essential: false },
    { dimension_id: 'CR-S04', dimension: 'Blank Structure Value', essential: false },
    { dimension_id: 'CR-S05', dimension: 'Sufficient Practice', essential: false },
    { dimension_id: 'CR-S06', dimension: 'Answer Key Delivery', essential: false },
    { dimension_id: 'CR-S07', dimension: 'Answer Key Quality', essential: false },
    { dimension_id: 'CR-S08', dimension: 'CCCs and SEPs', essential: false },
    { dimension_id: 'CR-S09', dimension: 'Real-World Connection', essential: false },
    { dimension_id: 'CR-S10', dimension: 'CER Structure', essential: false },
  ],
};

interface Rated {
  dimension_id: string;
  dimension: string;
  essential: boolean;
}

/**
 * `data` with its ratings checked and normalised against `rubric[subject]`.
 *
 * @throws {LLMOutputProcessingError} If a dimension of the subject is missing, repeated, or one
 * from outside it is present.
 */
export function applyRubric<R extends Rated, T extends { dimension_ratings: R[] }>(
  data: T,
  rubric: Rubric,
  subject: string,
): T {
  const expected = rubric[subject] ?? [];
  const got = data.dimension_ratings.map((rating) => rating.dimension_id);
  const wanted = expected.map((d) => d.dimension_id);
  const gotSet = new Set(got);
  const wantedSet = new Set(wanted);
  if (gotSet.size !== got.length || gotSet.size !== wantedSet.size || got.some((id) => !wantedSet.has(id))) {
    const missing = wanted.filter((id) => !gotSet.has(id)).sort();
    const unexpected = [...gotSet].filter((id) => !wantedSet.has(id)).sort();
    const repeated = [...new Set(got.filter((id, i) => got.indexOf(id) !== i))].sort();
    throw new LLMOutputProcessingError(
      `Dimension ratings do not match the ${subject} rubric: ` +
        `missing [${missing.join(', ')}], unexpected [${unexpected.join(', ')}], repeated [${repeated.join(', ')}].`,
    );
  }
  const byId = new Map(data.dimension_ratings.map((rating) => [rating.dimension_id, rating]));
  return {
    ...data,
    dimension_ratings: expected.map((d) => ({
      ...(byId.get(d.dimension_id) as R),
      dimension: d.dimension,
      essential: d.essential,
    })),
  };
}
