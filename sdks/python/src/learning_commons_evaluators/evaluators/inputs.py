"""Validating a caller's inputs against the schema the evaluator declares (SDK spec §4).

Each evaluator's ``input_schema.json`` is the only description of what it accepts, so the
bounds, the accepted grades and the set of field names all come from there. The SDK
applies no defaults of its own.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping
from typing import Any

from learning_commons_evaluators.errors import InputValidationError

#: One item of an array input: a string, such as an attached file's path, or an object
#: whose declared fields are strings. An optional field may be ``None``, which is absent.
InputItem = str | Mapping[str, str | None]

#: A validated input: the string the prompt binds, or for an array input its items, in
#: order. An array is either attached, as file paths, or bound into the prompt as text.
InputValue = str | tuple[InputItem, ...]


def validate_inputs(inputs: Any, schema: Mapping[str, Any]) -> dict[str, InputValue]:
    """Check ``inputs`` against ``schema`` in the order §4.1 fixes, returning canonical values.

    Fields are visited in declared order — ``required`` first, then any remaining
    properties — so a caller passing two bad inputs always gets the same message, in this
    SDK and in any other reading the same schema.

    Values come back as the strings the prompt binds: an ``int`` passed for an enumerated
    string input such as ``grade_level`` is the idiomatic Python convenience (§2.3) and is
    rendered as its token before the enum check. An array input comes back as a tuple of
    its items, each checked against the array's ``items``: a string, or an object in
    ``$defs``.

    Unknown keys are refused first, then a root ``oneOf`` is checked: exactly one of its
    alternatives must be present.

    :raises InputValidationError: On a non-mapping, an unknown key, none or several of a
        ``oneOf``'s alternatives, a missing field, a
        wrongly typed value, a whitespace-only or out-of-bounds string, a value outside
        a declared ``enum``, or an array input with a count outside
        ``minItems``/``maxItems`` or an item that fails its own declaration.
    """
    if not isinstance(inputs, Mapping):
        raise InputValidationError(
            f"Expected a mapping of inputs, received {type(inputs).__name__}."
        )

    properties: Mapping[str, Mapping[str, Any]] = schema.get("properties", {})
    declared = list(properties)

    # Contracts declare ``additionalProperties: false``, so an unexpected key is a caller
    # mistake worth naming rather than something to quietly drop.
    for key in inputs:
        if key not in declared:
            raise InputValidationError(
                f'Unknown input "{key}". This evaluator accepts: {", ".join(declared)}.'
            )

    # A root ``oneOf`` of ``{required: [name]}`` alternatives: inputs of which a caller
    # sends exactly one, a PDF or images, say. Each named property is otherwise optional.
    if "oneOf" in schema:
        alternatives = [name for alt in schema["oneOf"] for name in alt["required"]]
        present = [name for name in alternatives if inputs.get(name) is not None]
        if len(present) != 1:
            raise InputValidationError(
                f"Provide exactly one of {', '.join(alternatives)}; "
                f"received {', '.join(present) or 'none'}."
            )

    required = list(schema.get("required", []))
    order = [*required, *(f for f in declared if f not in required)]
    defs = schema.get("$defs", {})

    values: dict[str, InputValue] = {}
    for field in order:
        spec = properties[field]
        value = inputs.get(field)
        if value is None:
            if field in required:
                raise InputValidationError(f"{field} is required.")
            continue
        values[field] = (
            _validate_array(field, value, spec, defs)
            if spec.get("type") == "array"
            else _validate_field(field, value, spec)
        )
    return values


def text_inputs(
    values: Mapping[str, InputValue], *, attached: Collection[str] = ()
) -> dict[str, str]:
    """The validated inputs as the text a prompt binds.

    Strings are bound as they are. An attached input's file paths are never prompt text,
    so the inputs named in ``attached`` are left out. Any other array becomes compact JSON,
    the same text the TypeScript binder produces, with an optional field left out or set
    to ``None`` absent rather than ``null``.
    """
    return {
        name: value
        if isinstance(value, str)
        else json.dumps(_without_nulls(value), ensure_ascii=False, separators=(",", ":"))
        for name, value in values.items()
        if name not in attached
    }


def _resolve(spec: Mapping[str, Any], defs: Mapping[str, Any]) -> Mapping[str, Any]:
    ref = spec.get("$ref")
    if not isinstance(ref, str):
        return spec
    key = ref.removeprefix("#/$defs/")
    node = defs.get(key)
    if not isinstance(node, Mapping):
        raise InputValidationError(f'Cannot resolve $ref "{ref}".')
    return node


def _validate_array(
    field: str, value: Any, spec: Mapping[str, Any], defs: Mapping[str, Any]
) -> tuple[InputItem, ...]:
    # A list or a tuple; a bare string is a sequence too, but is exactly the mistake of
    # passing one path where the contract asks for an array of them.
    if not isinstance(value, (list, tuple)):
        raise InputValidationError(f"{field} must be an array.")

    def count(n: int) -> str:
        return f"{n} item{'' if n == 1 else 's'}"

    minimum, maximum = spec.get("minItems"), spec.get("maxItems")
    if minimum is not None and len(value) < minimum:
        raise InputValidationError(
            f"{field} needs at least {count(minimum)}; received {len(value)}."
        )
    if maximum is not None and len(value) > maximum:
        raise InputValidationError(
            f"{field} accepts at most {count(maximum)}; received {len(value)}."
        )
    items = _resolve(spec.get("items") or {}, defs)
    if items.get("type") not in ("string", "object"):
        # A contract fault, not a caller's: the eval-schemas check admits only these two.
        raise ValueError(
            f"{field} is declared as an array of {items.get('type')}; only arrays of strings "
            "or objects are supported."
        )
    for index, item in enumerate(value):
        where = f"{field}[{index}]"
        if items.get("type") == "object":
            _validate_object(where, item, items)
            continue
        if not isinstance(item, str):
            raise InputValidationError(f"{where} must be a string.")
        _validate_string(where, item, items)
    return tuple(value)


def _without_nulls(value: Any) -> Any:
    """Drop object keys whose value is None, and do the same inside nested lists."""
    if isinstance(value, (list, tuple)):
        return [_without_nulls(item) for item in value]
    if isinstance(value, Mapping):
        return {key: _without_nulls(item) for key, item in value.items() if item is not None}
    return value


def _validate_object(path: str, value: Any, spec: Mapping[str, Any]) -> None:
    if not isinstance(value, Mapping):
        raise InputValidationError(f"{path} must be an object.")
    properties: Mapping[str, Mapping[str, Any]] = spec.get("properties", {})
    declared = list(properties)
    if spec.get("additionalProperties") is False:
        for key in value:
            if key not in declared:
                raise InputValidationError(
                    f'Unknown input "{path}.{key}". This object accepts: {", ".join(declared)}.'
                )
    required = list(spec.get("required", []))
    for prop in [*required, *(name for name in declared if name not in required)]:
        prop_spec = properties[prop]
        prop_path = f"{path}.{prop}"
        if prop_spec.get("type") != "string":
            # A contract fault, as above: object fields are strings.
            raise ValueError(
                f"{prop_path} is declared as {prop_spec.get('type')}; only string fields "
                "are supported."
            )
        prop_value = value.get(prop)
        if prop_value is None:
            if prop in required:
                raise InputValidationError(f"{prop_path} is required.")
            continue
        if not isinstance(prop_value, str):
            raise InputValidationError(f"{prop_path} must be a string.")
        _validate_string(prop_path, prop_value, prop_spec)


def _validate_field(field: str, value: Any, spec: Mapping[str, Any]) -> str:
    kind = spec.get("type")
    if kind == "string":
        if isinstance(value, bool) or not isinstance(value, (str, int)):
            raise InputValidationError(f"{field} must be a string.")
        if isinstance(value, int):
            if "enum" not in spec:
                raise InputValidationError(f"{field} must be a string.")
            value = str(value)
        _validate_string(field, value, spec)
        return value
    if kind == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise InputValidationError(f"{field} must be an integer.")
        minimum, maximum = spec.get("minimum"), spec.get("maximum")
        if minimum is not None and value < minimum:
            raise InputValidationError(f"{field} must be at least {minimum}.")
        if maximum is not None and value > maximum:
            raise InputValidationError(f"{field} must be at most {maximum}.")
        return str(value)
    return str(value)


def _validate_string(field: str, value: str, spec: Mapping[str, Any]) -> None:
    accepted = spec.get("enum")
    if accepted is not None:
        if value not in accepted:
            raise InputValidationError(
                f'Invalid {field} "{value}". Accepted values: {", ".join(map(str, accepted))}.'
            )
        return

    # Trimming decides whether the value is blank and nothing more: the bounds below
    # measure the string as the caller sent it, which is also what reaches the model.
    if not value.strip():
        raise InputValidationError(f"{field} cannot be empty or contain only whitespace")

    minimum, maximum = spec.get("minLength"), spec.get("maxLength")
    if minimum is not None and len(value) < minimum:
        raise InputValidationError(f"{field} is too short. Minimum length is {minimum} characters.")
    if maximum is not None and len(value) > maximum:
        raise InputValidationError(f"{field} is too long. Maximum length is {maximum} characters.")


def primary_text_field(schema: Mapping[str, Any]) -> str | None:
    """The field a log line or telemetry treats as the primary text.

    The wire still carries one text length, so an evaluator with two texts has to pick
    one: the first declared string input that is not an enum.
    """
    for name, spec in schema.get("properties", {}).items():
        if spec.get("type") == "string" and "enum" not in spec:
            return name
    return None


__all__ = ["InputItem", "InputValue", "primary_text_field", "text_inputs", "validate_inputs"]
