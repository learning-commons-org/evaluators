# Local development

## Package layout

- **`contracts/`** — The `evals/` registry as the package ships it. `contracts/_generated/<family>/<subject>/<evaluator>/` holds each contract's `config.json`, input and output schemas, and prompt files, copied verbatim from `evals/` at build time and never committed (see [Contracts are bundled at build time](#contracts-are-bundled-at-build-time)); `contracts/loader.py` reads one back as a typed `Contract`.
- **`schemas/<family>/<subject>/<evaluator>.py`** — Generated from each contract's schemas: pydantic `<Class>Input` and `<Class>Output` models.
- **`providers/`** — The `LLMProvider` protocol and one adapter per native SDK (`openai_sdk.py`, `anthropic_sdk.py`, `google_genai.py`), `create_provider()`, and the resampling half of the retry split (`retry.py`). Every built-in adapter sets `supports_attachments` and places `ImageAttachment`s on the final user turn, before or after its text as each one's `position` says; the protocol's own signature stays text-only, so a caller's provider opts in rather than breaking.
- **`evaluators/`** — `BaseEvaluator` (config checks, provider construction), `SingleStepEvaluator` (the one-model-call flow), `MultiStepEvaluator` (steps in declared order, skipping any whose `condition` the inputs miss; placeholders resolved from inputs, preprocessing, and earlier steps' outputs), `inputs.py` (§4.1 validation), `registry.py` (`get_evaluators`, `get_evaluator` with `id_history`), and the concrete evaluators in nested `<family>/<subject>/` packages mirroring `evals/`. Both bases are declarative: an evaluator names its contract and its generated models, and everything else is read from the contract at class creation.
- **`config.py`** — `EvaluatorConfig`, `ModelOverride`, `TelemetryOptions` (SDK spec §3).
- **`schemas/evaluator.py`, `schemas/outcome.py`, `schemas/metadata.py`** — The result envelope, `read_outcome`, and static `EvaluatorMetadata`.
- **`features/`** — Contract-declared preprocessing bound into prompts: library computations (`textstat` Flesch-Kincaid) in `preprocessing.py`, and the functions a `custom` entry names — `readability.py` (the ground-truth counts block) and `sentence_features.py` (the ratios derived from a step's counts). `image_source.py` reads a step's `attachments`: each path, through one bounded file descriptor, with format and edges taken from the header by Pillow and held to the contract's `x-image` bounds before any model call.
- **`prompts/`** — Placeholder substitution, identical to the TypeScript renderer.
- **`dependencies/`** — Clients for the non-LLM services evaluators call. `knowledge_graph.py` is the hand-written Knowledge Graph client (standards search, standard by CASE UUID, learning components); `_generated/knowledge_graph/` is the OpenAPI-generated transport it wraps, written by `make generate-kg-client` and never edited by hand.
- **`schemas/kg_taxonomy.py`** — `Jurisdiction`, `GradeLevel`, `AcademicSubject`: the wire strings the Knowledge Graph accepts, checked against the vendored spec by `make check-kg-client`.
- **`errors.py`** — The canonical error taxonomy (SDK spec §6) and `wrap_provider_error()`.
- **`logger.py`** — Logging helpers following the stdlib library convention (`NullHandler`, no root configuration)
- **`version.py`** — Package version and description

Batch evaluation (`evaluate_items`) lands in a following PR.

## Development setup

```bash
cd sdks/python

python3 -m venv .venv
source .venv/bin/activate  # macOS/Linux
# .venv\Scripts\activate.bat  # Windows CMD
# .venv\Scripts\Activate.ps1  # Windows PowerShell

python -m pip install --upgrade pip   # --group needs pip 25.1 or later
pip install -e ".[all]" --group dev

make verify   # check-build + lint + format-check + typecheck + pip-check + test + check-package (same gate as CI)
make test     # pytest only (re-bundles contracts from evals/ first)
```

From `sdks/python/`:

- `make lint` — Ruff on `src/` and `tests/`
- `make format` / `make format-check` — Ruff formatter
- `make typecheck` — Mypy
- `make pip-check` — `pip check`
- `make coverage` — tests with coverage report; exits non-zero below `COV_MIN` (95%)
- `make check-package` — builds the sdist and wheel and verifies both carry every bundled contract

## Using the SDK before publishing

```bash
pip install -e "/path/to/evaluators/sdks/python[all]"
```

Editable install: changes to SDK source apply without reinstalling. Name the extras your evaluators need in place of `all`, or none if you inject your own `llm_provider`.

## Regenerating after a change under `evals/`

The registry at `evals/<family>/<subject>/<evaluator>/` is the source of truth for every evaluator's id, prompts, models, preprocessing, and schemas. The package bundles it and generates pydantic models from it, so after editing anything there:

```bash
make generate-contracts  # re-bundle contracts into contracts/_generated/ and regenerate schemas/<family>/<subject>/*.py
make check-generated     # verify the committed schema modules match evals/ (CI runs this; stale or orphaned files fail)
```

The generator (`scripts/generate_contracts.py`) checks each prompt and rubric file against the `sha256` its `config.json` declares and refuses to bundle one that drifted. Commit the registry change together with any regenerated schema modules; `.gitattributes` marks them `linguist-generated=true` so GitHub collapses them in review.

### Contracts are bundled at build time

`evals/` is the only copy of every prompt, config, schema and rubric file. The package needs them as package data, so they are copied into `contracts/_generated/` during the build, the way the TypeScript SDK's bundler inlines them from `evals/`. That directory is gitignored: never commit it, and never copy contract files into the SDK by hand.

- **What ships.** A contract is bundled exactly when its generated schema module `schemas/<family>/<subject>/<evaluator>.py` exists (or one for an id in its `id_history`). Contracts land in `evals/` ahead of the SDK; running `make generate-contracts CONTRACT=…` once writes that module and opts the contract in.
- **Who writes the bundle.** `setup.py` runs `scripts/generate_contracts.py --bundle` at the start of every build, sdist and install from a repo checkout, including `pip install -e`, `pip install .`, `pip install "git+…#subdirectory=sdks/python"`, `python -m build` and `uv build`. `make test`, `make coverage` and `make integration-test` run it too (`make bundle-contracts`), so tests always read the current `evals/`.
- **The sdist carries the bundle.** It does not carry `scripts/` or `evals/`, so a wheel built from it (which is what `python -m build` and the publish workflow do) uses the bundle as it is.
- **CI checks the archives.** `make check-package`, part of `make verify`, builds the sdist and wheel and fails unless each holds every bundled file byte for byte and nothing else.
- **A missing bundle is an error.** `list_contract_ids()` and `load_contract()` raise `FileNotFoundError` rather than reporting no evaluators. In a checkout, run `make bundle-contracts` or reinstall.

## Updating `uv.lock`

`uv.lock` records the resolved dependencies for `pyproject.toml`. After changing a dependency or an extra in `pyproject.toml`, regenerate it and commit both together:

```bash
uv lock           # update uv.lock to match pyproject.toml, keeping existing versions
uv lock --check   # verify it is current (CI runs this)
```

## Regenerating the Knowledge Graph client

`src/learning_commons_evaluators/dependencies/_generated/knowledge_graph/` is generated by
[openapi-python-client](https://github.com/openapi-generators/openapi-python-client) from
`openapi/knowledge-graph.yaml`, a vendored copy of the
[published spec](https://docs.learningcommons.org/api-reference/knowledge-graph-api/openapi.yaml).
Both the spec and the client are committed, and `make check-kg-client` (part of `make verify`)
fails when they disagree.

```bash
make fetch-kg-openapi     # network: refresh openapi/knowledge-graph.yaml from the published spec
make generate-kg-client   # offline: regenerate the client from the vendored spec
make check-kg-client      # verify the committed client matches (CI runs this)
```

The client covers the operations the SDK calls, not all 31 the service publishes. The generator
has no include/exclude option, so the subset comes from filtering its *input*: `_OPERATIONS` in
`scripts/generate_kg_client.py` names the operations by `operationId`, and generation reduces the
vendored spec to those plus the components they reference before running. The output is still
entirely generator-produced, so `check-kg-client` compares byte for byte as it would otherwise,
and the vendored spec itself stays whole — `fetch-kg-openapi` remains a plain download. Calling a
new endpoint means adding its `operationId` to that set; an id the spec no longer declares fails
generation rather than quietly producing a client without it.

Fetching is a separate, deliberately manual step, so a change to the live API lands as a reviewed
commit rather than as a CI-time surprise. Generation is offline from the vendored file, so CI and
a laptop produce the same tree, and it publishes by renaming a staged tree into place, so a run
that fails or is interrupted leaves the previous client where it was. `make build` does not
regenerate — the committed tree is the artifact, and `make check-kg-client` is what holds it to
the spec.

Both `generate` and `check` also compare `schemas/kg_taxonomy.py` against the spec's enum lists:

- a value the SDK has and the spec does not **fails** — it is a token we would send and the
  service would reject;
- a value the spec has and the SDK does not **warns** — the service gained a jurisdiction or
  subject and we have not caught up. Callers cannot ask for it yet, and a standard that carries
  it comes back with that field unset rather than failing.

The TypeScript SDK generates its own types (`npm run generate:kg-types`) from the same URL, so
refresh both together when the API changes.

Generated schema modules start with `# GENERATED — do not edit directly.` and are excluded from Ruff; edit the `output_schema.json` or `input_schema.json` they come from instead. Bundled files are byte-for-byte copies of `evals/` and are not committed.

## Tests

- `tests/unit/errors/` — the taxonomy's rules and the error mapping check: every signal row of SDK spec §6.5 maps to the expected class, using the native SDKs' real exception types.
- `tests/unit/providers/` — each adapter against a fake client, the factory, and the resampling loop.
- `tests/unit/contracts/` — every bundled contract read back and cross-checked against `evals/` (sha256, placeholder sources, outcome fields), the bundling rules (schema module as opt-in, `--bundle`, `--check` ignoring the bundle), plus the generator's emitter on synthetic schemas.
- `tests/unit/schemas/` — parser tests: hand-written payloads per `output_schema.json` against the generated `<Class>Output` models.
- `tests/unit/evaluators/` — the single-step and multi-step flows on synthetic contracts, config and `model_override` checks, input validation, the registry, and `test_registry_conformance.py`: every registered evaluator matches its contract in `evals/`. A contract with no Python evaluator yet is not reported.
- `tests/unit/test_cross_sdk_prompts.py` — for every fixture, and every step the inputs run, Python renders the prompt the TypeScript renderer would. Placeholders each SDK computes with its own language's library are masked, and so are step outputs, which would mean calling a model; the masked numbers' rounding is checked separately in the same file.
- `tests/integration/` — live provider calls driven by `evals/**/fixtures.json`, skipped unless `RUN_INTEGRATION_TESTS=1` and the provider keys are set (`make integration-test`). That target runs them in parallel across `INTEGRATION_WORKERS` processes (default 6) with pytest-xdist; lower it if a provider rate-limits you, or set it to `0` to run serially, in-process.

## Adding an evaluator

1. The contract exists under `evals/<family>/<subject>/<evaluator>/` (that is the registry's job). Run `make generate-contracts CONTRACT=../../evals/<family>/<subject>/<evaluator>/config.json` so its bundle and `<Class>Input` / `<Class>Output` models exist; the schema module is what opts the contract into every later build, and a plain `make generate-contracts` keeps it in sync. Commit the schema module only; the bundle is gitignored.
2. Add `evaluators/<family>/<subject>/<evaluator>.py` declaring the class. For a contract with one step:

   ```python
   class PurposeClarityEvaluator(SingleStepEvaluator[PurposeClarityInput, PurposeClarityOutput]):
       contract = load_contract(EVALUATOR_ID)
       input_model = PurposeClarityInput
       output_model = PurposeClarityOutput
   ```

   For a contract with several, add `step_models` naming every declared step — `None` for one
   that answers in prose — and `computations` for any function a `custom` preprocessing entry
   names, keyed by the name it declares:

   ```python
   class SentenceStructureEvaluator(
       MultiStepEvaluator[SentenceStructureInput, SentenceStructureOutput]
   ):
       contract = load_contract(EVALUATOR_ID)
       input_model = SentenceStructureInput
       output_model = SentenceStructureOutput
       step_models = {
           "sentence_analysis_grades_3_4": SentenceAnalysis,
           "sentence_analysis_grades_5_12": SentenceAnalysis,
           "classify_complexity_grades_3_4": SentenceStructureOutput,
           "classify_complexity_grades_5_12": SentenceStructureOutput,
       }
       computations = {"compute_ground_truth_counts": compute_ground_truth_counts, ...}
   ```

   A step's own output model has no schema in the registry, so it is written by hand beside
   the evaluator; the contract's `output_schema.json` describes the evaluator's result only.

3. Register it in `evaluators/registry.py` and export it (class, input, output) from `evaluators/__init__.py` and the package barrel, and bump the evaluator counts in `test_discovery_finds_every_registered_evaluator`. The conformance, cross-SDK prompt, and integration suites then pick it up.
