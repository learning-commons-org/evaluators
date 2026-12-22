---
name: new-evaluator
description: >
  Wire an existing evals/ contract into both SDKs: generate the contract mirrors,
  implement and register the evaluator in the Python and TypeScript SDKs, and
  verify it with unit tests and live integration tests. Use when adding a new
  evaluator whose contract directory already exists under evals/.
argument-hint: "<family>/<subject>/<evaluator> [<more contracts>…] (e.g. durable-skills/ela-writing/critical-thinking)"
disable-model-invocation: true
---

# New evaluator: wire a contract into both SDKs

Takes an evaluator whose **contract already exists** under `evals/` and ships it in
both SDKs. This skill does not author contracts; it implements them.

## Several evaluators in one change

A contract PR can add more than one evaluator, often siblings with the same shape
(for example Subject Matter Accuracy and Classroom Readiness, which share one input,
attachment and output shape). Pass every contract path, and read each step below as
applying to **every** evaluator. Never do a step for one evaluator and assume it holds
for the rest: a check that skipped an evaluator was not run for it.

- **Step 0:** check every contract, and report every missing file at once.
- **PR shape:** ship one PR per SDK that covers all of them when they come from the same
  contract PR or share a shape, titled `add the <Name> and <Name> evaluators`.
  Otherwise, run the skill once per evaluator.
- **Steps 1–2:**
  - Each evaluator gets its own module, registration, export, generated schema
    and `.gitattributes` line. Only the TS README rows that `docs.test.ts` requires
    belong in the change (see "READMEs" in Step 6).
  - A shared unit-test suite is fine when the contracts share a shape (one suite
    subclassed or parametrized per evaluator), as long as every evaluator runs
    through it.
  - Update the pinned evaluator counts and lists for all of them.
- **Step 3:** give the parity reviewer every contract path and canonical id.
- **Step 4:**
  - **Item 2:** capture and diff the events of every evaluator.
  - **Item 3:** send one live event per evaluator per SDK. Two evaluators means two
    events from each SDK. It's still one event per evaluator, so don't loop it.
  - **The PR comment:** each SDK's telemetry comment covers every evaluator. Open with
    a table of evaluator, HTTP status, and when and on which commit it ran, then give
    one `json` block of the request body per evaluator.
- **Step 5:**
  - **Live tests:** run them for every evaluator, and report results per evaluator.
  - **Example outputs:** one fixture per evaluator, the same fixtures in both SDKs. QA
    each output on its own, then compare the SDKs per evaluator.
  - **The PR comment:** each SDK's example-output comment has one section per
    evaluator, each with its fixture link, QA summary and full envelope. Put the
    envelopes in `<details>` blocks to keep the comment readable.
- **Step 6:** PR descriptions name every evaluator, with per-evaluator results.
- **Before you finish:**
  - Check each PR's description and each comment you posted names every evaluator's
    canonical id. Counting the ids in each comment body as you read it back is enough.
  - If a comment missed an evaluator, run what's missing and edit that comment to add
    it. Adding a missed evaluator isn't a change to what the event carries, so the
    "post a new comment" rule in Step 4 doesn't apply.

## Step 0 — Precondition: the contract must exist. Error out if it doesn't.

The argument is the contract's directory under `evals/`, so it is kebab-case
(`durable-skills/ela-writing/critical-thinking`). Resolve it to
`evals/<family>/<subject>/<evaluator>/`.

The same evaluator is spelled three ways, and each step below says which one it
uses:

| Where                                   | Spelling   | Example                                        |
| --------------------------------------- | ---------- | ---------------------------------------------- |
| `evals/` and TS SDK paths               | kebab-case | `durable-skills/ela-writing/critical-thinking` |
| Python SDK modules and test files       | snake_case | `durable_skills/ela_writing/critical_thinking` |
| Canonical id (`evaluator.id` in config) | dotted     | `durable_skills.ela_writing.critical_thinking` |

**Stop immediately with an error** — do not scaffold anything, do not create the
directory — unless the directory exists and contains all of:

- `config.json`, `input_schema.json`, `output_schema.json`, `fixtures.json`
- every file `config.json` names in a `source_path`: each step's prompt
  messages (`steps[].prompt.messages[].source_path`) and any preprocessing
  resources. Single-step evaluators usually name `system.txt` and `user.txt`, but
  multi-step ones don't (sentence-structure uses `analysis-*.txt`,
  `complexity-*.txt`, and `rubric-*.txt`), so read the names from the config
  rather than assuming them.

Report exactly which files are missing and tell the user to add the contract
first (see `evals/_schemas/` for the config and fixtures schemas).

While there, read `config.json` to learn what you are implementing: single-step
vs multi-step, the providers it declares (which decide the integration-test API
keys), and any dependencies (e.g. the Knowledge Graph) or `x-image` input bounds.

Then check the contract is one the SDKs' shared tests can run. `scripts/check.py`
passing is not enough: `eval-fixtures` skips a contract that doesn't declare
`fixtures` in its config. Check these things by hand:

- **Fixture inputs match `input_schema.json`.** Both SDKs' conformance,
  prompt-parity, telemetry and injected-provider tests run every registered
  evaluator on the first case of its `fixtures.json`. So validate each case's
  `input` against `input_schema.json`: no extra keys, required inputs present,
  arrays where the schema says array. File paths are relative to the contract
  directory.
- **Every file a fixture names exists.** Resolve each path in an attached input
  (e.g. `resource_pdf_paths`, `resource_image_paths`) against the contract
  directory, usually under its `resources/` folder, and check the file is there.
  A missing file only shows up later, as a failure in a shared test.
- **A `grade_level` input declares an `enum` equal to `supported_grades`.** Both SDKs'
  conformance tests require it.

If any of these fails, stop and raise it on the contract PR, with the exact fix. Don't
patch the contract on your branch. If you need to keep going while the contract PR
is updated, use a throwaway local patch you never commit. Then drop it, rebase onto
the fixed contract and regenerate before you commit anything.

**List the contract directory, not just what `config.json` names.** A contract can
carry data the SDKs depend on that the config never references. For example, the
instructional-materials evaluators keep the dimensions each subject must rate in
`rubric.json`, with their ids, names, `essential` flags and order. Treat every
such file as part of the contract: the SDKs implement it, the parity review
compares it, and a change to it is a contract change. See "Contract data the
config doesn't name" below for how to implement it.

