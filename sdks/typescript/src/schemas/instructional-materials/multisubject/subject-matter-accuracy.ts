// GENERATED — do not edit directly.
// Source: ../../evals/instructional-materials/multisubject/subject-matter-accuracy/output_schema.json
//         ../../evals/instructional-materials/multisubject/subject-matter-accuracy/input_schema.json
// Regenerate: npm run generate:schemas

import { z } from 'zod';

/** What this evaluator accepts, from its input schema. */
export type SubjectMatterAccuracyInput = {
  /** Path to the classroom resource as a PDF, including any answer key and teacher notes. */
  "resource_pdf_paths": string[];
  /** Subject of the resource; selects the rubric section applied. */
  "subject": "math" | "ela" | "science";
  /** Optional target grade: 6, 7 or 8, matching the evaluator's supported grades. */
  "grade_level"?: "6" | "7" | "8" | null;
};

// prettier-ignore
export const SubjectMatterAccuracyOutputSchema = z.object({ "dimension_ratings": z.array(z.object({ "dimension": z.string().describe("Exact dimension name from the rubric."), "essential": z.boolean(), "explanation": z.string().describe("1-3 sentences naming the item or passage relied on and the deciding rule."), "label": z.enum(["PASS","FAIL","N/A"]), "score": z.union([z.literal(1), z.literal(0), z.literal(null)]).describe("1 for PASS, 0 for FAIL, null for N/A.") }).strict()).describe("One rating per dimension of the matching subject section, in rubric order.") }).strict();

export type SubjectMatterAccuracyResult = z.infer<typeof SubjectMatterAccuracyOutputSchema>;
