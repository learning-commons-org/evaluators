"""The contract generator: bundling rules and the JSON Schema → pydantic emitter."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
import uuid
from pathlib import Path
from types import ModuleType
from typing import Any, get_args, get_origin

import pytest
from pydantic import BaseModel, ValidationError

SDK_ROOT = Path(__file__).resolve().parents[3]


def _load_generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "generate_contracts", SDK_ROOT / "scripts" / "generate_contracts.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # ``dataclasses`` resolves a class's module through ``sys.modules`` while decorating.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


generator = _load_generator()


def _exec_module(source: str) -> dict[str, Any]:
    # A real module registered in sys.modules: with ``from __future__ import annotations``
    # pydantic resolves the generated forward references through the class's module.
    module = ModuleType(f"generated_under_test_{uuid.uuid4().hex}")
    sys.modules[module.__name__] = module
    exec(compile(source, "<generated>", "exec"), module.__dict__)  # noqa: S102 — our own output
    return module.__dict__


def _write_contract(
    directory: Path,
    *,
    evaluator_id: str,
    input_schema: dict[str, Any],
    output_schema: dict[str, Any],
) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "input_schema.json").write_text(json.dumps(input_schema))
    (directory / "output_schema.json").write_text(json.dumps(output_schema))
    config = {
        "$schema": "../../../_schemas/config.schema.json",
        "evaluator": {
            "id": evaluator_id,
            "stable_id": "00000000-0000-0000-0000-000000000000",
            "name": "Widget Evaluator",
            "description": "d",
            "supported_grades": ["3"],
        },
        "input_schema": {"$ref": "input_schema.json"},
        "output_schema": {"$ref": "output_schema.json"},
        "steps": [],
    }
    (directory / "config.json").write_text(json.dumps(config))
    return directory / "config.json"


class TestNaming:
    def test_pascal_case(self) -> None:
        assert (
            generator.to_pascal_case("grade_level_appropriateness") == "GradeLevelAppropriateness"
        )
        assert generator.to_pascal_case("grade-level") == "GradeLevel"

    def test_upper_snake(self) -> None:
        assert generator.to_upper_snake("grade_level") == "GRADE_LEVEL"

    def test_quote_is_double_quoted_and_keeps_unicode(self) -> None:
        assert generator._quote("it's — fine") == '"it\'s — fine"'
        assert generator._quote(3) == "3"


class TestEmitter:
    INPUT = {
        "type": "object",
        "required": ["text", "grade_level", "jurisdiction", "source_count"],
        "additionalProperties": False,
        "properties": {
            "text": {
                "type": "string",
                "minLength": 10,
                "maxLength": 100,
                "description": "The passage.",
            },
            "grade_level": {"type": "string", "enum": ["3", "4"]},
            "jurisdiction": {"type": "string", "enum": ["Multi-State", "Ohio"]},
            "source_count": {"type": "integer", "minimum": 1},
            "in": {"type": "string"},
        },
    }
    OUTPUT = {
        "type": "object",
        "required": ["level", "items", "score", "note", "nested"],
        "additionalProperties": False,
        "description": "Root description is a maintainer note and is dropped.",
        "properties": {
            "level": {"$ref": "#/$defs/Level", "description": "Sibling wins."},
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["quote"],
                    "additionalProperties": False,
                    "properties": {"quote": {"type": "string"}},
                },
            },
            "score": {"type": "integer", "enum": [0, 1]},
            "note": {"type": ["string", "null"]},
            "count": {"type": "integer", "minimum": 0},
            "nested": {"$ref": "#/$defs/Nested"},
        },
        "$defs": {
            "Level": {"type": "string", "enum": ["low", "high"], "description": "Ordered."},
            "Nested": {
                "type": "object",
                "required": ["level"],
                "additionalProperties": False,
                "properties": {"level": {"$ref": "#/$defs/Level"}},
            },
        },
    }

    @pytest.fixture
    def module(self, tmp_path: Path) -> dict[str, Any]:
        config_path = _write_contract(
            tmp_path / "widgets" / "gadgets" / "widget",
            evaluator_id="widgets.gadgets.widget",
            input_schema=self.INPUT,
            output_schema=self.OUTPUT,
        )
        config = json.loads(config_path.read_text(encoding="utf-8"))
        source = generator.emit_schema_module(config, config_path.parent)
        assert source.startswith(generator.GENERATED_MARKER)
        return _exec_module(source)

    def test_input_model_uses_placeholder_names_with_int_grade_and_no_bounds(
        self, module: dict[str, Any]
    ) -> None:
        widget_input = module["WidgetInput"]
        fields = widget_input.model_fields
        assert set(fields) == {"text", "grade_level", "jurisdiction", "source_count", "in_"}
        assert fields["grade_level"].annotation is int
        assert fields["jurisdiction"].annotation is str
        assert fields["source_count"].annotation is int
        assert fields["in_"].alias == "in"
        # Bounds and enums are the evaluator's to enforce with canonical messages, not
        # pydantic's; a 5-character text constructs fine here.
        instance = widget_input(text="short", grade_level=99, jurisdiction="Mars", source_count=0)
        assert instance.grade_level == 99
        assert module["GRADE_LEVEL_VALUES"] == ("3", "4")
        assert module["JURISDICTION_VALUES"] == ("Multi-State", "Ohio")
        assert module["EVALUATOR_ID"] == "widgets.gadgets.widget"

    def test_input_def_becomes_a_named_model(self, tmp_path: Path) -> None:
        config_path = _write_contract(
            tmp_path / "named",
            evaluator_id="widgets.gadgets.widget",
            input_schema={
                "type": "object",
                "required": ["source_passages"],
                "additionalProperties": False,
                "properties": {
                    "source_passages": {
                        "type": "array",
                        "items": {"$ref": "#/$defs/SourcePassage"},
                    },
                },
                "$defs": {
                    "SourcePassage": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["text"],
                        "properties": {
                            "title": {"type": "string"},
                            "author": {"type": "string"},
                            "text": {"type": "string"},
                        },
                    },
                },
            },
            output_schema={
                "type": "object",
                "required": ["ok"],
                "additionalProperties": False,
                "properties": {"ok": {"type": "string"}},
            },
        )
        config = json.loads(config_path.read_text(encoding="utf-8"))
        module = _exec_module(generator.emit_schema_module(config, config_path.parent))

        passage = module["SourcePassage"]
        assert issubclass(passage, BaseModel)
        assert passage.model_fields["text"].is_required() is True
        assert passage.model_fields["title"].is_required() is False
        assert passage.model_fields["author"].is_required() is False
        annotation = module["WidgetInput"].model_fields["source_passages"].annotation
        assert get_origin(annotation) is list
        assert get_args(annotation) == (passage,)
        instance = module["WidgetInput"](source_passages=[{"text": "A passage."}])
        assert instance.source_passages[0].title is None
        assert instance.source_passages[0].text == "A passage."

    def test_a_def_name_that_collides_with_a_generated_class_fails(self, tmp_path: Path) -> None:
        output_schema = {
            "type": "object",
            "required": ["ok"],
            "additionalProperties": False,
            "properties": {"ok": {"type": "string"}},
        }
        for key in ("WidgetInput", "WidgetOutput"):
            config_path = _write_contract(
                tmp_path / key,
                evaluator_id="widgets.gadgets.widget",
                input_schema={
                    "type": "object",
                    "required": ["items"],
                    "properties": {"items": {"type": "array", "items": {"$ref": f"#/$defs/{key}"}}},
                    "$defs": {
                        key: {
                            "type": "object",
                            "properties": {"text": {"type": "string"}},
                            "required": ["text"],
                        }
                    },
                },
                output_schema=output_schema,
            )
            with pytest.raises(ValueError, match="collides with a generated declaration"):
                generator.emit_schema_module(
                    json.loads(config_path.read_text(encoding="utf-8")), config_path.parent
                )

    def test_input_defs_stay_separate_and_omit_constraints(self, tmp_path: Path) -> None:
        # A shared `$defs` key must not make the input `$ref` resolve to the output type.
        # Classes emitted for the input schema also omit bounds; validate_inputs owns those.
        config_path = _write_contract(
            tmp_path / "split-defs",
            evaluator_id="widgets.gadgets.widget",
            input_schema={
                "type": "object",
                "required": ["source_passages"],
                "additionalProperties": False,
                "properties": {
                    "source_passages": {
                        "type": "array",
                        "items": {"$ref": "#/$defs/SourcePassage"},
                    },
                },
                "$defs": {
                    "SourcePassage": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["text"],
                        "properties": {
                            "text": {"type": "string", "minLength": 1},
                        },
                    },
                },
            },
            output_schema={
                "type": "object",
                "required": ["passage"],
                "additionalProperties": False,
                "properties": {"passage": {"$ref": "#/$defs/SourcePassage"}},
                "$defs": {
                    "SourcePassage": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["quote"],
                        "properties": {"quote": {"type": "string", "minLength": 1}},
                    },
                },
            },
        )
        config = json.loads(config_path.read_text(encoding="utf-8"))
        module = _exec_module(generator.emit_schema_module(config, config_path.parent))

        caller = module["SourcePassage"]
        returned = module["SourcePassage2"]
        assert set(caller.model_fields) == {"text"}
        assert set(returned.model_fields) == {"quote"}
        assert get_args(module["WidgetInput"].model_fields["source_passages"].annotation) == (
            caller,
        )
        assert module["WidgetOutput"].model_fields["passage"].annotation is returned
        # minLength stays off the input class, and on the output class.
        caller(text="")
        with pytest.raises(ValidationError):
            returned(quote="")

    def test_input_model_is_frozen_and_forbids_extras(self, module: dict[str, Any]) -> None:
        with pytest.raises(ValidationError):
            module["WidgetInput"](
                text="t", grade_level=3, jurisdiction="Ohio", source_count=1, extra=1
            )

    def test_output_model_shape(self, module: dict[str, Any]) -> None:
        output = module["WidgetOutput"]
        assert issubclass(output, BaseModel)
        fields = output.model_fields
        assert fields["level"].description == "Sibling wins."
        assert fields["count"].is_required() is False
        assert fields["note"].is_required() is True
        assert get_args(fields["items"].annotation) == (module["ItemsItem"],)
        assert issubclass(module["Nested"], BaseModel)
        assert "Root description" not in (output.__doc__ or "")

    def test_output_model_validates_and_rejects(self, module: dict[str, Any]) -> None:
        output = module["WidgetOutput"]
        payload = {
            "level": "low",
            "items": [{"quote": "q"}],
            "score": 1,
            "note": None,
            "nested": {"level": "high"},
        }
        parsed = output.model_validate(payload)
        assert parsed.count is None
        assert parsed.nested.level == "high"
        for bad in (
            {**payload, "level": "medium"},
            {**payload, "score": 2},
            {**payload, "count": -1},
            {**payload, "extra": "x"},
            {k: v for k, v in payload.items() if k != "note"},
        ):
            with pytest.raises(ValidationError):
                output.model_validate(bad)

    def test_output_json_schema_is_strict(self, module: dict[str, Any]) -> None:
        schema = module["WidgetOutput"].model_json_schema()
        assert schema["additionalProperties"] is False
        assert schema["$defs"]["ItemsItem"]["additionalProperties"] is False

    def _emit_input(self, tmp_path: Path, properties: dict[str, Any]) -> str:
        config_path = _write_contract(
            tmp_path / "a" / "b" / "c",
            evaluator_id="a.b.c",
            input_schema={"type": "object", "required": list(properties), "properties": properties},
            output_schema={"type": "object", "properties": {}},
        )
        return generator.emit_schema_module(
            json.loads(config_path.read_text(encoding="utf-8")), config_path.parent
        )

    def test_an_array_of_strings_is_a_list_of_str_with_no_count_bounds(
        self, tmp_path: Path
    ) -> None:
        # An attached input's paths. The count is the evaluator's to enforce with canonical
        # messages, and each file's ``x-image`` bounds the image loader's.
        source = self._emit_input(
            tmp_path,
            {
                "image_paths": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 1,
                    "items": {"type": "string"},
                }
            },
        )
        model = _exec_module(source)["CInput"]
        assert model.model_fields["image_paths"].annotation == list[str]
        assert model(image_paths=["a.png", "b.png"]).image_paths == ["a.png", "b.png"]

    def test_an_array_of_anything_else_fails_loudly(self, tmp_path: Path) -> None:
        with pytest.raises(ValueError, match="array of integer; only arrays of strings"):
            self._emit_input(tmp_path, {"counts": {"type": "array", "items": {"type": "integer"}}})

    def test_unsupported_ref_fails_loudly(self, tmp_path: Path) -> None:
        output = {"type": "object", "properties": {"x": {"$ref": "other.json#/Thing"}}}
        config_path = _write_contract(
            tmp_path / "a" / "b" / "c",
            evaluator_id="a.b.c",
            input_schema={"type": "object", "properties": {}},
            output_schema=output,
        )
        with pytest.raises(ValueError, match="Unsupported \\$ref"):
            generator.emit_schema_module(
                json.loads(config_path.read_text(encoding="utf-8")), config_path.parent
            )

    def _emit_output(self, tmp_path: Path, output_schema: dict[str, Any]) -> dict[str, Any]:
        config_path = _write_contract(
            tmp_path / "a" / "b" / "c",
            evaluator_id="a.b.c",
            input_schema={"type": "object", "properties": {}},
            output_schema=output_schema,
        )
        source = generator.emit_schema_module(
            json.loads(config_path.read_text(encoding="utf-8")), config_path.parent
        )
        return _exec_module(source)

    def test_model_only_fields_are_in_the_response_and_left_out_of_the_output(
        self, tmp_path: Path
    ) -> None:
        # Nothing requires marked properties to come last, so one sits between two kept
        # ones; and an inline object both classes keep is emitted once and shared.
        module = self._emit_output(
            tmp_path,
            {
                "type": "object",
                "additionalProperties": False,
                "required": ["score", "working", "notes"],
                "properties": {
                    "score": {"type": "integer"},
                    "working": {"type": "string", "x-model-only": True},
                    "notes": {"type": "object", "properties": {"n": {"type": "string"}}},
                },
            },
        )
        response, output = module["CResponse"], module["COutput"]
        assert list(response.model_fields) == ["score", "working", "notes"]
        assert list(output.model_fields) == ["score", "notes"]
        assert output.model_json_schema()["required"] == ["score", "notes"]
        assert response.model_fields["notes"].annotation is output.model_fields["notes"].annotation
        assert module["__all__"] == ["CInput", "COutput", "CResponse"]

    def test_a_contract_with_nothing_marked_emits_no_response(self, tmp_path: Path) -> None:
        module = self._emit_output(
            tmp_path, {"type": "object", "properties": {"score": {"type": "integer"}}}
        )
        assert "CResponse" not in module
        assert module["__all__"] == ["CInput", "COutput"]

    def test_a_nullable_enum_is_its_values_or_none(self, tmp_path: Path) -> None:
        module = self._emit_output(
            tmp_path,
            {
                "type": "object",
                "required": ["level"],
                "properties": {
                    "level": {"type": ["string", "null"], "enum": ["low", "high", None]}
                },
            },
        )
        output = module["COutput"]
        assert output(level=None).level is None
        assert output(level="low").level == "low"
        with pytest.raises(ValidationError):
            output(level="medium")


class TestBundling:
    def test_discovers_a_contract_for_every_schema_module(self) -> None:
        paths = generator.discover_contracts()
        modules = {p for p in generator.existing_schema_modules() if p.name != "__init__.py"}
        assert len(paths) == len(modules)
        assert paths == sorted(paths)

    def test_a_renamed_contract_stays_bundled(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        evals_root, schemas_root = tmp_path / "evals", tmp_path / "schemas"
        config_path = _write_contract(
            evals_root / "a" / "b" / "c",
            evaluator_id="a.b.new",
            input_schema={"type": "object", "properties": {}},
            output_schema={"type": "object", "properties": {}},
        )
        config = json.loads(config_path.read_text(encoding="utf-8"))
        config["evaluator"]["id_history"] = ["a.b.old"]
        config_path.write_text(json.dumps(config))
        monkeypatch.setattr(generator, "_SCHEMAS_ROOT", schemas_root)
        assert generator.discover_contracts(evals_root) == []

        (schemas_root / "a" / "b").mkdir(parents=True)
        (schemas_root / "a" / "b" / "old.py").write_text(
            f"{generator.GENERATED_MARKER}\n", encoding="utf-8"
        )
        assert generator.discover_contracts(evals_root) == [config_path]

    def test_a_hand_written_module_does_not_opt_a_contract_in(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        evals_root, schemas_root = tmp_path / "evals", tmp_path / "schemas"
        _write_contract(
            evals_root / "a" / "b" / "c",
            evaluator_id="a.b.c",
            input_schema={"type": "object", "properties": {}},
            output_schema={"type": "object", "properties": {}},
        )
        monkeypatch.setattr(generator, "_SCHEMAS_ROOT", schemas_root)
        (schemas_root / "a" / "b").mkdir(parents=True)
        (schemas_root / "a" / "b" / "c.py").write_text("# hand-written\n", encoding="utf-8")
        assert generator.discover_contracts(evals_root) == []

    def test_sha256_drift_fails_the_build(self, tmp_path: Path) -> None:
        directory = tmp_path / "a" / "b" / "c"
        config_path = _write_contract(
            directory,
            evaluator_id="a.b.c",
            input_schema={"type": "object", "properties": {}},
            output_schema={"type": "object", "properties": {}},
        )
        (directory / "system.txt").write_text("edited prompt")
        config = json.loads(config_path.read_text(encoding="utf-8"))
        config["steps"] = [
            {
                "id": "s",
                "type": "llm",
                "prompt": {
                    "messages": [
                        {"role": "system", "source_path": "system.txt", "sha256": "0" * 64}
                    ],
                    "placeholders": {},
                },
            }
        ]
        config_path.write_text(json.dumps(config))
        with pytest.raises(SystemExit, match="sha256 drift"):
            generator.plan_contract(config_path)

    def _variants_contract(self, tmp_path: Path, ela_sha: str) -> Path:
        directory = tmp_path / "a" / "b" / "c"
        config_path = _write_contract(
            directory,
            evaluator_id="a.b.c",
            input_schema={"type": "object", "properties": {}},
            output_schema={"type": "object", "properties": {}},
        )
        (directory / "system_math.txt").write_text("math")
        (directory / "system_ela.txt").write_text("ela")
        files = {
            "math": {
                "source_path": "system_math.txt",
                "sha256": hashlib.sha256(b"math").hexdigest(),
            },
            "ela": {"source_path": "system_ela.txt", "sha256": ela_sha},
        }
        config = json.loads(config_path.read_text(encoding="utf-8"))
        config["steps"] = [
            {
                "id": "s",
                "type": "llm",
                "prompt": {
                    "messages": [
                        {"role": "system", "variants": {"input": "subject", "files": files}}
                    ],
                    "placeholders": {},
                },
            }
        ]
        config_path.write_text(json.dumps(config))
        return config_path

    def test_every_prompt_variant_is_bundled(self, tmp_path: Path) -> None:
        config_path = self._variants_contract(tmp_path, hashlib.sha256(b"ela").hexdigest())
        bundled = {item.path.name: item.content for item in generator.plan_contract(config_path)}
        assert bundled["system_math.txt"] == b"math"
        assert bundled["system_ela.txt"] == b"ela"

    def test_sha256_drift_in_a_prompt_variant_fails_the_build(self, tmp_path: Path) -> None:
        config_path = self._variants_contract(tmp_path, "0" * 64)
        with pytest.raises(SystemExit, match="sha256 drift for system_ela.txt"):
            generator.plan_contract(config_path)

    def test_committed_files_are_up_to_date(self) -> None:
        # The same assertion CI makes with ``make check-generated``: the schema modules
        # match evals/ exactly, and none is orphaned.
        planned = [f for f in generator.plan_all(generator.discover_contracts()) if not f.bundled]
        for item in planned:
            assert item.path.exists(), item.path
            assert item.path.read_bytes() == item.content, item.path
        assert generator.existing_schema_modules() == {item.path for item in planned}

    def test_the_bundle_matches_evals(self) -> None:
        # The bundle the tests read is the one a build would ship; `make test` rebuilds it.
        planned = [f for f in generator.plan_all(generator.discover_contracts()) if f.bundled]
        for item in planned:
            assert item.path.read_bytes() == item.content, item.path
        assert generator.existing_bundle_files() == {item.path for item in planned}

    def test_check_ignores_the_bundle(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setattr(generator, "_BUNDLE_ROOT", tmp_path / "absent")
        assert generator.main(["--check"]) == 0
        assert "MISSING" not in capsys.readouterr().out

    def test_bundle_mode_writes_only_the_bundle(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        bundle_root, schemas_root = tmp_path / "bundle", tmp_path / "schemas"
        config_path = _write_contract(
            tmp_path / "evals" / "a" / "b" / "c",
            evaluator_id="a.b.c",
            input_schema={"type": "object", "properties": {}},
            output_schema={"type": "object", "properties": {}},
        )
        monkeypatch.setattr(generator, "_BUNDLE_ROOT", bundle_root)
        monkeypatch.setattr(generator, "_SCHEMAS_ROOT", schemas_root)
        (bundle_root / "x" / "y" / "orphan").mkdir(parents=True)
        (bundle_root / "x" / "y" / "orphan" / "config.json").write_text("{}")

        assert generator.cmd_generate([config_path], bundle_only=True) == 0
        assert (bundle_root / "a" / "b" / "c" / "config.json").read_bytes() == (
            config_path.read_bytes()
        )
        assert not (bundle_root / "x").exists()
        assert not schemas_root.exists()
