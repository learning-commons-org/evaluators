# Meaning Complexity

Evaluates how complex the meaning of a literary text is for readers at the target grade (4-5).

- Schemas: [input](./input_schema.json), [output](./output_schema.json)
- [Python notebook](./example_notebook.ipynb)
- Prompts: [`system.txt`](./system.txt), [`user.txt`](./user.txt)
- Fixtures: [`fixtures.json`](./fixtures.json): 11 items from the held-out test split where the majority human rating and the LLM judge agree (2 slightly, 9 moderately complex), 2 items to test more_context_needed field.
- Model used: Gemini 4 Carbon (`gemini-4-carbon`) with temperature of 1