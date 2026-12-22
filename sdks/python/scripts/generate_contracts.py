#!/usr/bin/env python3
"""Bundle the ``evals/`` registry into the package and generate its schema modules (D1).

Each ``evals/<family>/<subject>/<evaluator>/config.json`` is one evaluator contract. For
every contract the package bundles this script:

1. Copies the contract into ``src/learning_commons_evaluators/contracts/_generated/`` —
   ``config.json``, the input and output schemas it references, and every prompt or rubric
   file it names — byte for byte, after checking each file against the sha256 the config
   declares for it. A mismatch fails the build: text reaching the model must not drift
   unnoticed.
2. Writes ``src/learning_commons_evaluators/schemas/<family>/<subject>/<evaluator>.py`` with
   a pydantic ``<Class>Input`` model built from ``input_schema.json`` and a ``<Class>Output``
   model built from ``output_schema.json``. When the output schema marks properties
   ``x-model-only``, ``<Class>Response`` is what the model is asked for and ``<Class>Output``
   is it without the marked properties, which is what the caller receives.

The schema modules are regular source that the evaluators import, and are committed: a
stale one fails ``--check`` in CI rather than at a user's import. A contract is bundled
exactly when its schema module exists, so that module is what opts a contract in.

The bundled directory is package data read by ``contracts.loader``, and is not committed:
``evals/`` is its only source. ``setup.py`` runs ``--bundle`` before every build and
sdist, so the sdist carries the bundle and a wheel built from it needs no ``evals/``.

Usage (from ``sdks/python/``)::

    python scripts/generate_contracts.py            # regenerate the bundle and schema modules
    python scripts/generate_contracts.py --bundle   # regenerate the bundle only
    python scripts/generate_contracts.py --check    # exit 1 if a schema module is stale or orphaned
    python scripts/generate_contracts.py ../../evals/<family>/<subject>/<evaluator>/config.json
                                                    # bundle a contract for the first time

The Makefile wraps these as ``make generate-contracts``, ``make bundle-contracts`` and
``make check-generated``.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import keyword
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

_SCRIPT_DIR = Path(__file__).resolve().parent
_SDK_ROOT = _SCRIPT_DIR.parent
_REPO_ROOT = _SDK_ROOT.parent.parent
_EVALS_ROOT = _REPO_ROOT / "evals"
_PACKAGE_ROOT = _SDK_ROOT / "src" / "learning_commons_evaluators"
_BUNDLE_ROOT = _PACKAGE_ROOT / "contracts" / "_generated"
_SCHEMAS_ROOT = _PACKAGE_ROOT / "schemas"

#: First line of every generated Python module, and the only record of which are generated.
GENERATED_MARKER = "# GENERATED — do not edit directly."

_INDENT = "    "


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------


def discover_contracts(evals_root: Path = _EVALS_ROOT) -> list[Path]:
    """Every ``config.json`` under ``evals/`` already bundled, sorted so output order is stable.

    Contracts land in ``evals/`` ahead of the SDK, so one is bundled only once it is named on
    the command line; from then on it is regenerated and checked with the rest.
    """
    return sorted(
        path
        for path in evals_root.glob("*/*/*/config.json")
        if not path.parent.name.startswith("_")
        and ".ipynb_checkpoints" not in path.parts
        and _is_bundled(path)
    )


def schema_module_path(evaluator_id: str) -> Path:
    """Where the generated schema module for an evaluator id lives."""
    *packages, name = evaluator_id.split(".")
    return _SCHEMAS_ROOT.joinpath(*packages, f"{name}.py")


def _is_generated(path: Path) -> bool:
    if not path.is_file():
        return False
    with path.open(encoding="utf-8") as handle:
        return handle.readline().rstrip("\n") == GENERATED_MARKER


def _is_bundled(config_path: Path) -> bool:
    """Has a schema module under its id or, after a rename, under any id in ``id_history``."""
    evaluator = json.loads(config_path.read_text(encoding="utf-8"))["evaluator"]
    ids = [evaluator["id"], *evaluator.get("id_history", [])]
    return any(_is_generated(schema_module_path(i)) for i in ids)


# ---------------------------------------------------------------------------
# Naming
# ---------------------------------------------------------------------------


def to_pascal_case(name: str) -> str:
    """``grade_level_appropriateness`` and ``grade-level`` both become PascalCase."""
    return "".join(part[:1].upper() + part[1:] for part in re.split(r"[-_\s]+", name) if part)


def to_upper_snake(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_").upper()


def _identifier(name: str) -> tuple[str, str | None]:
    """A usable attribute name for a JSON property, plus the alias pydantic needs if it changed."""
    candidate = re.sub(r"\W", "_", name)
    if not candidate or candidate[0].isdigit():
        candidate = f"field_{candidate}"
    if keyword.iskeyword(candidate):
        candidate = f"{candidate}_"
    return candidate, (name if candidate != name else None)


def _quote(value: Any) -> str:
    """A Python literal for a JSON scalar, double-quoted like the formatter would write it.

    JSON string escapes are a subset of Python's, so ``json.dumps`` yields a valid Python
    string literal; ``ensure_ascii=False`` keeps the registry's typography readable.
    """
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    return repr(value)


def _literal(values: list[Any]) -> str:
    return "Literal[" + ", ".join(_quote(v) for v in values) + "]"


# ---------------------------------------------------------------------------
# JSON Schema -> pydantic source
# ---------------------------------------------------------------------------

# JSON Schema keyword -> pydantic ``Field`` keyword, for the constraints the registry uses.
_CONSTRAINTS = {
    "minimum": "ge",
    "maximum": "le",
    "exclusiveMinimum": "gt",
    "exclusiveMaximum": "lt",
    "minLength": "min_length",
    "maxLength": "max_length",
    "minItems": "min_length",
    "maxItems": "max_length",
    "pattern": "pattern",
}


@dataclass
class _Emitter:
    """Turns one JSON Schema document into pydantic classes, dependencies first.

    Classes are appended to ``blocks`` in an order where every referenced class is defined
    before the class that uses it, so the module needs no forward references.
    """

    defs: dict[str, dict[str, Any]]
    blocks: list[str] = field(default_factory=list)
    names: set[str] = field(default_factory=set)
    #: ``$defs`` key -> emitted type expression, filled as each is first referenced.
    def_types: dict[str, str] = field(default_factory=dict)
    #: ``id()`` of an inline object node -> its class, so a property shared by two emitted
    #: classes (a response and its output) yields one nested class, not two.
    inline_types: dict[int, str] = field(default_factory=dict)
    uses_literal: bool = False
    uses_field: bool = False
    uses_config: bool = False
    uses_any: bool = False
    uses_serializer: bool = False

    def unique(self, name: str) -> str:
        candidate, n = name, 2
        while candidate in self.names:
            candidate = f"{name}{n}"
            n += 1
        self.names.add(candidate)
        return candidate

    def def_type(self, key: str, *, constraints: bool) -> str:
        """The type expression for ``#/$defs/<key>``, emitting it on first use."""
        if key not in self.def_types:
            node = self.defs.get(key)
            if node is None:
                raise ValueError(f'Cannot resolve $ref "#/$defs/{key}": not found in $defs')
            if node.get("type") == "object" and "properties" in node:
                self.def_types[key] = self.emit_class(
                    self.unique(key), node, constraints=constraints
                )
            else:
                alias = self.unique(key)
                expr = self.type_expr(node, alias, constraints=constraints)
                doc = node.get("description")
                lines = [f"# {doc}"] if isinstance(doc, str) else []
                lines.append(f"{alias} = {expr}")
                self.blocks.append("\n".join(lines))
                self.def_types[key] = alias
        return self.def_types[key]

    def type_expr(self, node: dict[str, Any], name_hint: str, *, constraints: bool = True) -> str:
        """A Python type for one schema node, emitting any class it needs."""
        ref = node.get("$ref")
        if isinstance(ref, str):
            if not ref.startswith("#/$defs/"):
                raise ValueError(f"Unsupported $ref {ref!r}: only #/$defs/<key> is supported")
            return self.def_type(ref[len("#/$defs/") :], constraints=constraints)

        declared = node.get("type")
        nullable = False
        if isinstance(declared, list):
            kinds = [t for t in declared if t != "null"]
            nullable = len(kinds) != len(declared)
            if len(kinds) != 1:
                raise ValueError(f"Unsupported type union {declared!r} at {name_hint}")
            declared = kinds[0]

        if "enum" in node:
            self.uses_literal = True
            # A nullable enum lists ``null`` among its values; the ``| None`` below says it.
            expr = _literal([v for v in node["enum"] if not (nullable and v is None)])
        elif declared == "string":
            expr = "str"
        elif declared == "integer":
            expr = "int"
        elif declared == "number":
            expr = "float"
        elif declared == "boolean":
            expr = "bool"
        elif declared == "array":
            items = node.get("items")
            if not isinstance(items, dict):
                raise ValueError(f"Array at {name_hint} declares no items schema")
            expr = f"list[{self.type_expr(items, name_hint + 'Item', constraints=constraints)}]"
        elif declared == "object":
            if "properties" in node:
                if id(node) not in self.inline_types:
                    self.inline_types[id(node)] = self.emit_class(
                        self.unique(name_hint), node, constraints=constraints
                    )
                expr = self.inline_types[id(node)]
            else:
                self.uses_any = True
                expr = "dict[str, Any]"
        else:
            raise ValueError(f"Unsupported schema type {declared!r} at {name_hint}")

        return f"{expr} | None" if nullable else expr

    def field_line(
        self,
        prop: str,
        node: dict[str, Any],
        required: bool,
        class_name: str,
        *,
        constraints: bool,
    ) -> str:
        attr, alias = _identifier(prop)
        # Inline objects are named after their property (``Indicators``, ``LearningComponentsItem``);
        # ``unique`` disambiguates the rare collision with a ``$defs`` key.
        expr = self.type_expr(node, to_pascal_case(prop), constraints=constraints)
        kwargs: list[str] = []
        if alias is not None:
            kwargs.append(f"alias={_quote(alias)}")
        if constraints:
            for json_key, field_key in _CONSTRAINTS.items():
                if json_key in node:
                    kwargs.append(f"{field_key}={_quote(node[json_key])}")
        description = node.get("description")
        if isinstance(description, str) and description:
            kwargs.append(f"description={_quote(description)}")

        if not required:
            expr = f"{expr} | None"
            kwargs.insert(0, "default=None")
        if not kwargs:
            return f"{_INDENT}{attr}: {expr}"
        self.uses_field = True
        if len(kwargs) == 1 and not required:
            return f"{_INDENT}{attr}: {expr} = None"
        return f"{_INDENT}{attr}: {expr} = Field({', '.join(kwargs)})"

    def emit_class(
        self,
        name: str,
        node: dict[str, Any],
        *,
        docstring: str | None = None,
        config: str | None = None,
        constraints: bool = True,
        type_overrides: dict[str, str] | None = None,
    ) -> str:
        """Emit ``class <name>(BaseModel)`` for an object node and return its name."""
        properties: dict[str, dict[str, Any]] = node.get("properties", {})
        required = set(node.get("required", []))
        lines = [f"class {name}(BaseModel):"]

        doc = docstring or node.get("description")
        if isinstance(doc, str) and doc:
            lines.append(f'{_INDENT}"""{_escape_doc(doc)}"""')
            lines.append("")

        if config is not None:
            self.uses_config = True
            lines.append(f"{_INDENT}model_config = {config}")
            lines.append("")
        elif node.get("additionalProperties") is False:
            self.uses_config = True
            lines.append(f'{_INDENT}model_config = ConfigDict(extra="forbid")')
            lines.append("")

        for prop, spec in properties.items():
            if type_overrides and prop in type_overrides:
                lines.append(
                    self._override_line(prop, spec, type_overrides[prop], prop in required)
                )
            else:
                lines.append(
                    self.field_line(prop, spec, prop in required, name, constraints=constraints)
                )

        if not properties:
            lines.append(f"{_INDENT}pass")
        # An optional field defaults to None. Dumping that writes ``null``; the schema's
        # "omitted" is the key being absent, so a model with one drops those keys.
        if any(prop not in required for prop in properties):
            self.uses_serializer = True
            self.uses_any = True
            lines.extend(
                [
                    "",
                    '    @model_serializer(mode="wrap")',
                    "    def _serialize(self, serializer: Any) -> Any:",
                    '        """Leave an unset optional field out, instead of writing ``null``."""',
                    "        dumped = serializer(self)",
                    "        if not isinstance(dumped, dict):",
                    "            return dumped",
                    "        optional = {",
                    "            name",
                    "            for name, field in type(self).model_fields.items()",
                    "            if not field.is_required()",
                    "        }",
                    "        optional.update(",
                    "            field.alias",
                    "            for field in type(self).model_fields.values()",
                    "            if not field.is_required() and field.alias is not None",
                    "        )",
                    "        return {",
                    "            key: value",
                    "            for key, value in dumped.items()",
                    "            if value is not None or key not in optional",
                    "        }",
                ]
            )
        self.blocks.append("\n".join(lines))
        return name

    def _override_line(self, prop: str, spec: dict[str, Any], expr: str, required: bool) -> str:
        """A field whose type the caller fixed (inputs), keeping alias, description and optionality."""
        attr, alias = _identifier(prop)
        kwargs: list[str] = []
        if alias is not None:
            kwargs.append(f"alias={_quote(alias)}")
        description = spec.get("description")
        if isinstance(description, str) and description:
            kwargs.append(f"description={_quote(description)}")
        if not required:
            expr = f"{expr} | None"
            kwargs.insert(0, "default=None")
        if not kwargs:
            return f"{_INDENT}{attr}: {expr}"
        self.uses_field = True
        if len(kwargs) == 1 and not required:
            return f"{_INDENT}{attr}: {expr} = None"
        return f"{_INDENT}{attr}: {expr} = Field({', '.join(kwargs)})"

    def imports(self) -> list[str]:
        typing: list[str] = []
        if self.uses_any:
            typing.append("Any")
        if self.uses_literal:
            typing.append("Literal")
        pydantic = ["BaseModel"]
        if self.uses_config:
            pydantic.append("ConfigDict")
        if self.uses_field:
            pydantic.append("Field")
        if self.uses_serializer:
            pydantic.append("model_serializer")
        lines = ["from __future__ import annotations", ""]
        if typing:
            lines.append(f"from typing import {', '.join(typing)}")
            lines.append("")
        lines.append(f"from pydantic import {', '.join(pydantic)}")
        return lines


