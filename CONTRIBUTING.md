# Contributing

## One-time setup (per clone)

Enable the local check hooks (installs `pre-commit` + the harness deps and
wires up the git hook):

```shell
scripts/setup.sh
```

## Before committing

The pre-commit hook runs `python3 scripts/check.py --fix` automatically — it
strips notebook outputs and validates evaluator `config.json` / schemas /
fixtures against the shared contract. You can also run it by hand at any time:

```shell
python3 scripts/check.py --fix
```

If the hook ever gets in your way, `git commit --no-verify` bypasses it for one
commit — CI runs the same checks on every PR, so nothing unsafe can slip
through. See [`scripts/README.md`](./scripts/README.md) for the full check list
and how to add one.

## Changing an SDK

The TypeScript and Python SDKs ship the same evaluators and should stay in parity
(see [`sdks/SPEC.md`](./sdks/SPEC.md)). If you use Claude Code, consider asking
the `cross-sdk-parity-reviewer` agent to review any SDK feature or bug fix
before you open the PR. It reads both SDKs and reports where they drift. It's
still being tuned and can report false positives, so treat its findings as
leads to check, not a gate.
