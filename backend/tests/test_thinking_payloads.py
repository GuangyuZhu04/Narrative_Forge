"""Thinking selections must reach the actual native JSON on every API surface."""

import os
from copy import deepcopy

import pytest

os.environ["DEBUG"] = "false"

from app.core.security import encrypt_api_key  # noqa: E402
from app.llm.providers.anthropic import AnthropicProvider  # noqa: E402
from app.llm.providers.base import LLMProviderConfigurationError  # noqa: E402
from app.llm.providers.deepseek import DeepSeekProvider  # noqa: E402
from app.llm.providers.google import GoogleProvider  # noqa: E402
from app.llm.providers.openai import OpenAIProvider  # noqa: E402
from app.llm.providers.openai_compatible import OpenAICompatibleProvider  # noqa: E402


MESSAGES = [{"role": "user", "content": "写一个开场"}]
JSON_OBJECT = {"type": "json_object"}


def provider(cls, model="deepseek-v4-pro", **defaults):
    return cls({
        "model_name": model,
        "api_key_encrypted": encrypt_api_key("test"),
        "default_params": defaults,
    })


@pytest.mark.parametrize("stream", [True, False])
def test_deepseek_chat_and_responses_honor_selection_even_for_json(stream):
    adapter = provider(
        DeepSeekProvider, _thinking_depth="low", _thinking_levels=["none", "low", "max"],
        reasoning={"effort": "max"}, temperature=1.2,
    )
    options = dict(stream=stream, response_format=JSON_OBJECT, reasoning_effort="max")
    chat = adapter._build_payload(MESSAGES, **options)
    assert chat["thinking"] == {"type": "enabled"}
    assert chat["reasoning_effort"] == "low"
    assert chat["response_format"] == JSON_OBJECT
    assert "reasoning" not in chat
    responses = adapter._build_responses_payload(MESSAGES, **options)
    assert responses["reasoning"] == {"effort": "low"}
    assert responses["text"]["format"] == JSON_OBJECT
    for payload in (chat, responses):
        assert not {"temperature", "_thinking_levels", "_thinking_depth"} & payload.keys()

    chat = adapter._build_payload(MESSAGES, _thinking_depth="none", **options)
    assert chat["thinking"] == {"type": "disabled"}
    assert chat["temperature"] == 1.2
    assert "reasoning_effort" not in chat
    responses = adapter._build_responses_payload(MESSAGES, _thinking_depth="none", **options)
    assert responses["reasoning"] == {"effort": "none"}
    assert responses["temperature"] == 1.2


@pytest.mark.parametrize("levels", [[], ["high"]])
def test_deepseek_filters_legacy_and_agent_hints_if_endpoint_excludes_them(levels):
    adapter = provider(
        DeepSeekProvider, _thinking_levels=levels, reasoning={"effort": "max"},
    )
    for build in (adapter._build_payload, adapter._build_responses_payload):
        payload = build(MESSAGES, stream=False, reasoning_effort="low")
        assert not {"_thinking_levels", "thinking", "reasoning", "reasoning_effort"} & set(payload)


@pytest.mark.parametrize("stream", [True, False])
def test_compatible_chat_uses_only_declared_effort(stream):
    adapter = provider(
        OpenAICompatibleProvider, _thinking_levels=["none", "custom"], _thinking_depth="none",
        thinking={"type": "enabled"}, reasoning={"effort": "high"},
    )
    payload = adapter._build_payload(
        MESSAGES, stream=stream, _thinking_depth="custom", temperature=0.8,
        response_format=JSON_OBJECT,
    )
    assert payload["reasoning_effort"] == "custom"
    excluded = {"thinking", "temperature", "reasoning", "_thinking_depth", "_thinking_levels"}
    assert excluded.isdisjoint(payload)
    assert adapter._build_payload(MESSAGES, stream=stream)["reasoning_effort"] == "none"


