# Feature Specification: Meaning Complexity Evaluator Page

**Feature ID**: `006-meaning-complexity`
**Created**: 2026-12-04
**Status**: Implemented
**Input**: "Create a UI in the TypeScript demo for the Meaning Complexity evaluator."

## Scope

Builds on `001-demo-app-scaffold`. Adds one evaluator page, its API routes, and the home
registry entry.

## Acceptance Scenarios

1. **Given** the home page, **When** it loads, **Then** it lists Meaning Complexity.
2. **Given** the page, **When** it loads, **Then** the grade dropdown offers exactly the grades
   the SDK reports in `metadata.supportedGrades` (4 and 5), and the text box is pre-filled.
3. **Given** a text and grade, **When** the user clicks Evaluate, **Then** the page shows the
   level as a badge, the reasoning, the model, time, and tokens, then tables for the complexity
   factors, scaffolding, and recommended uses, and the raw envelope in a collapsible pane.
4. **Given** the backend, **When** input is invalid (empty or over-long text, unsupported
   grade), **Then** it returns 400 with a clear message, and SDK `InputValidationError`s
   also map to 400.
5. **Given** no `GOOGLE_API_KEY`, **When** the server starts, **Then** it warns, the metadata
   route still works, and evaluation returns 503 without affecting other pages.