def _escape_doc(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"""', '\\"\\"\\"')


def _grade_tokens_are_ints(values: list[Any]) -> bool:
    return all(isinstance(v, str) and v.isdigit() for v in values)


def emit_schema_module(config: dict[str, Any], config_dir: Path) -> str:
    """The source of ``schemas/<family>/<subject>/<evaluator>.py`` for one contract."""
    evaluator = config["evaluator"]
    evaluator_id: str = evaluator["id"]
    slug = evaluator_id.rsplit(".", 1)[-1]
    class_base = to_pascal_case(slug)
    name = str(evaluator.get("name", slug))

    input_ref = config["input_schema"]["$ref"]
    output_ref = config["output_schema"]["$ref"]
    input_schema = json.loads((config_dir / input_ref).read_text(encoding="utf-8"))
    output_schema = json.loads((config_dir / output_ref).read_text(encoding="utf-8"))

    # Input and output `$defs` are separate maps. A shared key must not make an input
    # `$ref` resolve to the output type, or the reverse.
    emitter = _Emitter(defs=dict(input_schema.get("$defs", {})))

    # --- Input: placeholder names as kwargs; bounds and enums are enforced by the
    # evaluator from the schema (SDK spec §4), so the model carries only the shape. Grade
    # tokens are digits in every contract today, and Python callers pass an int. An array
    # of strings — an attached input's file paths — is ``list[str]``; its item count is
    # checked by the evaluator and each file's ``x-image`` bounds by the image loader.
    constants: list[str] = []
    overrides: dict[str, str] = {}
    for prop, spec in input_schema.get("properties", {}).items():
        values = spec.get("enum")
        if isinstance(values, list):
            constant = to_upper_snake(prop) + "_VALUES"
            listed = "".join(f"{_INDENT}{_quote(str(v))},\n" for v in values)
            constants.append(
                f"#: Accepted values of ``{prop}``, as the input schema declares them.\n"
                f"{constant}: tuple[str, ...] = (\n{listed})"
            )
            overrides[prop] = (
                "int" if prop == "grade_level" and _grade_tokens_are_ints(values) else "str"
            )
        elif spec.get("type") == "integer":
            overrides[prop] = "int"
        elif spec.get("type") == "string":
            overrides[prop] = "str"
        elif spec.get("type") == "array":
            items = spec.get("items") or {}
            # An array of a ``$defs`` object is emitted as a list of that named model.
            if "$ref" in items:
                continue
            if items.get("type") != "string":
                raise ValueError(
                    f'Input "{prop}" is an array of {items.get("type")}; only arrays of strings '
                    "or of a $defs object are rendered."
                )
            overrides[prop] = "list[str]"
    reserved = {f"{class_base}Input", f"{class_base}Output"}
    for key in input_schema.get("$defs", {}):
        if key in reserved:
            raise ValueError(f'$defs key "{key}" collides with a generated declaration')
    input_name = emitter.unique(f"{class_base}Input")
    emitter.emit_class(
        input_name,
        input_schema,
        docstring=f"Inputs to the {name}, named as its input_schema.json declares them.",
        config='ConfigDict(extra="forbid", frozen=True)',
        constraints=False,
        type_overrides=overrides,
    )

    # Output refs resolve only against the output schema. Clearing the cache keeps a
    # shared key from reusing the class emitted for the input schema.
    emitter.defs = dict(output_schema.get("$defs", {}))
    emitter.def_types = {}

    # --- Output: the full structured payload, strict, with descriptions kept for the
    # structured-output request. The root description describes the contract, not a field
    # the model fills in, so it is replaced. Properties marked ``x-model-only`` are asked
    # of the model, in ``<Class>Response``, and left out of what the caller receives.
    properties: dict[str, Any] = output_schema.get("properties", {})
    model_only = [p for p, spec in properties.items() if spec.get("x-model-only") is True]
    exported = [input_name]
    if model_only:
        response_name = emitter.unique(f"{class_base}Response")
        emitter.emit_class(
            response_name,
            output_schema,
            docstring=(
                f"What the {name} asks the model for: its output plus the working fields "
                "output_schema.json marks ``x-model-only``."
            ),
        )
        exported.append(response_name)
    output_name = emitter.unique(f"{class_base}Output")
    emitter.emit_class(
        output_name,
        {
            **output_schema,
            "properties": {p: s for p, s in properties.items() if p not in model_only},
            "required": [r for r in output_schema.get("required", []) if r not in model_only],
        },
        docstring=(
            f"Output of the {name}, per its output_schema.json"
            + (", without the fields it marks ``x-model-only``." if model_only else ".")
        ),
    )
    exported.append(output_name)

    def rel(p: str) -> str:
        return _describe((config_dir / p).resolve())

    header = [
        GENERATED_MARKER,
        f"# Source: {rel(output_ref)}",
        f"#         {rel(input_ref)}",
        "# Regenerate: make generate-contracts",
        f'"""Input and output models for the {name}."""',
        "",
        *emitter.imports(),
        "",
        f"EVALUATOR_ID = {_quote(evaluator_id)}",
    ]
    body = [*constants, *emitter.blocks]
    footer = ["__all__ = [", *(f"{_INDENT}{_quote(n)}," for n in sorted(exported)), "]"]
    return "\n\n\n".join(["\n".join(header), *body, "\n".join(footer)]) + "\n"


def emit_package_init(dotted: str) -> str:
    return f'{GENERATED_MARKER}\n"""Generated schema modules for ``{dotted}``."""\n'


# ---------------------------------------------------------------------------
# Planning the file set
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PlannedFile:
    path: Path
    content: bytes

    @property
    def bundled(self) -> bool:
        """Package data under the bundle root, as opposed to a committed schema module."""
        return self.path.is_relative_to(_BUNDLE_ROOT)


def _checked_bytes(
    config_dir: Path, source_path: str, declared_sha: str | None, owner: str
) -> bytes:
    path = config_dir / source_path
    if not path.is_file():
        raise SystemExit(f"{owner}: {source_path} does not exist")
    raw = path.read_bytes()
    if declared_sha is not None:
        actual = hashlib.sha256(raw).hexdigest()
        if actual != declared_sha:
            raise SystemExit(
                f"{owner}: sha256 drift for {source_path}: "
                f"declared {declared_sha[:12]}…, actual {actual[:12]}…"
            )
    return raw


def plan_contract(config_path: Path) -> list[PlannedFile]:
    """Every file one contract contributes: its bundle and its schema module."""
    config_dir = config_path.parent
    config = json.loads(config_path.read_text(encoding="utf-8"))
    evaluator_id: str = config["evaluator"]["id"]
    segments = evaluator_id.split(".")
    owner = _describe(config_path)

    bundle_dir = _BUNDLE_ROOT.joinpath(*segments)
    planned: dict[Path, bytes] = {bundle_dir / "config.json": config_path.read_bytes()}

    for key in ("input_schema", "output_schema"):
        ref = config[key]["$ref"]
        planned[bundle_dir / ref] = _checked_bytes(config_dir, ref, None, owner)

    for step in config.get("steps", []):
        for message in (step.get("prompt") or {}).get("messages", []):
            files = message.get("variants", {}).get("files", {})
            for entry in files.values() if files else [message]:
                source = entry["source_path"]
                planned[bundle_dir / source] = _checked_bytes(
                    config_dir, source, entry.get("sha256"), f"{owner} step {step['id']}"
                )
    for entry in config.get("preprocessing", []) or []:
        source = entry.get("source_path")
        if source:
            planned[bundle_dir / source] = _checked_bytes(
                config_dir, source, entry.get("sha256"), f"{owner} preprocessing {entry['id']}"
            )

    planned[schema_module_path(evaluator_id)] = emit_schema_module(config, config_dir).encode()
    for depth in range(1, len(segments)):
        package = _SCHEMAS_ROOT.joinpath(*segments[:depth])
        planned[package / "__init__.py"] = emit_package_init(".".join(segments[:depth])).encode()

    return [PlannedFile(path, content) for path, content in planned.items()]


def plan_all(config_paths: list[Path]) -> list[PlannedFile]:
    planned: dict[Path, PlannedFile] = {}
    for config_path in config_paths:
        for item in plan_contract(config_path):
            existing = planned.get(item.path)
            if existing is not None and existing.content != item.content:
                raise SystemExit(f"Two contracts generate {item.path} with different content")
            planned[item.path] = item
    return sorted(planned.values(), key=lambda f: f.path)


def existing_bundle_files() -> set[Path]:
    """Every file on disk under the bundle root."""
    if not _BUNDLE_ROOT.is_dir():
        return set()
    return {p for p in _BUNDLE_ROOT.rglob("*") if p.is_file()}


def existing_schema_modules() -> set[Path]:
    """Every marker-bearing schema module; hand-written ones live directly under schemas/."""
    return {
        path
        for path in _SCHEMAS_ROOT.rglob("*.py")
        if path.parent != _SCHEMAS_ROOT and _is_generated(path)
    }


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------


def _describe(path: Path) -> str:
    """A path as printed: repo-relative when it is in the repo, absolute otherwise."""
    try:
        return path.resolve().relative_to(_REPO_ROOT).as_posix()
    except ValueError:
        return path.resolve().as_posix()


def cmd_generate(config_paths: list[Path], *, bundle_only: bool = False) -> int:
    planned = [f for f in plan_all(config_paths) if f.bundled or not bundle_only]
    wanted = {f.path for f in planned}
    owned = (
        existing_bundle_files()
        if bundle_only
        else existing_bundle_files() | existing_schema_modules()
    )
    for orphan in sorted(owned - wanted):
        orphan.unlink()
        print(f"  removed    {_describe(orphan)}")
    written = 0
    for item in planned:
        if item.path.exists() and item.path.read_bytes() == item.content:
            continue
        item.path.parent.mkdir(parents=True, exist_ok=True)
        item.path.write_bytes(item.content)
        written += 1
        print(f"  generated  {_describe(item.path)}")
    _prune_empty_dirs(_BUNDLE_ROOT)
    print(f"Done: {len(config_paths)} contracts, {written} files written.")
    return 0


def cmd_check(config_paths: list[Path]) -> int:
    """Only the committed schema modules: the bundle is rebuilt from evals/ by every build."""
    planned = [f for f in plan_all(config_paths) if not f.bundled]
    stale: list[str] = []
    for item in planned:
        if not item.path.exists():
            stale.append(f"MISSING  {_describe(item.path)}")
        elif item.path.read_bytes() != item.content:
            stale.append(f"STALE    {_describe(item.path)}")
    for orphan in sorted(existing_schema_modules() - {f.path for f in planned}):
        stale.append(f"ORPHAN   {_describe(orphan)}")
    if stale:
        print("\n".join(stale))
        print("\nRun: make generate-contracts")
        return 1
    print(f"All generated files are up to date ({len(config_paths)} contracts).")
    return 0


def _prune_empty_dirs(root: Path) -> None:
    if not root.is_dir():
        return
    for directory in sorted((p for p in root.rglob("*") if p.is_dir()), reverse=True):
        if not any(directory.iterdir()):
            directory.rmdir()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify the committed schema modules match what would be generated; exit 1 otherwise.",
    )
    parser.add_argument(
        "--bundle",
        action="store_true",
        help="Write only the bundle, leaving the committed schema modules untouched.",
    )
    parser.add_argument(
        "contracts",
        nargs="*",
        type=Path,
        help="config.json of a contract to bundle for the first time.",
    )
    args = parser.parse_args(argv)

    config_paths = sorted({*discover_contracts(), *(p.resolve() for p in args.contracts)})
    if not config_paths:
        print(f"No contracts found under {_EVALS_ROOT}", file=sys.stderr)
        return 1
    if args.check:
        return cmd_check(config_paths)
    return cmd_generate(config_paths, bundle_only=args.bundle)


if __name__ == "__main__":
    sys.exit(main())
