"""File attachments: `kind: "pdf"` with `x-pdf` bounds beside `kind: "image"` with `x-image`,
and a root `oneOf` that lets a caller send exactly one of two attached inputs."""

from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from checks.eval_config import EvalConfig  # noqa: E402
from checks.eval_schemas import file_bounds_problems, input_shape_problems  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "evals/_schemas/config.schema.json").read_text())
#: A real image-taking contract, so the cases run against a step the schema already accepts.
CONFIG = json.loads((ROOT / "evals/graphics/math/graphics-accuracy/config.json").read_text())

X_IMAGE = {
    "formats": ["image/png"],
    "detect": "signature",
    "min_bytes": 1,
    "max_bytes": 10,
    "min_edge": 1,
    "max_edge": 10,
}
X_PDF = {
    "formats": ["application/pdf"],
    "detect": "signature",
    "min_bytes": 1,
    "max_bytes": 10,
    "min_pages": 1,
    "max_pages": 10,
}


def _files(block: str, bounds: dict, max_items: int) -> dict:
    return {
        "type": "array",
        "minItems": 1,
        "maxItems": max_items,
        "items": {"type": "string", "minLength": 1, block: bounds},
    }


#: A PDF or images, never both: the shape the instructional-materials evaluators need.
EITHER = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "input_schema.json",
    "type": "object",
    "required": ["subject"],
    "oneOf": [{"required": ["resource_pdf_paths"]}, {"required": ["image_paths"]}],
    "additionalProperties": False,
    "properties": {
        "subject": {"type": "string", "enum": ["math"]},
        "resource_pdf_paths": _files("x-pdf", X_PDF, 1),
        "image_paths": _files("x-image", X_IMAGE, 10),
    },
}
ATTACH_BOTH = [
    {"input": "resource_pdf_paths", "kind": "pdf", "position": "before_text"},
    {"input": "image_paths", "kind": "image", "position": "before_text"},
]


def _attachment_problems(input_schema: dict, *steps: list[dict]) -> list[str]:
    """What eval-config's attachment rule reports for this input schema and step attachments."""
    problems: list[str] = []
    with tempfile.TemporaryDirectory() as base:
        Path(base, "input_schema.json").write_text(json.dumps(input_schema))
        config = {
            "input_schema": {"$ref": "input_schema.json"},
            "steps": [
                {"id": f"step{i or ''}", "attachments": attachments}
                for i, attachments in enumerate(steps)
            ],
        }
        EvalConfig._check_attachments(config, base, problems.append)
    return problems


def _schema_errors(attachments: list[dict]) -> list[str]:
    config = copy.deepcopy(CONFIG)
    config["steps"][0]["attachments"] = attachments
    return [e.message for e in Draft202012Validator(SCHEMA).iter_errors(config)]


class AttachmentKindSchema(unittest.TestCase):
    def test_a_pdf_attachment_is_valid(self) -> None:
        self.assertEqual(
            _schema_errors([{"input": "image_paths", "kind": "pdf", "position": "before_text"}]),
            [],
        )

    def test_a_pdf_and_an_image_attachment_on_one_step_are_valid(self) -> None:
        self.assertEqual(_schema_errors(ATTACH_BOTH), [])

    def test_an_undefined_kind_is_refused(self) -> None:
        errors = _schema_errors([{"input": "image_paths", "kind": "video", "position": "before_text"}])
        self.assertEqual(len(errors), 1)
        self.assertIn("'video' is not one of", errors[0])


