# Subject Matter Accuracy

Rates an AI-generated classroom resource (PDF, with answer key) on the Subject Matter Accuracy rubric dimensions.

- `subject` (`math`, `ela` or `science`) is an input; the matching per-subject system prompt is selected deterministically (each includes the universal dimensions plus that subject's dimensions).
- Schemas: [input](./input_schema.json), [output](./output_schema.json)
- [Python notebook](./example_notebook.ipynb)
- Prompts: [`prompts/system_math.txt`](./prompts/system_math.txt), [`system_ela.txt`](./prompts/system_ela.txt), [`system_science.txt`](./prompts/system_science.txt), [`user.txt`](./user.txt)
- Prompt source: the final combined prompts used for the 30-text sniff test (`eval_agent/outputs/combined_prompts/by_bucket/`, built from the r3 revised prompts, Student Sensitivity excluded). Science and ELA sections are those prompts verbatim.
- Math section: verbatim from the saved math combined prompts (GEPA-optimised dimension prompts, as used for the combined_rescore and unused-15 runs).
- Output: one PASS / FAIL / N/A label (plus score and explanation) per dimension.
- Model used: Gemini 3.8 Flash (`gemini-3.8-flash`), PDF attached, JSON response
