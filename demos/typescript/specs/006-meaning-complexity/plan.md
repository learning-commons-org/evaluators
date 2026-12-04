# Plan: 006-meaning-complexity

- `server/meaning-complexity.ts`: `GET /api/meaning-complexity` (name, description,
  supported grades) and `POST /api/meaning-complexity` (`{ text, grade_level }` →
  `EvaluationResult`), registered from `server/index.ts`.
- `src/pages/MeaningComplexityPage.tsx` plus an entry in `src/evaluators.tsx`. The page types
  the response locally, so the browser bundle never imports the SDK.
- Styles appended to `src/App.css`.
- Until an SDK release includes the evaluator, run against a local pack:
  `npm pack` in `sdks/typescript`, then `npm install --no-save <tgz>` here.
