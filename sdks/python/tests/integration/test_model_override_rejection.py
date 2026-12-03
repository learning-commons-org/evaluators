"""A non-existent ``model_override`` model, sent live to each provider.

Skipped unless ``RUN_INTEGRATION_TESTS=1`` and the provider's key is set. The unit tests build
the vendor exceptions by hand; this holds the real ones to the same classification and checks
the advice a caller sees. Providers reject a bad model differently (OpenAI answers 404 with
``code: model_not_found`` today, Anthropic and Google answer 404), so one case per provider.
The TypeScript SDK's ``model-override.integration.test.ts`` holds the same table.
"""

from __future__ import annotations

import os

import pytest

from learning_commons_evaluators import (
    ConfigurationError,
    ModelOverride,
    Provider,
    SentenceStructureEvaluator,
)

pytestmark = pytest.mark.integration

SAMPLE_TEXT = (
    "The mitochondria is the powerhouse of the cell. "
    "It produces energy through a process called cellular respiration."
)

REJECTION_CASES = [
    (Provider.OPENAI, "OPENAI_API_KEY", "gpt-this-model-does-not-exist-9999"),
    (Provider.ANTHROPIC, "ANTHROPIC_API_KEY", "claude-this-model-does-not-exist-9999"),
    (Provider.GOOGLE, "GOOGLE_API_KEY", "gemini-this-model-does-not-exist-9999"),
]


@pytest.mark.parametrize(("provider", "env_var", "model"), REJECTION_CASES)
async def test_a_non_existent_model_override_is_a_configuration_error(
    provider: Provider, env_var: str, model: str
) -> None:
    api_key = os.environ.get(env_var)
    if not api_key:
        pytest.skip(f"{env_var} is not set")
    evaluator = SentenceStructureEvaluator(
        **{f"{provider.value}_api_key": api_key},
        model_override=ModelOverride(provider=provider, model=model),
        telemetry=False,
    )
    with pytest.raises(ConfigurationError, match="Check the model ID in model_override"):
        await evaluator.evaluate(text=SAMPLE_TEXT, grade_level="5")