class PdfBounds(unittest.TestCase):
    def test_a_complete_block_passes(self) -> None:
        self.assertEqual(file_bounds_problems(EITHER), [])

    def test_every_field_is_required(self) -> None:
        for field in X_PDF:
            with self.subTest(field=field):
                doc = copy.deepcopy(EITHER)
                del doc["properties"]["resource_pdf_paths"]["items"]["x-pdf"][field]
                problems = file_bounds_problems(doc)
                self.assertEqual(len(problems), 1)
                self.assertIn(f"'{field}' is a required property", problems[0])

    def test_an_image_format_is_refused(self) -> None:
        doc = copy.deepcopy(EITHER)
        doc["properties"]["resource_pdf_paths"]["items"]["x-pdf"]["formats"] = ["image/png"]
        self.assertIn("is not one of ['application/pdf']", file_bounds_problems(doc)[0])

    def test_an_image_bound_is_refused(self) -> None:
        doc = copy.deepcopy(EITHER)
        doc["properties"]["resource_pdf_paths"]["items"]["x-pdf"]["max_edge"] = 10
        self.assertIn("'max_edge' was unexpected", file_bounds_problems(doc)[0])

    def test_a_garbage_block_is_refused(self) -> None:
        doc = copy.deepcopy(EITHER)
        doc["properties"]["resource_pdf_paths"]["items"]["x-pdf"] = "garbage"
        self.assertIn("is not of type 'object'", file_bounds_problems(doc)[0])

    def test_a_min_above_its_max_written_as_floats_is_refused(self) -> None:
        for prop, block, lo, hi in (
            ("resource_pdf_paths", "x-pdf", "min_pages", "max_pages"),
            ("resource_pdf_paths", "x-pdf", "min_bytes", "max_bytes"),
            ("image_paths", "x-image", "min_edge", "max_edge"),
        ):
            with self.subTest(block=block, pair=lo):
                doc = copy.deepcopy(EITHER)
                doc["properties"][prop]["items"][block].update({lo: 11.0, hi: 10.0})
                self.assertEqual(
                    file_bounds_problems(doc),
                    [f"properties/{prop}/items.{block}: {lo} (11.0) exceeds {hi} (10.0)"],
                )

    def test_a_nested_block_is_checked(self) -> None:
        doc = copy.deepcopy(EITHER)
        doc["$defs"] = {"Resource": {"type": "string", "x-pdf": {"formats": ["application/pdf"]}}}
        problems = file_bounds_problems(doc)
        self.assertEqual(len(problems), 5)  # the five fields the partial block leaves out
        for problem in problems:
            self.assertTrue(problem.startswith("$defs/Resource.x-pdf: "), problem)

    def test_a_min_above_its_max_is_refused(self) -> None:
        for lo, hi in (("min_bytes", "max_bytes"), ("min_pages", "max_pages")):
            with self.subTest(pair=lo):
                doc = copy.deepcopy(EITHER)
                doc["properties"]["resource_pdf_paths"]["items"]["x-pdf"][lo] = 11
                self.assertEqual(
                    file_bounds_problems(doc),
                    [f"properties/resource_pdf_paths/items.x-pdf: {lo} (11) exceeds {hi} (10)"],
                )


class AttachedInputs(unittest.TestCase):
    def test_a_required_pdf_input(self) -> None:
        schema = copy.deepcopy(EITHER)
        del schema["oneOf"]
        del schema["properties"]["image_paths"]
        schema["required"].append("resource_pdf_paths")
        self.assertEqual(_attachment_problems(schema, ATTACH_BOTH[:1]), [])

    def test_a_pdf_or_images(self) -> None:
        self.assertEqual(_attachment_problems(EITHER, ATTACH_BOTH), [])

    def test_a_pdf_input_without_x_pdf(self) -> None:
        schema = copy.deepcopy(EITHER)
        del schema["properties"]["resource_pdf_paths"]["items"]["x-pdf"]
        self.assertEqual(
            _attachment_problems(schema, ATTACH_BOTH),
            ["step.attachments: input 'resource_pdf_paths' items must declare x-pdf bounds"],
        )

    def test_bounds_for_the_other_kind(self) -> None:
        schema = copy.deepcopy(EITHER)
        schema["properties"]["resource_pdf_paths"]["items"]["x-image"] = X_IMAGE
        self.assertEqual(
            _attachment_problems(schema, ATTACH_BOTH),
            ["input 'resource_pdf_paths': carries x-image but is attached as pdf, not image"],
        )

    def test_x_pdf_on_an_input_no_step_attaches(self) -> None:
        self.assertEqual(
            _attachment_problems(EITHER, ATTACH_BOTH[1:]),
            [
                "input_schema oneOf alternative 'resource_pdf_paths' is not an attached input",
                "input 'resource_pdf_paths': carries x-pdf but no step attaches it",
            ],
        )

    def test_x_pdf_on_a_bare_property(self) -> None:
        schema = copy.deepcopy(EITHER)
        schema["properties"]["subject"]["x-pdf"] = X_PDF
        self.assertEqual(
            _attachment_problems(schema, ATTACH_BOTH),
            ["input 'subject': x-pdf belongs on the items of an attached array input"],
        )

    def test_a_malformed_kind_is_left_to_the_schema_layer(self) -> None:
        for kind in (["pdf"], {}, None):
            with self.subTest(kind=kind):
                attachments = copy.deepcopy(ATTACH_BOTH)
                attachments[0]["kind"] = kind
                self.assertEqual(
                    _attachment_problems(EITHER, attachments),
                    [
                        "input_schema oneOf alternative 'resource_pdf_paths' is not an attached input",
                        "input 'resource_pdf_paths': carries x-pdf but no step attaches it",
                    ],
                )

    def test_one_input_attached_as_two_kinds(self) -> None:
        schema = copy.deepcopy(EITHER)
        schema["properties"]["image_paths"]["items"]["x-pdf"] = X_PDF
        as_pdf = [{"input": "image_paths", "kind": "pdf", "position": "before_text"}]
        self.assertEqual(
            _attachment_problems(schema, ATTACH_BOTH, as_pdf),
            ["input 'image_paths': attached as image and pdf; a file has one kind"],
        )

    def test_an_optional_input_outside_the_one_of(self) -> None:
        schema = copy.deepcopy(EITHER)
        del schema["oneOf"]
        self.assertEqual(
            _attachment_problems(schema, ATTACH_BOTH),
            [
                f"step.attachments: input {name!r} must be listed in input_schema `required`, "
                "or be an alternative of its root `oneOf`"
                for name in ("resource_pdf_paths", "image_paths")
            ],
        )

    def test_a_one_of_over_an_unattached_input(self) -> None:
        schema = copy.deepcopy(EITHER)
        schema["oneOf"].append({"required": ["subject"]})
        self.assertEqual(
            _attachment_problems(schema, ATTACH_BOTH),
            ["input_schema oneOf alternative 'subject' is not an attached input"],
        )


