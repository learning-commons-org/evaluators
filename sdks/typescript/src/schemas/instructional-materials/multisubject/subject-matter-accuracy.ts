// GENERATED — do not edit directly.
// Source: ../../evals/instructional-materials/multisubject/subject-matter-accuracy/output_schema.json
//         ../../evals/instructional-materials/multisubject/subject-matter-accuracy/input_schema.json
// Regenerate: npm run generate:schemas

import { z } from 'zod';

/** What this evaluator accepts, from its input schema. */
export type SubjectMatterAccuracyInput = {
  /** Subject of the resource; selects the rubric section applied. */
  "subject": "math" | "ela" | "science";
  /** Target grade: 6 through 12, matching the evaluator's supported grades. */
  "grade_level": "6" | "7" | "8" | "9" | "10" | "11" | "12";
} & (
  | {
  /** Path to the classroom resource as a PDF, including any answer key and teacher notes, as a one-item array. Provide either this or resource_image_paths, not both. */
  "resource_pdf_paths": string[];
  "resource_image_paths"?: null;
}
  | {
  "resource_pdf_paths"?: null;
  /** Alternative to resource_pdf_paths: the same resource as page images, one path per page, in page order (the first path is page 1). Include any answer key pages. Provide either this or resource_pdf_paths, not both. */
  "resource_image_paths": string[];
}
);

// prettier-ignore
export const SubjectMatterAccuracyOutputSchema = z.object({ "dimension_ratings": z.array(z.object({ "dimension": z.enum(["Mathematical accuracy of student-facing content","Real World Context Makes Mathematical Sense","Notation is correct and locale-appropriate","Mathematical integrity of figures","Construct fidelity","Task cannot be solved by surface cues","Linguistic load does not exceed the mathematical demand","The representation fits this mathematics","The numbers are chosen deliberately","The mathematics is unpacked, not compressed into a single rule","ELA content is accurate","The text is worth reading","The text is in band","Questions require this text","Writing is grounded in sources","The text is the right vehicle for the skill","Scientific Accuracy","Grade Band Alignment","Nature of Science","Visual Content Accuracy","Safety"]).describe("Display name of the dimension, exactly as in the rubric."), "essential": z.boolean().describe("Fixed property of the rubric dimension; set from the rubric, not judged."), "explanation": z.string().describe("1-4 sentences naming the item or passage relied on and the deciding rule. When the score is FAIL, also say what must change to fix it (the item, the problem and the fix)."), "score": z.enum(["PASS","FAIL","N/A"]).describe("PASS, FAIL or N/A."), "dimension_id": z.enum(["SMA-M01","SMA-M02","SMA-M03","SMA-M04","SMA-M05","SMA-M06","SMA-M07","SMA-M08","SMA-M09","SMA-M10","SMA-E01","SMA-E02","SMA-E03","SMA-E04","SMA-E05","SMA-E06","SMA-E07","SMA-S01","SMA-S02","SMA-S03","SMA-S04","SMA-S05"]).describe("Stable machine key of the dimension. Never changes when the display name is edited.") }).strict()).describe("One rating per dimension of the matching subject section, in rubric order.") }).strict();

export type SubjectMatterAccuracyResult = z.infer<typeof SubjectMatterAccuracyOutputSchema>;
