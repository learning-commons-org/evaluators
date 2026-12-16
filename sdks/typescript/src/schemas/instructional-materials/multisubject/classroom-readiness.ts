// GENERATED — do not edit directly.
// Source: ../../evals/instructional-materials/multisubject/classroom-readiness/output_schema.json
//         ../../evals/instructional-materials/multisubject/classroom-readiness/input_schema.json
// Regenerate: npm run generate:schemas

import { z } from 'zod';

/** What this evaluator accepts, from its input schema. */
export type ClassroomReadinessInput = {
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
export const ClassroomReadinessOutputSchema = z.object({ "dimension_ratings": z.array(z.object({ "dimension": z.enum(["Task Clarity","Prompts and Responses","Student Support and Scaffolding","Blank Structure Value","Sufficient Practice","Answer Key Delivery","Answer Key Quality","Concept is elicited, not asserted","Representations are connected, not merely co-present","Students must construct an approach for at least some items","The item set forces strategy discrimination","Items build on one another","Usable Middle School Context","Questions build toward the whole text","Scaffolds match this text's demands","Sentence work connects to real writing","The organiser reflects textual structure","Answer guidance fits open response","Visuals serve the reading","CCCs and SEPs","Real-World Connection","CER Structure"]).describe("Display name of the dimension, exactly as in the rubric."), "essential": z.boolean().describe("Fixed property of the rubric dimension; set from the rubric, not judged."), "explanation": z.string().describe("1-4 sentences naming the item or passage relied on and the deciding rule. When the score is FAIL, also say what must change to fix it (the item, the problem and the fix)."), "score": z.enum(["PASS","FAIL","N/A"]).describe("PASS, FAIL or N/A. For a numeric score map PASS=1, FAIL=0, N/A=null."), "dimension_id": z.enum(["CR-M01","CR-M02","CR-M03","CR-M04","CR-M05","CR-M06","CR-M07","CR-M08","CR-M09","CR-M10","CR-M11","CR-M12","CR-M13","CR-E01","CR-E02","CR-E03","CR-E04","CR-E05","CR-E06","CR-E07","CR-E08","CR-E09","CR-E10","CR-E11","CR-E12","CR-E13","CR-S01","CR-S02","CR-S03","CR-S04","CR-S05","CR-S06","CR-S07","CR-S08","CR-S09","CR-S10"]).describe("Stable machine key of the dimension. Never changes when the display name is edited.") }).strict()).describe("One rating per dimension of the matching subject section, in rubric order.") }).strict();

export type ClassroomReadinessResult = z.infer<typeof ClassroomReadinessOutputSchema>;