**Check the contract's files may be pushed.** Fixtures, `resources/` and
notebooks can carry partner or licensed material, such as worksheets from a
partner dataset approved for internal use only. Any SDK branch stacked on the
contract PR carries those files too, so pushing it publishes them again, even if
they're later removed from the contract PR. If you find such files, or the
contract PR or its discussion says the data is restricted, tell the user. Build
and test locally, and don't push or open the SDK PRs until the user confirms the
files are cleared or have been removed from the contract branch's history.

## Step 1 — Python SDK (`sdks/python/`)

Run every command in this step from `sdks/python/`.

1. **Bundle the contract**: a new contract must be named explicitly the first
   time — bare `make generate-contracts` only regenerates contracts that are
   already bundled. The make target runs `scripts/generate_contracts.py` for
   you, and `CONTRACT` is a path relative to `sdks/python/`:

   ```shell
   make generate-contracts CONTRACT=../../evals/<family>/<subject>/<evaluator>/config.json
   ```

   This bundles the contract into
   `src/learning_commons_evaluators/contracts/_generated/...` and emits the
   schema module under `src/.../schemas/<family>/<subject>/`. Never hand-edit
   either; `make check-generated` must pass afterwards (from then on, plain
   `make generate-contracts` covers it).
2. **Implement** `src/.../evaluators/<family>/<subject>/<evaluator>.py`, modeled
   on the nearest sibling. Add any missing `__init__.py` files in the package
   chain. To find the nearest sibling, diff the new `config.json` against its
   neighbours' (same family first): matching `preprocessing`, step count, and
   output shape usually point at a near-exact template. Good starting points, by
   contract shape:
   - single-step: `durable_skills/ela_writing/critical_thinking.py`
   - single-step with preprocessing (the common text-complexity shape: `{fk_score}`
     from `textstat`): `text_complexity/ela_reading/meaning_directness.py`
   - multi-step with preprocessing: `text_complexity/ela_reading/sentence_structure.py`
     (preprocessing feeds two sequential LLM steps)
   - multi-step with a branch: `text_complexity/ela_reading/vocabulary_complexity.py`
     (one step feeds a grade-dependent choice between two others)
   - multi-step with a Knowledge Graph dependency:
     `academic_standards_alignment/mathematics/math_standards_alignment.py`
3. **Register and export**: add it to `EVALUATORS` in `evaluators/registry.py`
   (taxonomy order: family, then subject, then alphabetical) and thread the
   public name, plus its `<Name>Input` / `<Name>Output` models, through
   `evaluators/__init__.py` and the package `__init__.py`. The
   registry-conformance tests (`tests/unit/evaluators/test_registry*.py`) will
   tell you if wiring is incomplete.
4. **Unit tests**: add `tests/unit/evaluators/<family>/<subject>/test_<evaluator>.py`
   (construction, input validation, score/judgment mapping), mirroring the
   sibling evaluator's tests. Then update the suites that pin the evaluator list,
   which fail with only a bare count mismatch:
   - `tests/unit/evaluators/test_registry_conformance.py`: the
     `len(EXPORTED) == N` and `len(CONTRACT_DRIVEN) == N` asserts.
   - `tests/unit/evaluators/test_registry.py`: the ordered list of every id.
   - `tests/unit/schemas/test_generated_outputs.py`: add a shape test for the new
     output model, next to its family's.
   - `test_cross_sdk_prompts.py`, wherever it enumerates evaluators.
5. **Integration test**: usually nothing to add.
   `tests/integration/test_pilot_evaluators.py` already runs every registered
   evaluator whose contract declares an `outcome` and no attachments against its
   `fixtures.json`, judging adjacency by the scales listed at the top of that
   file (`COMPLEXITY_ORDER`, `GRADE_BAND_ORDER`, …). If the new evaluator's
   labels are on a scale not listed there, add it. A label with no neighbours,
   such as `more_context_needed`, needs nothing. Add a dedicated
   `tests/integration/test_<evaluator_snake_case>.py` only when the pilot suite
   excludes the evaluator (no `outcome`, or attachments), using the
   `conftest.py` helpers (`fixtures_for` / `keys_for`). It must skip cleanly
   when keys are absent.
6. **README**: don't update `sdks/python/README.md` by default. README changes go
   in a follow-up docs PR (see "READMEs" in Step 6). No Python test checks the
   README.
7. **Verify**: `make verify` (runs check-generated, lint, format-check,
   typecheck, pip-check, and the unit suite).

## Step 2 — TypeScript SDK (`sdks/typescript/`)

Run every command in this step from `sdks/typescript/`.

1. **Generate the schema module**: the first generation must name the config
   explicitly — `npm run generate:schemas` passes `--all`, which only selects
   contracts whose generated module already exists (and the generator rejects
   `--all` combined with named paths). Run:

   ```shell
   npx tsx scripts/generate-schema-cli.ts ../../evals/<family>/<subject>/<evaluator>/config.json
   ```

   which writes `src/schemas/<family>/<subject>/<evaluator>.ts` (covered by
   `npm run generate:schemas` from then on). Then add the **repository-relative**
   entry to the root `.gitattributes` generated-file list:

   ```text
   sdks/typescript/src/schemas/<family>/<subject>/<evaluator>.ts linguist-generated=true
   ```

   The TS schema modules are listed one by one, and
   `tests/unit/scripts/generate-schema.test.ts` fails if the list and the
   GENERATED markers disagree.
2. **Implement** `src/evaluators/<family>/<subject>/<evaluator>.ts`, modeled on
   the TS counterpart of the Python sibling you picked (same name in
   kebab-case, e.g. `text-complexity/ela-reading/sentence-structure.ts`).
3. **Register and export**: wire `src/evaluators/registry.ts`,
   `src/evaluators/index.ts`, and `src/index.ts`.
