# sdks/python

`learning-commons-evaluators` on PyPI. Python `>=3.11`; CI tests on 3.11 through 3.14. Contributor guide: [`docs/local-development.md`](docs/local-development.md).

## Verify

```shell
pip install -e ".[all]" --group dev   # once; pip 25.1 or later
make verify                           # the same gate CI runs
```

Integration tests need real API keys and are opt-in: `make integration-test`.

## Contracts come from `evals/` at build time

`evals/` is the only copy of every prompt, config, schema and rubric file, as it is for the TypeScript SDK. Never copy them into this package or commit `src/learning_commons_evaluators/contracts/_generated/`: it is gitignored, and `setup.py` writes it from `evals/` at the start of every build and install.

- A contract ships exactly when its generated schema module `src/learning_commons_evaluators/schemas/<family>/<subject>/<evaluator>.py` exists. To add one: `make generate-contracts CONTRACT=../../evals/<family>/<subject>/<evaluator>/config.json`, then commit the schema module.
- After editing anything under `evals/`: `make generate-contracts`, then commit any schema module it changed.
- `make check-package` (part of `make verify`) builds the sdist and wheel the way the publish workflow does and fails unless both carry every bundled contract. Run it after touching `setup.py`, `pyproject.toml` packaging, or the generator.

## Generated code

- `schemas/<family>/<subject>/**` — from `evals/`; `make generate-contracts`. CI runs `make check-generated` and fails on drift.
- `contracts/_generated/**` — from `evals/`; not committed (above).
- `dependencies/_generated/knowledge_graph/**` — from `openapi/knowledge-graph.yaml`; `make generate-kg-client`.

`CHANGELOG.md` and the `pyproject.toml` version are release-please managed.