@pytest.mark.parametrize("model", ["gpt-6-astra", "gpt-5.5", "o3", "proxy"])
def test_openai_explicit_levels_override_aliases_and_probe_can_skip_selection(model):
    adapter = provider(
        OpenAIProvider, model, _thinking_depth="high", _thinking_levels=["none", "high"],
        reasoning={"summary": "auto"}, temperature=1.3, top_p=0.9, top_logprobs=3,
    )
    payload = adapter._build_payload(MESSAGES, stream=True, reasoning_effort="low")
    assert payload["reasoning"] == {"effort": "high", "summary": "auto"}
    assert not {"temperature", "top_p", "top_logprobs", "_thinking_depth"} & payload.keys()
    explicit = adapter._build_payload(MESSAGES, stream=False, _thinking_depth="none")
    assert explicit["reasoning"]["effort"] == "none"
    probe = adapter._build_payload(
        MESSAGES, stream=False, _thinking_depth=None, reasoning={"effort": "low"},
    )
    assert probe["reasoning"]["effort"] == "low"


@pytest.mark.parametrize("stream", [True, False])
def test_anthropic_merges_adaptive_effort_with_schema_without_mutating_defaults(stream):
    adapter = provider(
        AnthropicProvider, "claude-opus-4-8", _thinking_depth="high",
        thinking={"type": "disabled"}, output_config={"effort": "low"},
        temperature=0.8, top_k=1, top_p=0.5,
    )
    defaults = deepcopy(adapter.default_params)
    schema = {"type": "object", "properties": {"name": {"type": "string"}}}
    payload = adapter._build_payload(MESSAGES, stream=stream, json_schema=schema)
    assert payload["output_config"] == {
        "effort": "high", "format": {"type": "json_schema", "schema": schema},
    }
    assert payload["thinking"] == {"type": "adaptive"}
    assert not {"temperature", "top_k", "top_p", "_thinking_depth"} & payload.keys()
    json_payload = adapter._build_payload(MESSAGES, stream=stream, response_format=JSON_OBJECT)
    assert json_payload["output_config"] == {"effort": "high"}
    off = adapter._build_payload(MESSAGES, stream=stream, _thinking_depth="none")
    assert off["thinking"] == {"type": "disabled"}
    assert "output_config" not in off
    assert adapter.default_params == defaults


def test_anthropic_manual_budget_respects_output_limit():
    adapter = provider(AnthropicProvider, "claude-haiku-4-5", _thinking_depth="1024")
    payload = adapter._build_payload(MESSAGES, stream=False, max_tokens=2048)
    assert payload["thinking"] == {"type": "enabled", "budget_tokens": 1024}
    assert "output_config" not in payload
    with pytest.raises(LLMProviderConfigurationError, match="1024"):
        adapter._build_payload(MESSAGES, stream=False, max_tokens=1024)


def test_gemini_level_preserves_structured_output_and_isolated_config():
    adapter = provider(
        GoogleProvider, "gemini-3.5-flash", _thinking_depth="minimal",
        generationConfig={"thinkingConfig": {"includeThoughts": False, "thinkingBudget": 512}},
    )
    defaults = deepcopy(adapter.default_params)
    config = adapter._build_payload(
        MESSAGES, response_format=JSON_OBJECT, _thinking_depth="medium",
    )["generationConfig"]
    assert config["thinkingConfig"] == {"thinkingLevel": "MEDIUM", "includeThoughts": False}
    assert config["responseMimeType"] == "application/json"
    assert adapter.default_params == defaults
    fresh = adapter._build_payload(MESSAGES)["generationConfig"]
    assert fresh["thinkingConfig"]["thinkingLevel"] == "MINIMAL"
    assert "responseMimeType" not in fresh


@pytest.mark.parametrize("budget", ["-1", "0", "4096"])
def test_gemini_budget_replaces_incompatible_level(budget):
    adapter = provider(
        GoogleProvider, "gemini-2.5-flash", _thinking_depth=budget,
        generationConfig={"thinkingConfig": {"thinkingLevel": "HIGH"}},
    )
    config = adapter._build_payload(MESSAGES)["generationConfig"]
    assert config["thinkingConfig"] == {"thinkingBudget": int(budget)}