4. **Unit tests**: dedicated tests under `tests/unit/evaluators/` plus the
   suites that enumerate evaluators:
   - `registry-conformance.test.ts`: add the evaluator to `SDK_OUTPUT_SCHEMAS`.
     If you don't, it fails with a bare `expected N to be N+1`.
   - `functional-api.test.ts`: the shared `{ text, grade_level }` table uses
     grade `'10'`, so an evaluator with narrower `supported_grades` needs its
     own case rather than a row in that table.
   - `declarations.test.ts`, `scripts/generate-schema.test.ts`, and
     `tests/utils/test-helpers.ts` if it carries per-evaluator fixtures.
   - `docs.test.ts` fails unless `sdks/typescript/README.md` lists every
     exported evaluator in its evaluator/functional-API table. Add only that one
     row per evaluator (class, helper, typical input), without re-padding the
     rest of the table. Leave the family table, prose and Docs links to the
     follow-up docs PR (see "READMEs" in Step 6).
5. **Integration test**: `tests/integration/<evaluator>.integration.test.ts`,
   following the skip-without-keys pattern in `tests/README.md`. Import the
   contract's `fixtures.json` directly
   (`../../../../evals/<family>/<subject>/<evaluator>/fixtures.json`) and map
   each case to a `BaseTestCase`, rather than pasting passages into the test,
   so it can't drift from the contract. Derive `acceptable` from the contract's
   tolerance: neighbouring levels when `allow_adjacent_levels` is true, none for
   labels without neighbours. Size the per-case timeout for three attempts of
   *the contract's* model. Sibling suites use 2 minutes, which suits Gemini
   Flash, but a slower model can need ~80 s a call (`gemini-4-carbon` at
   temperature 1 did). `it.concurrent.each` keeps the suite's wall time down.
6. **Verify**: `npm run lint && npm run typecheck && npm run test:unit`. If you
   touched the entry points, also
   `npm run build && npm run verify:dist && npm run verify:package` — the
   verify scripts check `dist/`, and nothing else builds it, so without a fresh
   build they fail on missing declarations or validate stale exports.

## Shared tests that assume the usual evaluator shape

The shared suites were written against the evaluators that existed when they were.
An evaluator that differs needs a narrow, explicit adjustment to those tests, never a
workaround in the evaluator. Expect these:

- **No `outcome`** (the output isn't one verdict, e.g. one rating per rubric
  dimension). These tests assume an `outcome` exists; relax each one only for an
  evaluator whose contract declares none:
  - **Python** (`test_registry_conformance.py`): "every factory-built evaluator
    produces a single judgement" and `read_outcome(...).score is not None`.
  - **TypeScript** (`registry-conformance.test.ts`): `readOutcome` finds a verdict.

  With no `outcome`, `read_outcome` / `readOutcome` should report no score.
- **No free-text input** (only files and enumerated choices):
  - **Python's minimum-length conformance test:** skip it for such evaluators.
  - **Python's telemetry test that no event carries the input text:** it must accept
    an evaluator whose only leakable inputs are file paths, and expect
    `text_length_chars` to be 0.

  Both SDKs report 0 there, which is the same behaviour.
- **Fixtures that pin something other than a top-level output field** (e.g. one
  entry of a list): TS's "schema accepts the fixture values" test can't match
  them. Add the evaluator to `FIXTURE_VALUE_GAPS` with a comment saying why. The
  list fails loudly once the gap closes.
- **The first evaluator to use a contract feature** (e.g. PDF attachments, prompt
  variants): shared test fakes lag behind. TS's conformance and functional-API mock
  providers declared image support but not `supportsPdfAttachments`. Update the
  fakes to declare the capability; don't route around them.
- **Prompt variants** (`variants` on a system message): TS takes the texts through
  `systemPrompts`, keyed by input value, and only checks the keys. Add a unit test
  that, for each key, compares the text sent with the file the contract's
  `variants.files[key].source_path` names. Python reads by path, so a swapped TS
  import would otherwise go unnoticed.

## Contract data the config doesn't name, and output checks

Some evaluators check the model's output against contract data after it parses,
for example the instructional-materials rubric check, which rejects a response
whose dimension ids for the subject are missing, repeated or from another
subject. Implement both halves the same way in both SDKs.

