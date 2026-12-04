# Plan: 005-meaning-complexity

- `app.py`: add `MeaningComplexityEvaluator` to `EVALUATORS`; `run_one` skips any evaluator
  whose `supported_grades` excludes the selected grade, setting `EvaluatorRun.skipped`.
- `templates/index.html`: a "not run" state, and a recursive `show` macro for nested values.
- `test_app.py`: counts move from 8 to 9; new tests for the skip, the grade 4–5 run, and
  nested rendering.
- Until an SDK release includes the evaluator, run the demo against the local SDK:
  `pip install -e "../../sdks/python[all]"`.