class OneOfShape(unittest.TestCase):
    def test_the_either_shape_passes(self) -> None:
        self.assertEqual(input_shape_problems(EITHER), [])

    def test_other_one_of_shapes_are_refused(self) -> None:
        cases = {
            "one alternative": [{"required": ["image_paths"]}],
            "two names in one alternative": [
                {"required": ["image_paths", "subject"]},
                {"required": ["resource_pdf_paths"]},
            ],
            "a keyword beside required": [
                {"required": ["image_paths"], "properties": {}},
                {"required": ["resource_pdf_paths"]},
            ],
            "the same name twice": [{"required": ["image_paths"]}, {"required": ["image_paths"]}],
            "not a list": {"required": ["image_paths"]},
            "a non-object alternative": [1, {"required": ["image_paths"]}],
        }
        for label, one_of in cases.items():
            with self.subTest(label):
                doc = copy.deepcopy(EITHER)
                doc["oneOf"] = one_of
                problems = input_shape_problems(doc)
                self.assertEqual(len(problems), 1)
                self.assertIn("oneOf must list two or more distinct", problems[0])

    def test_an_alternative_that_is_not_a_property(self) -> None:
        doc = copy.deepcopy(EITHER)
        doc["oneOf"].append({"required": ["images"]})
        self.assertEqual(
            input_shape_problems(doc), ["(root): oneOf alternative 'images' is not a property"]
        )
        self.assertEqual(_attachment_problems(doc, ATTACH_BOTH), [])

    def test_an_alternative_that_is_also_required(self) -> None:
        doc = copy.deepcopy(EITHER)
        doc["required"].append("image_paths")
        self.assertEqual(len(input_shape_problems(doc)), 1)
        self.assertIn("'image_paths' is also required", input_shape_problems(doc)[0])

    def test_the_schema_admits_exactly_one_of_the_two(self) -> None:
        validator = Draft202012Validator(EITHER)
        base = {"subject": "math"}
        pdf = {"resource_pdf_paths": ["a.pdf"]}
        images = {"image_paths": ["a.png", "b.png"]}
        self.assertTrue(validator.is_valid({**base, **pdf}))
        self.assertTrue(validator.is_valid({**base, **images}))
        self.assertFalse(validator.is_valid(base))
        self.assertFalse(validator.is_valid({**base, **pdf, **images}))
        self.assertFalse(validator.is_valid({**base, "resource_pdf_paths": ["a.pdf", "b.pdf"]}))


if __name__ == "__main__":
    unittest.main()
