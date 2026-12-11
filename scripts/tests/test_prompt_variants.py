"""Prompt variants: a system message whose file is chosen by the value of one enum input."""

from __future__ import annotations

import copy
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from checks.eval_config import EvalConfig  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "evals/_schemas/config.schema.json").read_text())
CONFIG = json.loads((ROOT / "evals/graphics/math/graphics-accuracy/config.json").read_text())

TEXTS = {"math": b"You review math.\n", "ela": b"You review ELA.\n"}


def _sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _variants(**overrides) -> dict:
    files = {
        key: {"source_path": f"system_{key}.txt", "sha256": _sha(raw)} for key, raw in TEXTS.items()
    }
    return {"role": "system", "variants": {"input": "subject", "files": files, **overrides}}


def _input_schema(subject: dict | None = None, required: list[str] | None = None) -> dict:
    return {
        "type": "object",
        "required": ["subject"] if required is None else required,
        "properties": {"subject": subject or {"type": "string", "enum": ["math", "ela"]}},
    }


def _problems(message: dict, input_schema: dict, texts: dict[str, bytes] = TEXTS) -> list[str]:
    """What eval-config's prompt and variant rules report for one variants message."""
    problems: list[str] = []
    with tempfile.TemporaryDirectory() as base:
        Path(base, "input_schema.json").write_text(json.dumps(input_schema))
        for key, raw in texts.items():
            Path(base, f"system_{key}.txt").write_bytes(raw)
        prompt = {"messages": [message], "placeholders": {}}
        config = {"input_schema": {"$ref": "input_schema.json"}, "steps": [{"id": "s", "prompt": prompt}]}
        EvalConfig()._check_prompts(prompt, base, problems.append, "s")
        EvalConfig._check_variants(config, base, problems.append)
    return problems


def _schema_errors(message: dict) -> list[str]:
    config = copy.deepcopy(CONFIG)
    config["steps"][0]["prompt"]["messages"][0] = message
    return [e.message for e in Draft202012Validator(SCHEMA).iter_errors(config)]


class VariantsSchema(unittest.TestCase):
    def test_a_system_message_with_variants_is_valid(self) -> None:
        self.assertEqual(_schema_errors(_variants()), [])

    def test_a_user_message_may_not_have_variants(self) -> None:
        self.assertNotEqual(_schema_errors({**_variants(), "role": "user"}), [])

    def test_source_path_and_variants_together_are_refused(self) -> None:
        self.assertNotEqual(_schema_errors({**_variants(), "source_path": "system.txt"}), [])

    def test_a_single_variant_is_refused(self) -> None:
        message = _variants()
        del message["variants"]["files"]["ela"]
        self.assertNotEqual(_schema_errors(message), [])


class VariantsCheck(unittest.TestCase):
    def test_matching_variants_pass(self) -> None:
        self.assertEqual(_problems(_variants(), _input_schema()), [])

    def test_an_undeclared_input_is_flagged(self) -> None:
        self.assertEqual(
            _problems(_variants(input="topic"), _input_schema()),
            ["s: variants input 'topic' is not declared in input_schema"],
        )

    def test_an_optional_input_is_flagged(self) -> None:
        self.assertEqual(
            _problems(_variants(), _input_schema(required=[])),
            ["s: variants input 'subject' must be listed in input_schema `required`"],
        )

    def test_an_input_without_a_string_enum_is_flagged(self) -> None:
        for subject in ({"type": "string"}, {"type": "integer", "enum": [1, 2]}):
            with self.subTest(subject=subject):
                self.assertEqual(
                    _problems(_variants(), _input_schema(subject)),
                    ["s: variants input 'subject' must declare an `enum` of strings"],
                )

    def test_an_enum_value_without_a_file_is_flagged(self) -> None:
        subject = {"type": "string", "enum": ["math", "ela", "science"]}
        self.assertEqual(
            _problems(_variants(), _input_schema(subject)),
            ["s: variants input 'subject': enum value 'science' has no variant file"],
        )

    def test_a_file_without_an_enum_value_is_flagged(self) -> None:
        subject = {"type": "string", "enum": ["math"]}
        self.assertEqual(
            _problems(_variants(), _input_schema(subject)),
            ["s: variants input 'subject': variant 'ela' is not one of its enum values"],
        )

    def test_each_variant_sha256_is_checked(self) -> None:
        problems = _problems(_variants(), _input_schema(), {**TEXTS, "ela": b"Changed.\n"})
        self.assertEqual(len(problems), 1)
        self.assertIn("sha256 drift for system_ela.txt", problems[0])

    def test_each_variant_file_must_exist(self) -> None:
        problems = _problems(_variants(), _input_schema(), {"math": TEXTS["math"]})
        self.assertEqual(problems, ["s: prompt file not found: system_ela.txt"])

    def test_a_placeholder_in_a_variant_is_flagged(self) -> None:
        texts = {**TEXTS, "ela": b"You review {subject}.\n"}
        message = _variants()
        message["variants"]["files"]["ela"]["sha256"] = _sha(texts["ela"])
        problems = _problems(message, _input_schema(), texts)
        self.assertEqual(len(problems), 1)
        self.assertIn("system prompt system_ela.txt contains placeholders ['subject']", problems[0])


if __name__ == "__main__":
    unittest.main()
