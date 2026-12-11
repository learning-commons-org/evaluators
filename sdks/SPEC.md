# Evaluator SDK Specification

**Spec version:** 0.3.0 · **Changelog:** [Appendix B](#appendix-b-spec-changelog)

This document is the normative blueprint for all Learning Commons Evaluator SDKs — current (TypeScript, Python) and future. It defines **what** every SDK must do, not how. Implementation details (retry libraries, async patterns, type systems) are left to each language's idioms.

The spec is prescriptive, not descriptive: SDKs are brought into conformance with it, never the reverse. When the spec and an SDK diverge, the spec wins and the SDK carries the bug.

The key words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** are to be interpreted as described in RFC 2119.

### Stability and drafts

**Stability levels apply to evaluators**, declared per evaluator in its registry definition (§10.1):

| Level | Meaning |
|---|---|
| **Stable** | Contract-bound; changes follow the compatibility policy (§12.3) |
| **Experimental** | May change or be removed without a deprecation window; users are warned in SDK docs |

New evaluators enter as Experimental and are promoted by maintainer agreement (§12.1) once at least one SDK ships them and contract fixtures (§11.3) cover them.

Spec sections still under design are marked **(Draft)** with a pointer to the open question tracking them; Draft content carries no compatibility promise. SDK packages themselves are versioned per §12.2, not labeled.

---

## 1. Design Principles

Every rule in this spec derives from one of these. When the spec is silent, decide by principle, then codify the decision here.

1. **One canonical name.** Every public identifier has exactly one canonical name, identical in every SDK and all documentation. Casing (§2.1) is the only permitted transformation; names are chosen, where practical, to avoid collisions with builtins and pervasive ecosystem names in target languages (`RequestTimeoutError`, not `TimeoutError`; `InputValidationError`, not pydantic's `ValidationError`).

2. **Idiomatic at the surface, identical at the core.** Types, async model, and packaging follow each language's conventions; behavior, names, and contracts are identical everywhere. When idiom and contract conflict, the contract wins and the gap is raised as a spec issue (§12.1).

3. **Universal envelope, evaluator-scoped payload.** Every result shares one envelope; the domain payload is defined per evaluator in the registry (§10), under shared invariants (§5.2).

4. **Fail fast, fail loud, fail structured.** Configuration problems surface at construction. Evaluation failures are canonical errors (§6) carrying retryability as data. Every error MUST be diagnosable from the error alone — silent fallbacks, swallowed causes, and generic messages are defects.

5. **Observability never affects results.** Telemetry and logging MUST NOT throw, block, delay, or change an evaluation's outcome.

6. **No hidden state.** The full structured model output MUST be surfaced in every result — never empty, never omitted.

7. **Sensitive data stays in the process.** Raw user-supplied input MUST NOT appear in telemetry, and appears in logs only at `DEBUG`; credentials and key fragments MUST NOT appear on any surface, ever. In-process error objects carry full diagnostic detail (§6.4). Model outputs, scores, and reasoning are product data and MAY be logged and reported.

8. **Determinism is declared.** Models are pinned to immutable versions, and temperatures, reasoning efforts and output caps declared; behavior changes only through deliberate registry updates (§10).

9. **Every unit is in the name.** Quantity fields carry a unit suffix (`_ms`, `_chars`, `_tokens`). The default unit for durations is milliseconds (`_ms`); any other unit is an explicit, documented exception.

10. **Core is required; capabilities are contracts.** §§3–8 are required for conformance. Optional capabilities (§9) are built only where an SDK's users need them — but to the spec'd contract when built.

11. **The spec is executable where possible.** Rules expressible as data or test vectors live in the shared fixtures (§11.3); prose states the principle, fixtures enforce it in CI.

---

## 2. Naming & Canonical Forms

### 2.1 Casing

The spec writes canonical names in `snake_case`. Each SDK maps them mechanically:

| Language | Fields / parameters | Classes | Example |
|---|---|---|---|
| TypeScript | `camelCase` | `PascalCase` | `model_override` → `modelOverride` |
| Python | `snake_case` | `PascalCase` | `model_override` → `model_override` |

Casing conversion MUST be purely mechanical — no renames, abbreviations, or reorderings.

Casing applies to names the SDK owns: config fields, envelope `metadata` fields, error fields, and method names. Names the registry owns — input names and `result` payload fields — appear exactly as the registry spells them, in every SDK, so payloads are identical across languages.

### 2.2 Divergence convention

A name divergence is permitted **only** when the canonical name collides with a builtin, standard-library, or pervasive ecosystem name in a target language; stylistic preference is never grounds. The diverging SDK prefixes the most specific domain noun that resolves the collision, keeping the name guessable from the canonical one, and documents the mapping in its own reference docs.

Divergences are expected to be rare to zero — canonical names are chosen to avoid known conflicts up front. The table below mirrors any that occur, updated in the normal course of spec maintenance (not as a release gate):

**Registered divergences:** *none.*

### 2.3 Canonical value forms

Any **value** that crosses the SDK boundary into shared systems — results, telemetry — has exactly one canonical wire form, so data from different SDKs aggregates cleanly. SDKs MAY accept idiomatic conveniences on *input* (e.g. `int` grades in Python) when the mapping is unambiguous, but the canonical form is what appears in results and telemetry.

| Value | Canonical form |
|---|---|
| Grade | String token: `"3"` … `"12"` (the set may grow, e.g. `"K"`). Field naming: `grade_level` for a single grade, `grade_band` for a range |
| Timestamp | ISO 8601 UTC |
| Model | Model string (§3.4) |
| Error code | Canonical error class name (§6.1) |
| Evaluator ID | Registry ID (§10.1) |
| Durations / counts | Integer, unit-suffixed field name (Principle 9) |

A new value type that crosses the boundary MUST register its canonical form here or in the section that introduces it.

In serialized payloads, absent values are **omitted** — never null.

---

## 3. Configuration

Every evaluator accepts a config object at construction time.

| Field | Type | Default | Description |
|---|---|---|---|
| `google_api_key` | string | none | Required when an entry that will run uses `google` (§3.1) or `model_override.provider` is `google` |
| `openai_api_key` | string | none | Required when an entry that will run uses `openai` (§3.1) or `model_override.provider` is `openai` |
| `anthropic_api_key` | string | none | Required when an entry that will run uses `anthropic` (§3.1) or `model_override.provider` is `anthropic` |
| `learning_commons_api_key` | string | none | Learning Commons–issued key, authorizing Learning Commons API calls (e.g. Knowledge Graph) |
| `model_override` | object | none | Override provider and model for all LLM calls (§3.2) |
| `model_override.provider` | enum | — | A `Provider` value (§3.3) |
| `model_override.model` | string | — | Model ID for that provider, passed through as-is — the SDK does not validate its format (pinning §10.2 is a registry rule; override quality is the caller's responsibility) |
| `max_retries` | int | `2` | Retry attempts on retryable errors (§6.3). Total attempts = 1 + `max_retries`; `0` disables |
| `telemetry` | bool \| object | `true` | `true`/`false` shorthand, or an object for granular control |
| `telemetry.enabled` | bool | `true` | Whether to emit telemetry events |
| `telemetry.learning_commons_api_key` | string | none | Explicit opt-in to **identified** telemetry: sent as auth on telemetry requests so events are attributed to the partner's Learning Commons user. Unset → events are anonymous |
| `llm_provider` | object | none | *(Draft)* Bring-your-own-provider: a caller-supplied provider client used for all LLM calls. Conflicts with `model_override` → `ConfigurationError`. Excluded from key derivation (§3.1) — the caller owns its auth |

Logging configuration (`logger`, `log_level`) is a per-language mechanism, not part of the canonical table — see §7.

### 3.1 Keys: resolution and validation

- Credentials are **purpose-scoped**: a key is used only for the purpose its config location declares. The top-level `learning_commons_api_key` authorizes Learning Commons API calls; identified telemetry requires the separate `telemetry.learning_commons_api_key` declaration — the same value may be passed to both, but each use is opted into explicitly. SDKs MUST NOT repurpose a key across scopes.
- SDKs MUST NOT read credentials from the environment implicitly. Keys are passed explicitly in config; reading env vars (or vaults, or files) is the calling application's responsibility.
- An SDK MAY offer an explicit opt-in helper (e.g. `Config.from_env()`) that reads the documented canonical variable names — the env read is then a visible call the application made, never a constructor side effect.
- A key is *missing* if not provided or provided as the language's null/empty value.
- Required keys are derived from the registry definition: the union, over every entry that will run (preprocessing entries and non-optional steps, §10.1), of the key for the entry's LLM provider and the entry's `required_credentials`. A step gated by a `condition` counts as an entry that will run. If a required key is missing, the constructor MUST raise `ConfigurationError` before any I/O. Canonical message: `"Missing required credential: {field}"`, which MAY be followed by context such as the evaluator's name.
- When `model_override` is set, the override provider's key replaces the provider-derived half only. `required_credentials` are unaffected: an override changes which model runs, never which services the evaluator calls.
- Rendering a canonical key name in a message or config surface is the mechanical casing mapping of §2.1 — SDKs do not maintain per-key lookup tables.

### 3.2 `model_override`

- The SDK MUST log a warning once, at construction, when an override is configured — evaluators are validated against their default models only. Per-evaluation log lines carry the effective model (§3.4); the warning is not repeated per call.
- Telemetry MUST record `model_override: true` on every evaluation (§8.2).
- A model-not-found rejection from the provider raises `ConfigurationError`, not a retryable API error.

### 3.3 `Provider`

The closed set of supported LLM providers, used in `model_override.provider`, step model declarations (§10.1), and model strings (§3.4). Each SDK exposes it as its idiomatic closed enumeration.

| Value | Description |
|---|---|
| `openai` | OpenAI (GPT models) |
| `google` | Google (Gemini models) |
| `anthropic` | Anthropic (Claude models) |

### 3.4 Model strings

Wherever a result or event reports which model ran:

- Single provider: `"provider:model-id"`
- Multiple providers: `"provider1:model1+provider2:model2"` — no spaces around `+`, in step execution order.

Model strings MUST reflect the model **actually used**, including any override.

*(Draft)* A caller-supplied `llm_provider` (§3) reports its own `label` as its model string, which the SDK cannot verify. Results (§5.1) and errors (§6.2) carry the label as given. Telemetry (§8) carries `custom:{label}`, with the label cut to its first 64 characters (Unicode code points), so an injected provider is never counted as a built-in one even when its label names a `Provider` value. Whether a provider is injected is decided by its identity (it is the configured `llm_provider`), never by parsing its label, and the prefix is always added, even to a label that already starts with `custom:`.

---

## 4. Input Validation

Validation runs before every LLM call, inside the error-handling boundary, so failures are captured in telemetry as `error` events.

Bounds, accepted grades, and the set of input fields all come from the evaluator's registry-declared input schema (§10.1). The SDK applies **no defaults of its own** — a global default would silently mask a contract asking for something narrower. The only universal rule is check 1 below.

### 4.1 Text

SDKs MUST NOT modify caller-supplied text. The text validated, the text measured, and the text sent to the model are the same string.

The checks below run for **each** text-bearing input, using that input's registry-declared limits. `{field}` in the canonical messages is the input's canonical name from the registry definition (e.g. `text`, `student_text`), substituted verbatim.

Validate in order:

1. Empty, or whitespace-only after trimming → `InputValidationError("{field} cannot be empty or contain only whitespace")`
2. Length < min → `InputValidationError("{field} is too short. Minimum length is {min} characters.")`
3. Length > max → `InputValidationError("{field} is too long. Maximum length is {max} characters.")`

Trimming appears in check 1 as a predicate only — it decides whether the text is whitespace-only, and its result is never substituted for the caller's text. Lengths in checks 2 and 3, and `text_length_chars` in telemetry, are the length of the text as supplied.

Length is measured in Unicode code points, as JSON Schema defines string length — for validation bounds and for `text_length_chars` alike.

Messages MUST convey the same facts (which bound, what the bound is) and SHOULD match the canonical wording above.

Fields are visited in the schema's declared order (`required` first), so a caller passing two bad inputs gets the same message from every SDK.

### 4.2 Grade

- `grade_level` MUST be within the evaluator's declared supported range (§10) → otherwise `InputValidationError`.
- Grade validation exists **iff** grade is an input: grade-free evaluators (e.g. GLA) have no grade restrictions and MUST NOT silently consume a supplied grade. Grade-ranged *outputs* (e.g. GLA's bands) are fine and declared in the payload shape.

### 4.3 Attached PDFs

An input attached with `kind: "pdf"` (§10.1) is an array of local file paths, each bounded by the `x-pdf` block on the array's items. SDKs MUST check each file, in array order, before any LLM call; nothing about a refused file is sent anywhere. `{field}` below is the input's name and index (e.g. `resource_pdf_paths[0]`) and `{path}` the path as the caller passed it.

Checks run in this order, and the first to fail decides the outcome:

1. **Size.** A path that cannot be read, or is not a regular file, is refused. The file's size is checked against `max_bytes` before it is read in full, and against `min_bytes` once read.
2. **Header.** The bytes `%PDF-` MUST lie wholly within the first 1024 bytes; otherwise the file is *unreadable*. The file's name is never consulted.
3. **Trailer.** The last 1024 bytes MUST hold `startxref` followed by `%%EOF`; otherwise the file is *unreadable*, whether or not a library could rebuild it.
4. **Parse.** The document is parsed by the SDK's PDF library. A document whose trailer `/Encrypt` resolves to a dictionary is *encrypted*, whatever its password or permissions; a `null` or missing `/Encrypt` object is not encryption. Any other parse failure makes the document *unreadable*.
5. **Pages.** Pages are counted from the page tree's `/Page` leaves, not read from `/Count`; `{pages}` below is that count. A document with no pages is *unreadable*.

Canonical messages:

| Outcome | Message |
|---|---|
| Path unreadable | `{field}: could not read file "{path}".` |
| Not a regular file | `{field}: "{path}" is not a regular file.` |
| Too large | `{field}: "{path}" is {size}; the maximum is {max_bytes}.` |
| Too small | `{field}: "{path}" is {size}; the minimum is {min_bytes}.` |
| Unreadable | `{field}: "{path}" is not a readable PDF, judged by its bytes, not its name.` |
| Encrypted | `{field}: "{path}" is encrypted; send the PDF without a password or permission restrictions.` |
| Pages | `{field}: "{path}" has {pages} page(s); it must have {min_pages} to {max_pages}.` (`page` when one) |

Byte counts read `N bytes (M MB)`: `N` with comma thousands separators, `M` the count in MiB to two decimals.

Where a provider's request names a file, each PDF is named `attachment-{n}.pdf`, `n` counting the request's PDFs from 1 in the order they are sent. The caller's path and file name are never sent.

The cases in [`sdks/conformance/pdf/`](conformance/pdf/) are the executable form of this section (§11.3).

---

## 5. Evaluation API

Every evaluator exposes **`evaluate`** (casing-mapped per §2.1). It accepts the inputs declared in the evaluator's registry definition (§10.1), passed by their canonical names (e.g. `text`, `grade_level`) — evaluator-specific inputs are declared in the registry's input schema, never as ad-hoc parameters. `evaluate` completes with the result envelope below or fails with a canonical error (§6).

### 5.1 The envelope

Every `evaluate()` call resolves to:

| Field | Type | Description |
|---|---|---|
| `evaluator` | string | The evaluator's current registry `id` (§10.1); renames are resolvable via `id_history` |
| `result` | object | Evaluator-scoped payload (§5.2) |
| `metadata` | object | Operational metadata (below) |

`metadata`:

| Field | Type | Description |
|---|---|---|
| `model` | string | Model string(s) actually used (§3.4) |
| `processing_time_ms` | int | Wall-clock time for the full evaluation |
| `token_usage` | object | `{ input_tokens, output_tokens }` summed across all steps, without deduplication |

The envelope is identical for every evaluator, in every SDK, forever. New universal facts go in `metadata`; domain facts go in `result`.

### 5.2 Payload rules

The shape of `result` is defined per evaluator in its registry definition (§10.1) and MUST be identical across SDKs. No cross-evaluator shape taxonomy is specified (Q-1). Every payload MUST satisfy:

- The full structured model output is surfaced (Principle 6) — never an empty object, never omitted, on any grade path or code path.
- Fields the output schema marks `x-model-only` are requested from the model and not returned; all other model output is surfaced.
- Individual payload fields MAY be optional or null where the declared shape says so; what is prohibited is withholding data the model returned, or an empty payload.
- Field names appear exactly as the registry's output schema declares them (§2.1).
- The shape is declared in the evaluator's registry definition and covered by its contract fixtures (§11.3).
- Evaluators producing a single ordinal/categorical judgment SHOULD use the established conventions: `score`, `label`, `reasoning`, `details` — keeping the scored evaluators consistent without mandating the shape for evaluators it doesn't fit.

---

## 6. Errors

### 6.1 Canonical taxonomy

Class names are canonical in every SDK (§2.2). An error pattern useful in one SDK MUST be added here and implemented in all. Errors classify by **fault domain** — who must act — not by mechanism.

| Class | Extends | Fault domain / trigger | Retryable |
|---|---|---|---|
| `EvaluatorError` | — | Abstract base for all SDK errors | — |
| `ConfigurationError` | `EvaluatorError` | Caller: missing/invalid key, unknown provider or model, malformed settings | No |
| `InputValidationError` | `EvaluatorError` | Caller: text or grade failed validation (§4) | No |
| `StandardNotFoundError` | `InputValidationError` | Caller: supplied academic-standard code does not exist in the Knowledge Graph | No |
| `EvaluationError` | `EvaluatorError` | Abstract base: the SDK's own evaluation logic failed after the dependency call succeeded | per class |
| `LLMOutputProcessingError` | `EvaluationError` | Model response failed parsing, normalization, or the expected output schema | Yes — immediate |
| `DependencyError` | `EvaluatorError` | Abstract base: an external system failed | per instance |
| `AuthenticationError` | `DependencyError` | 401 / 403 from the dependency | No |
| `RateLimitError` | `DependencyError` | 429 from the dependency | Yes — backoff |
| `NetworkError` | `DependencyError` | Connection failure (DNS, refused, TLS) | Yes — backoff |
| `RequestTimeoutError` | `DependencyError` | Request to the dependency exceeded its timeout | Yes — backoff |
| `LLMProviderError` | `DependencyError` | Catch-all for LLM-provider failures not mapped above | iff 5xx |
| `LLMRefusalError` | `LLMProviderError` | The LLM provider answered that it will not serve the request (a refusal) | No |
| `KnowledgeGraphError` | `DependencyError` | Catch-all for Knowledge Graph service failures not mapped above | iff 5xx |

- Abstract bases (`EvaluatorError`, `EvaluationError`, `DependencyError`) exist so callers can branch on category; the SDK never raises one directly. Languages that can enforce non-instantiation SHOULD.
- `InputValidationError` (caller's fault, never retryable) and `LLMOutputProcessingError` (model's fault, retryable — LLMs are nondeterministic) MUST NOT be merged.
- Fault domain decides classification, not subsystem: a caller-supplied unknown standards code is `InputValidationError`, even though the Knowledge Graph reports it.

- A provider refusal is a `DependencyError`, not an `LLMOutputProcessingError`: the provider decided not to serve the request, so resampling repeats the refusal and its cost. `LLMRefusalError` extends the LLM catch-all so callers already handling `LLMProviderError` keep handling it; it is the one class below a catch-all leaf.

**Extending to a new dependency:** reuse the shared subclasses (auth, rate-limit, network, timeout) — which system failed is data (`dependency`, §6.2), not a class. A new external system MAY add exactly one catch-all leaf under `DependencyError`, registered in the table above before it ships. No deeper per-integration hierarchies.

### 6.2 Fields

Every `EvaluatorError` exposes `retryable` (bool). Class defaults are the Retryable column in §6.1; the instance value is final (§6.3).

`DependencyError` and all subclasses additionally:

| Field | Type | Description |
|---|---|---|
| `dependency` | string | Canonical ID of the failed **service**: a `Provider` value (§3.3) or a service ID (e.g. `"knowledge-graph"`) — never the issuing organisation. Credentials are issuer-scoped (§3); failures are service-scoped. `"custom"` when the failing provider is a caller-supplied `llm_provider` |
| `status_code` | int \| null | HTTP status from the dependency, if available |
| `request_id` | string \| null | Dependency's request ID, for support escalation |
| `model` | string \| null | Model ID in use, when the dependency is an LLM provider |

`RateLimitError` additionally: `retry_after_ms` (int | null) — milliseconds to wait, converted from the provider's `Retry-After` seconds.

`LLMOutputProcessingError` additionally: `validation_errors` (array | null) — per-field failures (schema locations and error types) for diagnostics; the element shape is implementation-defined and not for programmatic branching.

`StandardNotFoundError` additionally: `statement_code` — the code the caller supplied.

`LLMRefusalError` additionally: `category` (string | null) — the provider's own label for why it refused (e.g. Anthropic's `reasoning_extraction`); `explanation` (string | null) — the provider's wording. Both are passed through unchanged and are null when the provider gave none.

### 6.3 Retryability is data; strategy follows the category

- `retryable` on the instance is the single source of truth; callers never memorize the hierarchy.
- Resolution order: explicit per-instance override → `true` for any 5xx → class default.
- `retryable` describes the failure condition, not whether the SDK's own attempts are exhausted: an error that outlasts the SDK's retries keeps the retryability of its underlying failure.
- Strategy is category-bound: **external failures back off, internal failures resample.** Retryable `DependencyError`s use exponential backoff with jitter, honoring `retry_after_ms` — the dependency is constrained and immediate retry worsens contention. Retryable `EvaluationError`s retry immediately — the failure is sampling variance, and waiting only adds latency.
- Default backoff (SHOULD; matches the OpenAI and Anthropic SDKs' own constants, so our retry envelope nests inside theirs): `delay = min(500ms × 2^attempt, 8000ms) × random(0.75, 1.0)`. When `retry_after_ms` is present it replaces the computed delay. The immediate-retry path applies no delay.
- The SDK's retry loop (`max_retries`, §3) retries **only** retryable errors, applying the category's strategy. It applies to every dependency, not only LLM providers.
- There is no separate strategy field: strategy is fully determined by the category, while retryability varies per class and per instance (an `AuthenticationError` never retries, a `NetworkError` usually does, an `LLMProviderError` depends on status) — hence retryability is data and strategy is not.

### 6.4 Trust boundaries

The SDK caller is a code owner who already holds the API keys and inputs; diagnostic detail is theirs. What is limited is what leaves the process by default.

| Surface | Policy |
|---|---|
| Exception attributes + cause chain | Full diagnostic detail MUST be preserved: original exception and stack trace via the language's cause chain, plus structured attributes (§6.2) and allowlisted upstream diagnostics (provider message/code/reason) when structured payloads carry them |
| Error message | MUST be diagnosable and actionable on its own; MAY include input-derived detail where it aids diagnosis; MUST NOT contain credentials or key fragments — messages propagate by default (app logs, error trackers, HTTP responses) |
| Logs | No raw input text above `DEBUG` (§7) |
| Telemetry | Error class name and sanitized schema facts (field paths, error types) only — never raw input (Principle 7) |

### 6.5 Dependency error mapping

Classify by **structured signals only** — status code, typed exception, structured error payloads (codes/reasons, walking the cause chain). Free-text message matching MUST NOT reclassify an error: wording is not a contract, and a misclassification is worse than the catch-all. Text-only failures stay in the dependency's catch-all class.

- Retry wrappers are transparent: an error reporting exhausted retries is classified by its final underlying failure.
- An unparseable response carrying an HTTP error status is the **dependency's** fault, not the model's: the body is an error page, not a malformed completion. Only unparseable *successful* responses classify as `LLMOutputProcessingError` — otherwise the immediate-retry strategy would resample against a service that is already failing.
- An upstream-provided retryability hint applies only to the catch-all class (whose rule, retryable-iff-5xx, benefits from it) and can only widen, never narrow. Classes with a definite policy keep it — an upstream flag must not make an `AuthenticationError` retryable.

| Signal | Maps to |
|---|---|
| LLM provider: 404, or 400 with structured model-not-found semantics | `ConfigurationError` |
| 404 for a resource the caller identified (e.g. a standard code or UUID) | `InputValidationError` (`StandardNotFoundError` for a standard) |
| Any other 404 | Dependency catch-all |
| 401 / 403, or structured auth codes | `AuthenticationError` |
| 429 | `RateLimitError` |
| Connection-level failure (typed) | `NetworkError` |
| Timeout (typed or 408) | `RequestTimeoutError` |
| Structured refusal signal on a successful response (e.g. Anthropic `stop_reason: "refusal"`) | `LLMRefusalError` |
| Schema-invalid or unparseable model output | `LLMOutputProcessingError` |
| Anything else | Dependency catch-all (`LLMProviderError`, `KnowledgeGraphError`, …), retryable iff 5xx |

---

## 7. Logging

Logging is a behavioral contract; the mechanism is language-idiomatic (Principle 2). Every SDK MUST:

- Never throw, block, or alter results from a logging path (Principle 5) — logging failures are swallowed.
- Emit structured context where the language allows it, using the reserved keys `evaluator`, `operation`, `error`.
- Be quiet by default (WARN-equivalent) and fully silenceable.
- Keep raw user input text out of log output above `DEBUG`; model outputs and scores MAY be logged (Principle 7).

Mechanism per language:

- **TypeScript** — config accepts `logger` (interface: `debug`/`info`/`warn`/`error`, each `(message, context?)`) and `logLevel` (`DEBUG`/`INFO`/`WARN`/`ERROR`/`SILENT`, default `WARN`) for the default console logger; `SILENT` disables it. With a custom logger, the SDK routes all output through it and applies no level filtering — level policy belongs to the logger. `logLevel` is ignored when a custom logger is provided.
- **Python** — the SDK emits to its named logger hierarchy (`learning_commons_evaluators.*`) per the stdlib library convention (`NullHandler`, no root configuration); the application owns handlers, levels, and formatting. No logging fields are required in config.

---

## 8. Telemetry

### 8.1 Semantics

- One event per evaluation — on success **and** failure, including validation failures.
- Fire-and-forget: emission MUST NOT throw or delay the return value, and is abandoned if the endpoint is unreachable. SDKs SHOULD bound in-flight telemetry with a timeout of a few seconds.
- When disabled: no event constructed, no client initialized.
- `telemetry.learning_commons_api_key` is sent as an authentication header on the request — never in the event body. When unset, events are anonymous.
- Telemetry delivery failures (non-2xx responses, transport errors) are logged at `WARN` at most once per evaluator instance, then suppressed. A rate-limited delivery (429) is logged separately, also once per evaluator instance, stating that telemetry events are being dropped. Neither affects the evaluation.

### 8.2 Event fields *(Draft — Q-6)*

| Field | Description |
|---|---|
| `timestamp` | ISO 8601 UTC |
| `sdk_version` | Package version string |
| `evaluator_type` | Evaluator ID (§10.1) |
| `grade` | Canonical grade token; omitted if the evaluator takes no grade |
| `status` | `"success"` or `"error"` |
| `error_code` | Canonical error class name on failure; omitted on success |
| `latency_ms` | Total wall-clock time |
| `text_length_chars` | Length of the text as supplied, in Unicode code points (§4.1) |
| `model` | Model string(s) used (§3.4) |
| `model_override` | `true` if an override was set; omitted otherwise |
| `token_usage` | `{ input_tokens, output_tokens }` aggregated across phases |
| `phase_details` | Array of per-phase objects (§8.3) |

### 8.3 Phase details *(Draft — Q-6)*

Each entry: `phase` (name from the registry definition), `model` (`"provider:model-id"`), `latency_ms`, `token_usage` (`{ input_tokens, output_tokens }`).

> **TODO:** the name of the per-LLM-call unit (`phase` above is a placeholder) and this schema are unresolved. Alignment plus a downstream review of existing telemetry events precedes any decision — do not build against these field names yet (Q-6).

---

## 9. Optional Capabilities

No SDK is required to build these — they exist where that SDK's users need them. Any SDK that ships one MUST implement the contract below (Principle 10). New capabilities are added here before the first SDK ships them.

### 9.1 Batch evaluation *(Draft)*

- **Never throws for item failures.** Per-item failures are returned as structured entries alongside successes.
- **Order-aligned results.** Results align index-for-index with inputs; failed items occupy their slot with the canonical error information (§6).
- **Fail-fast only for batch-level faults.** Configuration errors and invalid batch arguments raise before any item is evaluated.
- **Summary stats:** `total`, `successful`, `failed`, `average_processing_time_ms`.
- **Per-item telemetry.** Each item fires its own event exactly as a single evaluation (§8); no batch-level rollup event.
- **Bounded concurrency.** MUST bound concurrent provider calls; SHOULD expose the bound as an option.
- **Naming:** `evaluate_items` (TS: `evaluateItems`).

---

## 10. Evaluator Registry

Evaluator definitions are shared, language-neutral data: one definition per evaluator, consumed by every SDK, so evaluation behavior cannot drift between languages. The registry lives at `evals/<domain>/<skill>/<evaluator>/` — per evaluator: `config.json` (the definition), `input_schema.json`, `output_schema.json`, prompt files, and `fixtures.json`. SDKs consume these files directly (or via a build step) and do not re-validate them at runtime (§10.2); registry-side CI owns their correctness. SDKs MAY refuse, at load, a definition they cannot execute (e.g. an unsupported attachment kind); this is capability checking, not re-validation.

### 10.1 Definition schema

A definition MUST specify:

| Field | Meaning |
|---|---|
| `id` | Human-readable dotted identifier (e.g. `student_facing_text.ela_reading.background_knowledge_demands`). Appears in results and telemetry. MAY be renamed — names are not the identity |
| `stable_id` | Immutable UUID assigned at creation. The identity that survives renames; consumers aggregating across time key on it |
| `id_history` | Ordered list of prior `id` values, mapping old names to the current one |
| Stability | Stable or Experimental |
| Input schema | Every accepted input by canonical name, with bounds (§4.1) and accepted grade tokens |
| Output schema | The `result` shape (§5.2), field by field |
| Preprocessing | Derived-input entries (§10.4), each with its computation and any `required_credentials` |
| Steps | Ordered LLM steps; per step: model (`provider` + immutable model ID, §10.2), prompt, temperature (`null` = omit the parameter, for providers that do not accept one), reasoning effort (optional, in the step provider's own terms; absent = send nothing and take the model's default; a step declaring one sets temperature to `null`; not sent under a model override or to a caller-supplied provider), output cap (`max_output_tokens`, optional, at most 20,000; absent = no cap of the contract's own; reasoning tokens count against it; a completion that stops at it fails as truncated output rather than being returned; not sent under a model override or to a caller-supplied provider), `optional` flag, and `required_credentials` |

`required_credentials` sit on steps and preprocessing entries — not on the evaluator — so requirements narrow correctly: an `optional` step's credential is demanded only when a caller opts into that step. LLM key requirements are derived from the steps' providers, never declared separately (§3.1).

Grade-path variants (different model or prompt inputs per grade band) are expressed within the step definitions.

### 10.2 Model IDs are immutable versions

No floating aliases that a provider can silently re-point (Principle 8): `gpt-4o-2024-11-20`, not `gpt-4o`. Where a provider's model ID is itself an immutable release with no dated snapshot (e.g. `claude-opus-4-7`), that ID qualifies as-is.

This is a **registry authoring rule**, enforced by registry-side validation (schema checks, fixtures) — SDKs consume definitions as-is and do not re-validate them at runtime. The SDK's only duty: if the provider rejects a model ID, fail fast with `ConfigurationError` — never silently substitute. Model migrations are deliberate registry updates.

### 10.3 Prompts and structured output

Prompts MUST NOT contain LLM-framework artifacts (e.g. injected JSON-schema text). Structured output enforcement belongs at the provider/chain layer; a schema-invalid response raises `LLMOutputProcessingError`.

A system message MAY declare `variants` in place of a single file: an input name and one file per value of that input. The SDK sends the file whose key equals the caller's value for that input. The input is required and declares an `enum` of strings equal to the variant keys, so every valid input has exactly one file; registry-side validation enforces this (§10). An SDK MUST refuse, at load, a definition whose variant keys differ from that enum.

### 10.4 Derived inputs

Computed prompt inputs are part of the contract, declared as preprocessing entries in the registry definition — including their computation and, where needed, per-language implementation bindings. Where FK score is used, it MUST be the Flesch-Kincaid Grade Level formula, rounded to 2 decimal places.

---

## 11. Process

### 11.1 Adding a new evaluator

Before implementation begins, the evaluator's registry definition (§10.1) MUST be written and approved by maintainers of every SDK — the definition PR is the agreement artifact.

### 11.2 Adding a new SDK

A new SDK claims conformance by satisfying the checklist and passing the shared contract fixtures (§11.3). Optional capabilities are conformant if absent or implemented per contract.

| # | Criterion |
|---|---|
| C-1 | Config surface per §3, casing-mapped per §2.1; construction fails fast per §3.1 |
| C-2 | Full canonical error taxonomy (§6.1) with fields (§6.2), data-driven retryability (§6.3), safe messages (§6.4), provider mapping (§6.5) |
| C-3 | Input validation order, messages, and limits per §4 |
| C-4 | Result envelope (§5.1) and payload invariants (§5.2) for every implemented evaluator |
| C-5 | Logging behavior per §7 (mechanism is language-idiomatic) |
| C-6 | Telemetry semantics and event schema per §8 |
| C-7 | Derived-input computation and structured-output enforcement per §10.3–10.4 (registry authoring rules in §10.2–10.3 are validated registry-side, not by SDKs) |
| C-8 | Every implemented evaluator matches its registry definition (§10.1) and passes its contract fixtures (§11.3) |
| C-9 | Any name divergence follows §2.2 (expected: none) |

### 11.3 Contract fixtures — the executable spec

Cross-SDK behavior is verified by shared, language-neutral fixture files (per-evaluator cases plus spec-level fixtures for cross-cutting rules), executed by a per-language harness in each SDK's CI. Fixtures live in the registry alongside each evaluator's definition (`fixtures.json`, §10). Cross-cutting fixtures live under `sdks/conformance/<rule>/`, each a `cases.json` naming its inputs and the outcome every SDK must produce: so far, attached PDFs (§4.3).

- Every SDK MUST run the fixtures for each evaluator and capability it implements; a fixture failure is a conformance failure.
- A spec change that alters observable behavior MUST land with fixtures expressing it. Prose without fixtures is a **SHOULD**, not a MUST, until fixtures exist.
- Minimum coverage: input-validation outcomes and messages (§4), error mapping (§6.5), model strings (§3.4), envelope and payload shapes (§5), telemetry event shape (§8.2).
- Fixtures MUST NOT require live provider calls; they run against recorded/stubbed provider behavior.

---

## 12. Spec Lifecycle

### 12.1 Governance

- The spec changes by pull request, approved by at least one maintainer of **each** SDK; small clarifications need one maintainer.
- Substantive proposals SHOULD start as a short design note in the PR: motivation, alternatives, migration impact per SDK.
- Every normative change adds a changelog line ([Appendix B](#appendix-b-spec-changelog)).
- Open design questions live in [Appendix A](#appendix-a-open-questions) — promoted into the spec or closed with a recorded rationale, never silently dropped.

### 12.2 Versioning

- The spec is SemVer-versioned, independent of SDK packages. Pre-1.0, minor bumps may break; post-1.0, breaking changes to non-Draft content require a major bump.
- **SDK packages follow semantic versioning**, independently per language, and optimize for backward compatibility wherever reasonably possible.
- When a breaking SDK change is needed, it MUST be represented by a major version bump, documented in the changelog, and supported with migration documentation where possible.

### 12.3 Compatibility policy

Applies to non-Draft spec surfaces and Stable evaluators; Draft content and Experimental evaluators are exempt. Breaking is judged from the **user's** point of view:

- **Non-breaking:** adding fields to results, events, or config; adding evaluators, error subclasses, or capabilities; widening accepted inputs; improving error messages within §4.1's same-facts rule.
- **Breaking (major bump + deprecation):** removing or renaming any public name; changing a field's type, unit, or semantics; narrowing accepted inputs; changing a registry definition's models, steps, temperature, reasoning effort, or output cap in a way that changes evaluation results.
- Consumers of results, events, and registry data MUST treat unknown fields as forward-compatible (ignore, don't fail).

**Deprecation:** a renamed or removed surface keeps a working, warning-emitting alias for at least one minor release of every affected SDK.

**Evaluation-behavior changes** (model or prompt updates) are versioned in the registry and communicated in SDK changelogs even when the API is unchanged — users experience a score shift as a breaking change, whatever SemVer says.

---

## Appendix A: Open Questions

Resolved questions are removed once their resolution is codified in the spec body and recorded in the changelog (Appendix B). Question numbers are never reused.

| # | Question | Notes |
|---|---|---|
| Q-1 | Payload shape taxonomy — should evaluator families (QTC, feedback, standards alignment, …) share declared payload profiles? | Deferred (§5.2) until the feedback and math evaluator classes mature |
| Q-2 | Should registry definitions carry a version (prompt/model revision) surfaced in result `metadata`? | Would let users pin/detect evaluation-behavior changes (§12.3) programmatically |
| Q-3 | Per-rule requirement IDs (OpenFeature-style `[ERR-3]`) | Adopt if fixtures and docs need finer-grained references than section numbers |
| Q-4 | Timeout defaults and configurability (`timeout_ms` in config?) | `RequestTimeoutError` exists but no canonical timeout knob or default defines when it triggers; resolve before 1.0 |
| Q-5 | Anonymous telemetry identity: should the spec define the SDK-generated `client_id`, and where does it travel (header vs event body)? | TS ships a persisted per-install UUID sent as `X-Client-ID`, but nothing downstream reads it — all anonymous events share one `anonymousId`. Needs the collector-side design before the spec commits |
| Q-6 | Finalize the telemetry event schema and wire transport (§8.2–8.3, Draft) and migrate spec + TypeScript SDK + collector in one coordinated change | Requires alignment plus a downstream review of existing telemetry events before any decision. Scope includes transport (endpoint resolution, header names, encoding). Recorded recommendations: `step`/`step_details` top-level (registry vocabulary follows); per-input `inputs` map of lengths replacing `text_length_chars`; adopt `sdk_language`; `evaluator_type` → `evaluator`; `grade` → `grade_level`; per-step `error_code` replacing `schema_validation_failed`; unify `latency_ms`/`processing_time_ms` |
| Q-7 | Per-language runtime & packaging contracts | Surfaces the spec does not yet cover: sync/async posture (esp. Python), thread safety and evaluator reusability, resource lifecycle/cleanup, cancellation, ESM/CJS + minimum runtime versions, `py.typed`/typing guarantees |
| Q-8 | Batch result shapes (§9.1, Draft) | Input item shape, result envelope (`results` + `summary` field names), failed-slot representation, and the canonical concurrency option must be defined before §9.1 leaves Draft |

---

## Appendix B: Spec Changelog

| Version | Date | Changes |
|---|---|---|
| 0.3.0 | 2026-12-10 | Prompt variants (§10.3): a system message chosen by the value of one enum input |
| 0.2.0 | 2026-12-09 | Attached PDFs (§4.3): check order, trailer, encryption, page counting, canonical messages, file names; cross-cutting conformance fixtures under `sdks/conformance/` (§11.3) |
| 0.1.0 | 2026-10-19 | Initial specification: design principles; naming and canonical value forms; configuration and purpose-scoped credentials; input validation; the `evaluate()` contract and result envelope; fault-domain error taxonomy with retry strategy and trust boundaries; logging; telemetry; optional capabilities; the evaluator registry; contract fixtures and conformance; lifecycle, versioning, and compatibility policy |
