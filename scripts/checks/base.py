"""Shared contract for repo checks.

Every check is a `Check` subclass that implements `run(fix)` and returns a
`Result`. A check must, in one pass:
  - report *every* violation it finds (no stop-at-first), and
  - in fix mode, repair what it safely can and report what's left.
"""

from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass, field

# Shared, version-pinned schemas live here (not duplicated per evaluator).
SCHEMA_ROOT = "evals/_schemas"

# Each attachment `kind` and the extension keyword bounding each of its files; every block
# is validated against `_schemas/<keyword>.schema.json`.
FILE_BOUNDS = {"image": "x-image", "pdf": "x-pdf"}


def one_of_alternatives(input_schema: dict) -> list[str] | None:
    """The property names of a root `oneOf` of single-property `required` alternatives.

    That one shape is how an input schema says "exactly one of these inputs"; it returns
    None for any other root `oneOf`, and an empty list when there is none.
    """
    alternatives = input_schema.get("oneOf")
    if alternatives is None:
        return []
    if not isinstance(alternatives, list) or len(alternatives) < 2:
        return None
    names: list[str] = []
    for alt in alternatives:
        if not isinstance(alt, dict) or set(alt) != {"required"}:
            return None
        required = alt["required"]
        if not isinstance(required, list) or len(required) != 1 or not isinstance(required[0], str):
            return None
        names.append(required[0])
    return names if len(set(names)) == len(names) else None


@dataclass
class Violation:
    path: str
    message: str
    line: int | None = None

    def render(self) -> str:
        loc = self.path if self.line is None else f"{self.path}:{self.line}"
        return f"{loc} — {self.message}"


@dataclass
class Result:
    check: str
    violations: list[Violation] = field(default_factory=list)
    fixed: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.violations


class Check:
    """Base class. `name` is the CLI selector; `description` shows in --list."""

    name: str = ""
    description: str = ""

    def run(self, fix: bool) -> Result:  # pragma: no cover - interface
        raise NotImplementedError


def tracked_files(pattern: str) -> list[str]:
    """Git-tracked paths matching `pattern`, excluding checkpoint dirs."""
    out = subprocess.check_output(["git", "ls-files", pattern], text=True)
    return [p for p in out.splitlines() if ".ipynb_checkpoints" not in p]


def evaluator_configs() -> list[str]:
    """Every evaluator's config.json (an evaluator = a dir under evals/ with one)."""
    return tracked_files("evals/**/config.json")


def shared_schema_path(name: str) -> str:
    """Path to a shared schema, e.g. evals/_schemas/fixtures.schema.json."""
    return os.path.join(SCHEMA_ROOT, name)


def load_json(path: str):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def message_files(prompt: dict) -> list[tuple[dict, dict]]:
    """Each (message, file entry) pair: a message names one file, or one per variant."""
    pairs: list[tuple[dict, dict]] = []
    for msg in prompt.get("messages", []):
        if not isinstance(msg, dict):
            continue
        variants = msg.get("variants")
        files = variants.get("files") if isinstance(variants, dict) else None
        if isinstance(files, dict):
            pairs.extend((msg, entry) for entry in files.values() if isinstance(entry, dict))
        else:
            pairs.append((msg, msg))
    return pairs
