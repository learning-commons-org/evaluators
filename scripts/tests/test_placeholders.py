"""Which `{tokens}` in a prompt the eval-config check reads as placeholders."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from checks.eval_config import _PLACEHOLDER  # noqa: E402


class PlaceholderTokens(unittest.TestCase):
    def test_identifier_names_are_placeholders(self) -> None:
        self.assertEqual(_PLACEHOLDER.findall("{text} at {grade_level} with {_x1}"), ["text", "grade_level", "_x1"])

    def test_braces_around_digits_are_prompt_text(self) -> None:
        self.assertEqual(_PLACEHOLDER.findall(r"$A = \frac{1}{2}bh$ and {2x}"), [])


if __name__ == "__main__":
    unittest.main()