**The data.** If the SDKs copy a contract file into code (Python's `_rubric.py`,
TS's `rubric.ts`), add a unit test in each SDK that loads the contract file and
asserts the copy equals it: every id, name, flag and the order. Then a contract
change that isn't copied over fails the tests instead of shipping drift.

**The check.** Run it inside each SDK's retry path, so a rejected response is
resampled like one that failed its schema, with the same retry budget:

- **Python:** override `_checked_output` on the `SingleStepEvaluator`. It runs
  inside `call_with_resampling`, so raising `LLMOutputProcessingError` resamples.
- **TypeScript:** the `checkOutput` hook on the definition runs after the
  provider call, outside any retry, so a rejection throws straight away. This
  is DSCR-2791. Until it's fixed, make the check retry in TS too, or say in
  both PR descriptions that TS fails calls Python would retry.

Test it in both SDKs with a stubbed provider:

- first response rejected, second accepted → the evaluation succeeds after two
  calls;
- every response rejected → `LLMOutputProcessingError` after the same number of
  calls in both SDKs;
- the error event records the rejected sample's `stage_details` entry and token
  usage, since the call was billed.

Also normalise the same fields on both sides. The rubric check, for example,
returns ratings in rubric order, with `dimension` and `essential` taken from the
rubric rather than from the model.

## Step 3 — Cross-SDK parity review (required once both implementations exist)

Once Steps 1 and 2 are done and their unit suites pass, have the
`cross-sdk-parity-reviewer` agent (`.claude/agents/cross-sdk-parity-reviewer.md`)
review the change before spending money on live tests. Delegate it to a fresh
subagent, so the review isn't anchored on your reading of the code. Give it:

- the contract path and canonical id;
- the diff to review: both SDKs' changes against the contract branch or `main`,
  e.g. `git diff <base> -- sdks .gitattributes`;
- the nearest sibling you modeled on (Step 1.2), as the baseline for envelope,
  registry, and outcome wiring;
- the drift-check commands (`make check-generated` in `sdks/python/`,
  `npm run generate:schemas:check` in `sdks/typescript/`), plus any environment
  notes from the Troubleshooting section that apply;
- every prompt variant the contract can send, if there are any. That means each
  `variants` file, keyed by input value (e.g. each `subject`), and each conditional
  step's prompts (e.g. a grade band). Ask for every variant to be compared, not a
  sample.

The reviewer is read-only. Then:

- **Fix every finding on a spec-bound surface** (evaluator set and names,
  envelope, config, errors, registry, `read_outcome` / `readOutcome`) in this
  change, and re-run the affected unit suites. For a finding that is an open
  question in `sdks/SPEC.md` Appendix A, raise it with the user rather than
  resolving it locally.
- **Call out, don't fix,** existing parity issues: findings that predate the
  change or reach beyond the new evaluator (e.g. a shared test harness that
  judges fixtures differently on each side). Fixing them is outside this skill.
  List each one, with its file:line references, under an "Existing parity
  issues" heading in your summary and the PR descriptions, so they're visible
  without growing the change.
- Include the reviewer's verdict line in your summary and the PR descriptions.

If the agent definition isn't in your checkout, say so and do the same
three-leg comparison yourself: the `evals/` contract against each SDK's
implementation and generated mirror.

**Compare every prompt variant's request, whatever the reviewer covered.** When
the evaluator sends a different prompt depending on an input (`variants`, or
conditional steps), run each variant through both SDKs' public APIs with a stub
provider. That needs no model calls: a `llmProvider` / `llm_provider` that records
the request, or Python's `ProviderFactory` from `tests/unit/conftest.py`. Use one
input per variant: each `subject`, each grade band. For each variant, check:

- the system and user prompts each SDK sends, after placeholders are filled in,
  are byte-identical to each other;
- each prompt template the SDK loads, before rendering (TS's imported text,
  Python's file read), hashes to the `sha256` the contract declares for it. Don't
  hash the sent prompt: the contract hashes the source file, placeholders such as
  `{text}` and `{grade}` included, so a correctly filled-in prompt won't match;
- the request around them matches: attachments, temperature and model.

Report it as a table, one row per variant. Compare requests, not responses: model
output varies between runs even within one SDK, so explanations can't be compared
across SDKs. The deterministic part of parity is what each SDK sends. Given
identical requests, the per-variant live results in Step 5 are the evidence that
each variant works in both SDKs.

## Step 4 — Telemetry check

Commit both SDKs' changes on their branches before the live parts of Steps 4 and 5.
They don't need to be pushed. That way the live telemetry check and the example
outputs run on the SHA the PR will carry, and the PR comments can cite it. If a run
happened on uncommitted work, the comment must say so, and must say whether the code
involved changed in the commit.

Both SDKs' telemetry events land in one collector and are aggregated together, so
the new evaluator must report itself the same way from each side. Coverage is
uneven, so check it directly:

1. **Python** parametrizes its emission suite over the registry. Confirm it picks
   up the new evaluator:
   `pytest tests/unit/telemetry/test_emission.py -k <evaluator_snake_case> -v`
   (from `sdks/python/`, with `PYTHONPATH=src` in a worktree). If nothing is
   selected, the registry wiring is wrong.
2. **TypeScript** has no per-evaluator telemetry suite. Its telemetry tests use
   one representative evaluator, and the cross-SDK oracle
   (`tests/fixtures/telemetry-events.json`, replayed by Python's
   `test_cross_sdk_events.py`) covers one evaluator per base class. So capture
   the events the new evaluator actually emits on both sides, and diff them:
   - Write a **throwaway** test in each SDK. Don't commit it. Each one stubs the
     provider and records what the telemetry client is handed, for one
     successful evaluation and one rejected input (e.g. a grade outside
     `supported_grades`):
     - TS: mock `src/telemetry/client.js` and `src/providers/index.js` as
       `tests/unit/evaluators/telemetry-input-text.test.ts` does.
     - Python: use the `providers` fixture and monkeypatch
       `TelemetryClient.send` to collect `event.payload()`.
   - Give both stubs the same token usage (Python's fake provider reports 7 in,
     3 out), then compare the events with `timestamp`, `sdk_version`, and every
     `latency_ms` masked, which is what the oracle masks too. They should be
     identical, including key order.
   - Check the values against the contract, not just against each other.
     - **For both events:**
       - `evaluator_type` is the canonical id.
       - `provider` is the `provider:model` of the step the event is about,
         worked out per event. For a single-step contract that's its one model.
         For a multi-model contract, both SDKs report:
         - on success, the last step that ran;
         - when a step fails, that step;
         - when the call is rejected before any step runs (e.g. input
           validation), the first declared step.

         The oracle's Sentence Structure events show it: their first step is
         Anthropic, but a successful event reports `openai:…`.
       - No event carries the evaluated text, or an attached file's path or name.
     - **For the successful event:**
       - `grade` is the contract's string token, even when Python was given an int.
       - There is one `stage_details` entry per step that ran, named by the
         contract's step id.
       - `text_length_chars` is the length of the text, or 0 when the evaluator
         has no free-text input.
     - **For the rejected input:**
       - `status` is `"error"`, with the right `error_code`.
       - Both SDKs validate before recording the grade and text length, so the
         event carries `grade: ""`, `text_length_chars: 0`, and no token usage or
         stage details. That's the conforming wire format, matching the
         committed oracle's `single-step/rejected-input` case, not a defect.
   - Delete the throwaway tests, and confirm `git status` is clean before
     committing.
3. **Live delivery to the collector (required).** The captures above never leave
   the process, and the live suites in Step 5 run with telemetry off. So run one
   real evaluation per SDK with telemetry **on** (the default), and confirm the
   production collector accepted an event naming the new evaluator. Both SDKs
   send fire-and-forget and swallow delivery errors, so wrap the HTTP call to see
   the response. The wrapper passes the request through unchanged and records the
   collector's reply. Use throwaway scripts kept outside the repo, with keys
   exported from `evals/.env` and
   `NO_PROXY=api.learningcommons.org no_proxy=api.learningcommons.org` (the
   collector shares the Knowledge Graph's host, so a local re-signing proxy
   breaks it too).
   - Python (run from `sdks/python/` with `PYTHONPATH=src`, and not with
     `python -I`, which ignores it):

     ```python
     import asyncio, json, os, httpx
     from learning_commons_evaluators import <Name>Evaluator
     from learning_commons_evaluators.telemetry import client as telemetry_client

     seen, _post = [], httpx.Client.post
     def post(self, url, *a, **kw):
         response = _post(self, url, *a, **kw)  # the real request still goes out
         if "evaluators-telemetry" in str(url):
             body = json.loads(kw.get("content") or "{}")
             seen.append({"status": response.status_code, "payload": body})
         return response
     httpx.Client.post = post

     evaluator = <Name>Evaluator(<provider>_api_key=os.environ["<PROVIDER>_API_KEY"])
     # <one fixture's input>, with attached paths resolved as in Step 5.
     asyncio.run(evaluator.evaluate(**<one fixture's input>))
     telemetry_client.flush(10)
     print(telemetry_client.COLLECTOR_ENDPOINT, json.dumps(seen, indent=2))
     ```

   - TypeScript, against a fresh `npm run build`. Wrap `fetch` before importing
     the SDK:

     ```js
     const seen = [], pending = [], realFetch = globalThis.fetch;
     globalThis.fetch = (input, init) => {
       const url = String(input?.url ?? input), p = realFetch(input, init);
       if (url.includes('evaluators-telemetry')) {
         const body = JSON.parse(init?.body ?? '{}');
         pending.push(p.then((r) => seen.push({ status: r.status, payload: body })));
       }
       return p;
     };
     const { <Name>Evaluator } = await import('<repo>/sdks/typescript/dist/index.js');
     // <one fixture's input>, with attached paths resolved as in Step 5.
     await new <Name>Evaluator({ <provider>ApiKey: process.env.<PROVIDER>_API_KEY }).evaluate(<one fixture's input>);
     await new Promise((r) => setTimeout(r, 500));
     await Promise.all(pending);
     console.log(JSON.stringify(seen, null, 2));
     ```

   - **Pass:** each SDK made exactly one POST to
     `https://api.learningcommons.org/evaluators-telemetry/v1/events`, the
     collector answered 2xx (it returns 204 only after validating the event and
     forwarding it to Segment), and the body carried the canonical id as
     `evaluator_type` with `status: "success"`. Before trusting the result,
     check the printed endpoint is that committed URL: a stray local edit
     pointing it elsewhere, such as a port-forwarded dev collector, would pass
     while proving nothing.
   - **Fail:** no POST at all, a non-2xx reply (report the status), or the wrong
     `evaluator_type`. A missing key or an unreachable collector means the check
     was **not run**, and you should say so, not that it passed.
   - **Comment the payload on each SDK's PR.** Once the check passes, post on
     the Python PR what the Python run sent, and on the TS PR what the TS run
     sent. When the change adds several evaluators, run the check for each of them,
     and cover them all in that one comment (see "Several evaluators in one
     change"). Include:
     - the collector URL and the HTTP status it returned;
     - the commit SHA the run used and when it ran;
     - the request body, verbatim, as a `json` code block.

     Post the body only, **never the request headers**: `X-Client-ID`
     identifies the machine and `X-API-Key` is a credential. Before posting,
     confirm the body has no input text in it. It never should, so if it does,
     don't post: stop and report it as a privacy defect. Follow any
     comment-attribution rules the user or repo has. If a later commit changes
     what the event carries, re-run the check and post a new comment rather
     than editing the old one.
   - This is one real event per SDK, per evaluator, in production analytics, which is the point
     of the check. Don't loop it. A 2xx doesn't prove every field survived,
     because the collector silently strips keys it doesn't know. The field-level
     diff in item 2 covers that.
4. **Act on what you find.** A difference this change causes is a defect in this
   change. Fix the side that departs from the TypeScript events, which are the
   oracle's reference. A difference that predates the change is an existing
   parity issue: call it out as in Step 3. Add a case to the oracle only when the
   evaluator brings a new shape it doesn't cover, such as a new base class. Then
   regenerate it with `UPDATE_TELEMETRY_ORACLE=1 npm run test:unit` and run
   Python's `test_cross_sdk_events.py` against it.

## Step 5 — Live integration tests (required before calling it done)

Keys live in `evals/.env` (`OPENAI_API_KEY`, `GOOGLE_API_KEY`,
`ANTHROPIC_API_KEY`, `LEARNING_COMMONS_API_KEY`) — neither SDK loads that file
itself, so export it into the environment:

```shell
set -a; source evals/.env; set +a
```

Then, scoped to the new evaluator:

```shell
# Python (from sdks/python/): the pilot suite covers it (see Step 1.5). Use the
# snake_case name: pytest -k expressions use underscores, so a kebab-case name
# selects nothing. Use the dedicated test file instead if you added one.
RUN_INTEGRATION_TESTS=1 pytest tests/integration/test_pilot_evaluators.py -k <evaluator_snake_case> -n 6 -rA

# TypeScript (from sdks/typescript/)
RUN_INTEGRATION_TESTS=true npm run test:integration -- <evaluator>
```

If the evaluator depends on the Knowledge Graph, also set
`NO_PROXY=api.learningcommons.org` (a local system proxy re-signs KG TLS and
breaks the calls). Run the live tests on **both** sides and report the actual
results — a skipped suite is not a pass; if a key is missing from `evals/.env`,
say so rather than skipping silently.

**Check that every prompt was exercised live.** List every prompt file the contract
can send: each step's messages, each `variants` file, and the prompts of each
conditional step. Then map each fixture case to the files it uses: the variant its
input selects, and the steps whose `condition` holds for it. Every file must be
used by at least one live case in each SDK.

- **Report per file:** how many cases used it, and the results for those cases,
  so a variant that only passes in some subjects or grade bands is visible.
- **A file the fixtures don't reach:** run one live case for it in each SDK, e.g.
  a fixture from a sibling variant with the selecting input changed, and say
  that's what you did. If that isn't possible, report the file as **not covered
  live**. Don't let a passing suite imply coverage it didn't have.
- **Input kinds:** when the contract accepts alternative inputs, such as a PDF
  or page images under a root `oneOf`, each kind is a separate path through
  both SDKs (different checks, different provider message parts). Require at
  least one live case per kind in each SDK, and report results per kind as you
  do per file. If the fixtures only use one kind, run one case of the other
  (e.g. the same worksheet as page images) and say that's what you did.
- **Optional inputs:** note any that every fixture sets, since the path where
  they're omitted was never run live. These suites run with telemetry off, so
they don't cover delivery to the collector; Step 4.3 does. Read a failure
before acting on it:
`Test timed out in …ms` means the budget was too small for the model (re-run
that case with a longer timeout), not that the evaluator gave the wrong
verdict.

A case that misses all three attempts is not necessarily systematic: attempts in
one run tend to agree with each other. Before calling a miss an SDK difference,
re-run the missed cases in **both** SDKs at the same time, three calls each,
recording every label rather than stopping at the first match:

- **A case that flips between runs, in either SDK,** is borderline. That's model
  variability, not a defect.
- **A case that misses consistently in both SDKs** traces to the contract (prompt,
  fixture or setup), not to an SDK. Trace it as below.
- **A case that misses consistently in one SDK only** is an SDK finding.

**Comment an example output on each SDK's PR.** Reviewers should see what a
caller actually gets back, not just a pass count. Once the live tests pass, run
one fixture per evaluator through each SDK's **public API**, not through the test harness or
the raw prompt. Import the evaluator from the package root, construct it, and
call `evaluate`. Use the **same fixture on both sides**, so the two comments
can be compared. Pick one whose expected label isn't the most common one, if
one exists, and that passed in both SDKs' live runs. A case the reruns showed is
borderline makes a misleading example.

Before posting outputs, check that the fixture data may be published. The outputs
quote the input, so linking `fixtures.json` instead of pasting it doesn't keep the
content private. If the dataset is approved for internal use only, ask the user
before posting outputs that quote it.

Fixture paths for attached inputs (`image_paths`, `resource_pdf_paths`, and the
like) are relative to the contract directory, but the public API resolves them from
the working directory. So resolve each attached input's paths against the contract
directory first, as the integration tests do. The same applies to the live
telemetry scripts in Step 4.3.

```python
# Python (from sdks/python/, with evals/.env exported)
import json, os
from pathlib import Path
from learning_commons_evaluators import <Name>Evaluator

CONTRACT = Path("<repo>/evals/<family>/<subject>/<evaluator>")
fixtures = json.load(open(CONTRACT / "fixtures.json"))
fixture = next(f for f in fixtures if f["id"] == "<fixture id>")
config = json.load(open(CONTRACT / "config.json"))
attached = {a["input"] for step in config["steps"] for a in step.get("attachments", [])}
inputs = {
    name: [str(CONTRACT / path) for path in value] if name in attached else value
    for name, value in fixture["input"].items()
}
# Credentials are never read from the environment implicitly: pass each key the
# contract's provider needs. Telemetry off: Step 4.3 already sent the live event.
evaluator = <Name>Evaluator(google_api_key=os.environ["GOOGLE_API_KEY"], telemetry=False)
result = evaluator.evaluate_sync(**inputs)
print(result.model_dump_json(indent=2))
```

```ts
// TypeScript (from sdks/typescript/, after `npm run build`, with evals/.env
// exported; run with npx tsx). Import from dist/: src/ loads prompt .txt files
// through the bundler, so plain tsx can't run it.
import { join } from 'node:path';
import { <Name>Evaluator } from './dist/index.js';

import fixtures from '<contract dir>/fixtures.json' with { type: 'json' };
import config from '<contract dir>/config.json' with { type: 'json' };

const CONTRACT = '<repo>/evals/<family>/<subject>/<evaluator>';
const fixture = fixtures.find((f) => f.id === '<fixture id>')!; // the same case
const attached = new Set(config.steps.flatMap((s) => (s.attachments ?? []).map((a) => a.input)));
const input = Object.fromEntries(
  Object.entries(fixture.input).map(([name, value]) =>
    attached.has(name) ? [name, (value as string[]).map((p) => join(CONTRACT, p))] : [name, value],
  ),
);
const evaluator = new <Name>Evaluator({ googleApiKey: process.env.GOOGLE_API_KEY!, telemetry: false });
const result = await evaluator.evaluate(input);
console.log(JSON.stringify(result, null, 2));
```

Match the evaluator's real constructor options, since the sketches above are
only an outline. Save both outputs to files: the QA below works from them.

**QA the output before posting it.** A label that matches doesn't prove the
output is right. Check each output, and compare the two, with a script rather
than by eye where you can:

1. **Schema.** Validate `result` against the public version of the contract's
   `output_schema.json`, with a JSON Schema validator. Zero errors is the only pass.
   - **The public version:** the SDKs strip properties marked `x-model-only` from
     what callers receive, so remove those properties, and their entries in
     `required`, before validating. Graphics Complexity's `graphics`,
     `joint_reading` and `aggregation_rule` are examples.
   - **`evaluator`:** confirm it's the canonical id.
   - **`metadata.model`:** confirm it's the label of the models that actually ran.
     Work it out from the contract: take the models of the steps this fixture's
     inputs run (skip steps whose `condition` doesn't hold), as `provider:model`
     each, deduplicated, in run order, joined with `+`. For a single-step
     evaluator that's just the contract's `provider:model`. Vocabulary Complexity
     at grades 3–4 runs two models. Python's integration helper `_expected_model`
     in `tests/integration/test_pilot_evaluators.py` is a reference.
2. **Label.** Compare it with the fixture's expected label and apply the
   contract's tolerance (`fixtures.tolerance` in `config.json`, including any
   labels it excludes from adjacency).
3. **Prompt rules.** Re-read the prompt for rules that tie output fields to the
   label, such as "`adjustment_and_scaffolding` is `[]` at
   `slightly_complex`", or a required number of items. Check the output follows
   each one.
4. **Grounding.** Pull every quoted phrase out of the string values (walk the
   parsed JSON, don't regex the serialized text) and check each one appears
   verbatim in the input. Normalize curly quotes and whitespace first. A quote
   that isn't in the input is a hallucination and a finding. Spot-check that
   the facts the output names are in the input too.
   - **File inputs:** compare against text extracted from the file, e.g.
     `pypdf`'s `extract_text()` for a PDF.
   - **Quote styles:** match both double- and single-quoted phrases, since models
     often quote with single quotes.
   - **Zero quotes found:** if extraction finds none, look at the explanations
     before reporting "0/0". A parser that misses a quote style is the likelier
     explanation.
5. **Reasoning against the rubric.** Read the reasoning against the prompt's
   decision rules for the chosen level and the neighbouring ones. Flag it if
   the output's own descriptions match a profile the rubric assigns to a
   different level, even when the label is right. That points to an ambiguous
   rubric, and it goes to the prompt owners, not into an SDK fix.
6. **Contract coverage.** Check every enum value in `output_schema.json` is
   explained in the prompt, and every preprocessing value bound into the prompt
   (such as `{fk_score}`) comes with an instruction for how to use it. A label
   that appears only in the schema, or a feature with no instruction, is a
   contract question to raise, not something to fix here.
7. **Cross-SDK comparison.** The result's shape must match. The labels need not:
   two independent live calls can return different labels that both fall inside
   the fixture's tolerance (e.g. adjacent levels), even from identical requests.
   Check each SDK's label against the fixture's tolerance, and report a
   difference between them without treating it as a parity failure. The parity
   evidence is Step 3's identical requests; a case that misses consistently in
   one SDK only is handled by the re-run procedure above. The reasoning text can
   differ too, because the model isn't deterministic. For any
   metadata gap, find the cause in the code before naming one. A difference
   from an input feature (recompute it in both SDKs' libraries) or from token
   accounting (which provider fields each SDK sums, such as whether thinking
   tokens count as output) is an existing parity issue to call out as in
   Step 3. Don't guess: if you can't pin the cause, say it's unexplained.

Report the QA results to the user. A schema failure, a hallucinated quote, or
a broken prompt rule is a defect: fix it if this change caused it, and otherwise
report it, before posting.

**Trace each finding to the PR that introduced it.** For any finding this
change didn't cause, find where it came from before calling it "existing":

1. **Pin the line.** Name the file and line responsible: a prompt rule in
   `system.txt`, an enum in `output_schema.json`, a provider adapter, a
   preprocessing library call.
2. **Walk the stack first.** If this work is stacked, check each PR below it,
   nearest first: `gh pr view <n> --json baseRefName,headRefName` gives the
   chain, and `gh pr diff <n>` shows whether a PR added or changed that line.
   The contract PR is the usual source of prompt and schema findings.
3. **Then look at history.** If no open PR in the stack touched it, run
   `git log -L <start>,<end>:<file>` or `git blame` on the base branch to
   find the commit, then `gh pr list --search <sha> --state merged` for the
   merged PR.

Record the finding against that PR, with the line and a link, and keep it local:
don't comment on the PR that introduced it. Step 8 offers those comments to the
user. Re-running the evaluator to confirm a finding is fine. Don't change another
PR's code to fix it.

Then post the example-output comment on each of **the two SDK PRs** (the Python
run on the Python PR, the TS run on the TS PR). Each comment includes:

- the fixture's id and its expected label, linking `fixtures.json` instead of
  pasting the input text (passages can be long or licensed);
- the commit SHA the run used, and when it ran;
- the full returned envelope, verbatim, as a `json` code block: `evaluator`,
  `result` (the model's output exactly as `output_schema.json` declares it), and
  `metadata` (model, latency, token usage). Don't trim fields: the point is to
  show the real shape;
- a short QA summary: schema result, quotes verified (for example "11/11
  verbatim"), prompt rules checked, and any cross-SDK differences with their
  causes.

Say whether the label matched the fixture's expected label. A miss inside the
contract's tolerance is fine, but say so. Never include API keys or request
headers. Follow any comment-attribution rules the user or repo has. The model
isn't deterministic, so a different label on a re-run isn't a regression. If a
later commit changes the output shape, post a new comment rather than editing
the old one. After posting, read the comment back and check it says what you
meant to post. A failed edit to the body file can silently drop content.

## Step 6 — Repo harness and PRs

- Run `python3 scripts/check.py --fix` from the repo root before committing
  (use the interpreter `scripts/setup.sh` provisioned if bare `python3` lacks
  the harness deps).
- **READMEs:** don't update the SDK READMEs by default: the family-table entries,
  typical-input rows, provider rows, notes on new input kinds and Docs links. They
  land in a follow-up docs PR, which the user may handle separately. The only
  exception is what a test enforces: today that's TS `docs.test.ts`, which needs a
  row in the evaluator/functional-API table for every exported evaluator. Add just
  that. Say in the PR description that README updates are left for the follow-up.
  Update a README in this change only when the user asks.
- Ship as **two draft PRs** matching repo history: `feat(ts-sdk): add the <Name>
  evaluator` and `feat(python-sdk): add the <Name> evaluator`. Conventional
  commits are CI-enforced; releases are release-please — never touch versions
  or CHANGELOGs.
  - **Base:** when the contract is still in an open PR, make both SDK PRs siblings
    on that PR's branch, not stacked on each other. Neither SDK depends on the
    other.
  - **Contents:** split the commits so each branch carries only its own SDK. TS
    also carries its `.gitattributes` lines.
  - **Checks:** run each SDK's suite on its own branch, without the other SDK's
    changes, before pushing.
- **After any rebase, regenerate.** Rebasing doesn't rerun the generators, and
  that includes a rebase done in the GitHub UI. If the new base changed the
  contract, the bundled contract and generated schemas still describe the old
  one, and every check that compares them is out of date. After a rebase:
  - pull the rebased branch, run `make generate-contracts` (Python) and
    `npm run generate:schemas` (TS), and commit any changes;
  - search both SDKs' tests for values copied from the contract, such as enum
    values, grade lists, dimension ids and error messages naming them, and
    update them (e.g. when the contract narrowed grades from 6–12 to 6–8, tests
    still accepted grade 9);
  - rerun both suites, and the live tests if prompts or schemas changed.
- Do not update the demos as part of this skill; offer it as a follow-up. Two
  things that follow-up will hit:
  - The TS demo only depends on `@ai-sdk/anthropic`, so a Google- or
    OpenAI-backed evaluator fails at runtime with "install its adapter" until
    that adapter is added to `demos/typescript/package.json`.
  - The Python demo runs every text-complexity evaluator at grades 3–12, so an
    evaluator with narrower `supported_grades` must be skipped outside them, or
    it raises `InputValidationError`.
  - Both demos install the published SDKs. Until a release includes the new
    evaluator, test against the local SDKs without recording it:
    `pip install -e "../../sdks/python[all]"` into the demo's venv, and
    `npm pack` in `sdks/typescript` then `npm install --no-save <tgz>`.
  - **Both demos are spec-driven.** Add `specs/<nnn>-<slug>/` (spec, plan and
    tasks, as the existing specs do) before the code.
  - **The Python demo is one text-complexity page.** An evaluator with a different
    shape needs its own route and template, plus a link from the existing page.
  - **File inputs in the TS demo:** the server applies `express.json()` with the
    default 100 KB limit to every route. A route that takes a file in its body must
    be registered before that parser, with its own limit, or the upload is rejected
    with 413 first.

## Step 7 — Copilot code review (Balanced effort), then iterate

Once each draft PR is open and its CI is green, request a Copilot code review at
**Balanced** effort on **each** SDK PR, then work through what it returns. Don't
rely on the "Automatic Copilot code review" ruleset. It only covers PRs into the
default branch, so stacked PRs get no review, and it runs at the default effort
rather than Balanced. `gh pr edit --add-reviewer @copilot` can't set an effort
level either, so use the GraphQL mutation:

```shell
PR_ID=$(gh pr view <number> --json id --jq .id)
gh api graphql -F id="$PR_ID" -f query='
  mutation($id: ID!) {
    requestCopilotCodeReview(input: {pullRequestId: $id, reviewEffort: BALANCED}) {
      success
      failureReason
    }
  }'
```

If `success` is false, report `failureReason` to the user rather than skipping
the review. Then, for each PR (the two can run in parallel):

1. **Wait for the review.** It arrives asynchronously, usually within minutes, as
   a review by `copilot-pull-request-reviewer[bot]` whose body ends with
   `Review effort: Balanced`. Poll
   `gh api repos/{owner}/{repo}/pulls/<number>/reviews` every couple of minutes
   for a review submitted after your request. Give up after 20 minutes and say so.
2. **Read the unresolved threads** Copilot opened:

   ```shell
   gh api graphql -F owner=<owner> -F repo=<repo> -F n=<number> -f query='
     query($owner: String!, $repo: String!, $n: Int!) {
       repository(owner: $owner, name: $repo) {
         pullRequest(number: $n) {
           reviewThreads(first: 100) {
             nodes { id isResolved path line
               comments(first: 10) { nodes { author { login } body } } }
           }
         }
       }
     }'
   ```

3. **Triage each comment against the code**, rather than applying it on trust.
   Copilot is often right about real bugs and often wrong about repo conventions.
   - *Valid:* fix it, with a test where there's behaviour to pin. Fix the
     source, never a generated file, a version, or a CHANGELOG: edit `evals/` or
     the generator and regenerate. If the same problem exists in the other SDK,
     fix both, so the review doesn't open a parity gap. If the fix touches a
     spec-bound surface, re-run the Step 3 parity review.
   - *Not valid* (contradicts the contract, the spec, a repo convention, or the
     sibling evaluator the change follows): don't change the code.
   - *Valid but out of scope* (pre-existing, or beyond the new evaluator):
     don't fix it; call it out in the PR description, as in Step 3.
4. **Re-verify, then push**: run that SDK's suite from Step 1.7 / Step 2.6, plus
   the affected live test if the fix can change a verdict, and
   `scripts/check.py --fix`. Commit with a conventional message and push.
5. **Reply on every thread.** Say what changed, with the commit, or why you
   declined. Resolve the threads you fixed
   (`resolveReviewThread(input: {threadId: ...})`). Leave declined and
   out-of-scope ones unresolved, so a human makes the final call. Follow any
   comment-attribution rules the user or repo has.
6. **Re-request and repeat.** The ruleset doesn't review on push, so request a
   new Balanced review after each round of fixes. Stop when a round returns no
   new valid comments, or after three rounds, and report what's left.

Summarise each PR's review rounds for the user: comments fixed, declined (and
why), and out of scope.

## Step 8 — Offer review comments on the PRs that caused QA findings

When everything else is done, list the QA findings from Step 5 that trace to
another PR, grouped by PR. For each one, give the file and line, what's wrong,
and the evidence, such as the output excerpt or the code. Then **offer** to
leave review comments. Don't post them unasked: they land on someone else's PR.

If the user agrees:

- **Open PR in the stack:** post an inline review comment on the responsible
  line, with `gh api repos/{owner}/{repo}/pulls/<n>/reviews`, `event:
  "COMMENT"`, and a `comments[]` entry with `path`, `line` and `side: "RIGHT"`.
  The line must be in that PR's diff; if it isn't, put the comment in the
  review body instead and name the file and line. Use `COMMENT`, never
  `REQUEST_CHANGES`.
- **Merged PR:** don't comment on it. Offer a ticket or issue instead, linking
  the PR and the line.

Keep each comment to what's wrong, the evidence, and a suggested fix if there
is one. Link the example output comment where it helps. Say whether the
finding blocks this evaluator (for example, a schema it fails) or is only worth
a look (for example, an ambiguous rubric rule). Follow any comment-attribution
rules the user or repo has, then read the posted review back to check it
landed on the right lines.

## Troubleshooting

- **Git worktrees and the Python venv.** A shared `sdks/python/.venv` whose
  editable install points at another checkout imports *that* checkout's `src`,
  so the new evaluator is missing or old code gets tested. Run tests with
  `PYTHONPATH=src`, or give the worktree its own venv.
- **`pip check` fails in `make verify`** with a version outside a pin (e.g.
  `google-genai` 3.x against `<3`): the local venv has drifted. That isn't caused
  by the change, but say so rather than reporting `make verify` as green; the
  other targets can be run individually.
- **`make verify` stops at `pip check` with "No module named pip"**: the venv was
  made with `uv`, which doesn't install pip. Run `uv pip check --python .venv/bin/python`
  for that step, then `make test` for the rest.
- **`scripts/check.py` can't import `jsonschema` or find `nbstripout`**: run it
  with the repo-root `.venv/bin` first on `PATH`, not just that interpreter, so
  the CLI tools it shells out to resolve too.
