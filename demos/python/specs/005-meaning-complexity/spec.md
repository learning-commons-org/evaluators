# Feature Specification: Meaning Complexity on the Text Complexity page

**Feature ID**: `005-meaning-complexity`
**Created**: 2026-12-04
**Status**: Implemented
**Input**: "Create a UI in the Python demo for the Meaning Complexity evaluator."

## Scope

Builds on `001-text-complexity`. Meaning Complexity joins the page that runs every text
complexity evaluator against one text. It is the first evaluator in the family whose
contract supports only some of the page's grades (4 and 5 of 3–12).

## Acceptance Scenarios

1. **Given** grade 4 or 5, **When** the user clicks Evaluate, **Then** Meaning Complexity runs
   with `{ text, grade_level }` alongside the others and its verdict shows in its section.
2. **Given** any other grade, **When** the user clicks Evaluate, **Then** Meaning Complexity is
   not called and its section reads "not run" with the grades it supports, read from
   `metadata.supported_grades`, not hard-coded.
3. **Given** a result with a nested `details` object, **When** it renders, **Then** each field
   and list item shows as a labelled list, not a Python `dict` repr. This applies to every
   evaluator with nested output (Organizational Structure and Reference Knowledge Demands too).
4. The demo still runs exactly the SDK's `text_complexity.*` family, in a fixed display order,
   with Meaning Complexity after Meaning Directness.
