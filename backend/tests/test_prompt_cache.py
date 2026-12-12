import json
import logging
from copy import deepcopy

import httpx
import pytest

from app.core.security import encrypt_api_key
from app.llm.contracts import LLMResult, LLMUsage
from app.llm.providers.anthropic import AnthropicProvider
from app.llm.providers.deepseek import DeepSeekProvider
from app.llm.providers.openai import OpenAIProvider
from app.llm.providers.openai_compatible import OpenAICompatibleProvider
from app.llm.responses import parse_responses_usage
from app.llm.prompt_cache import clean_cache_markers
from app.services.llm_orchestrator import LLMOrchestrator


MESSAGES = [
    {"role": "system", "content": "Stable rules", "_cache_stable": True},
    {"role": "user", "content": "Story bible", "_cache_stable": True},
    {"role": "user", "content": "Changing manuscript"},
]


def provider(cls, model, **defaults):
    return cls({
        "provider": "test", "model_name": model,
        "api_key_encrypted": encrypt_api_key("not-a-real-key"),
        "default_params": defaults,
    })


@pytest.mark.parametrize("model", [
    "gpt-5.6", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol",
    "gpt-5.6-sol-2026-08-01", "gpt-5.6-cyber", "gpt-6-cyber",
    "gpt-6.1-sol", "gpt-6-astra-2026-08-01", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra",
])
def test_openai_stable_boundary_survives_dynamic_suffix_changes(model):
    instance = provider(OpenAIProvider, model)
    original = deepcopy(MESSAGES)
    first = instance._build_payload(MESSAGES, stream=False)
    changed = deepcopy(MESSAGES)
    changed[-1]["content"] = "New draft and instruction"
    second = instance._build_payload(changed, stream=True)
    assert first["input"][:2] == second["input"][:2]
    assert first["input"][0]["role"] == "developer"
    assert "instructions" not in first
    assert first["input"][1]["content"][-1]["prompt_cache_breakpoint"] == {"mode": "explicit"}
    assert first["input"][-1]["content"] == "Changing manuscript"
    assert first["prompt_cache_options"] == {"mode": "explicit", "ttl": "30m"}
    assert "_cache_stable" not in json.dumps(first)
    assert MESSAGES == original


@pytest.mark.parametrize("model", ["gpt-4.1", "gpt-5.5", "gpt-6", "custom-gpt-6-alias"])
def test_old_or_custom_openai_models_keep_implicit_cache_only(model):
    payload = provider(OpenAIProvider, model)._build_payload(
        MESSAGES, stream=False, prompt_cache_options={"mode": "explicit"},
    )
    assert payload["instructions"] == "Stable rules"
    assert "prompt_cache_options" not in payload
    assert "prompt_cache_breakpoint" not in json.dumps(payload)
    assert "_cache_stable" not in json.dumps(payload)


def test_openai_cache_settings_override_and_disable():
    instance = provider(OpenAIProvider, "gpt-6.1-sol", prompt_cache_options={"mode": "implicit", "ttl": "12h"})
    enabled = instance._build_payload(MESSAGES, stream=False)
    assert enabled["prompt_cache_options"] == {"mode": "implicit", "ttl": "12h"}
    disabled = instance._build_payload(MESSAGES, stream=False, prompt_cache_enabled=False)
    assert disabled["prompt_cache_options"] == {"mode": "explicit"}
    assert "prompt_cache_breakpoint" not in json.dumps(disabled)
    assert "prompt_cache_enabled" not in disabled


@pytest.mark.parametrize("mode,limit", [("explicit", 4), ("implicit", 3)])
def test_long_discussion_keeps_old_turns_in_the_same_wire_format(mode, limit):
    adapter = provider(OpenAIProvider, "gpt-6.2-astra", prompt_cache_options={"mode": mode})
    history = [MESSAGES[0]]
    previous = []
    for turn in range(7):
        history.append({"role": "user", "content": f"问题 {turn}", "_cache_stable": True})
        payload = adapter._build_payload(history, stream=bool(turn % 2))
        inputs = payload["input"]
        assert json.dumps(inputs).count("prompt_cache_breakpoint") == min(limit, turn + 2)
        assert inputs[-1]["content"][-1]["prompt_cache_breakpoint"] == {"mode": "explicit"}
        cleaned = clean_cache_markers(inputs, native=True)
        assert cleaned[:len(previous)] == previous
        previous = cleaned
        history.append({"role": "assistant", "content": f"回答 {turn}"})


def test_anthropic_keeps_cache_boundary_when_adjacent_user_messages_merge():
    instance = provider(AnthropicProvider, "claude-sonnet-4-6")
    payload = instance._build_payload(MESSAGES, stream=False)
    assert payload["system"][0]["cache_control"] == {"type": "ephemeral"}
    blocks = payload["messages"][0]["content"]
    assert blocks[0]["text"] == "Story bible"
    assert blocks[0]["cache_control"] == {"type": "ephemeral"}
    assert blocks[1] == {"type": "text", "text": "Changing manuscript"}
    disabled = instance._build_payload(MESSAGES, stream=False, prompt_cache_enabled=False)
    assert "cache_control" not in json.dumps(disabled)
    assert "_cache_stable" not in json.dumps(payload)


@pytest.mark.parametrize("cls,model,marker", [
    (OpenAIProvider, "gpt-6.2-sol", "prompt_cache_breakpoint"),
    (AnthropicProvider, "claude-sonnet-4-6", "cache_control"),
])
def test_native_api_proxies_can_opt_in_without_model_name_guessing(cls, model, marker):
    adapter = cls({
        "model_name": model, "base_url": "https://gateway.example/v1",
        "api_key_encrypted": encrypt_api_key("local-only"),
    })
    for overrides in ({}, {"prompt_cache_enabled": False}):
        raw = json.dumps(adapter._build_payload(MESSAGES, stream=False, **overrides))
        assert marker not in raw and "_cache_stable" not in raw and "prompt_cache_options" not in raw
    enabled = adapter._build_payload(MESSAGES, stream=True, prompt_cache_enabled=True)
    assert marker in json.dumps(enabled)


@pytest.mark.parametrize("cls,model", [
    (DeepSeekProvider, "deepseek-chat"),
    (OpenAICompatibleProvider, "gpt-6.1-sol"),
])
def test_chat_adapters_do_not_leak_cache_fields(cls, model):
    payload = provider(cls, model)._build_payload(
        MESSAGES, stream=True, prompt_cache_enabled=True,
        prompt_cache_options={"mode": "explicit"}, prompt_cache_key="novel:test",
    )
    assert payload["messages"] == [
        {key: value for key, value in item.items() if key != "_cache_stable"}
        for item in MESSAGES
    ]
    assert not any("cache" in key for key in payload)


def test_deepseek_responses_strips_marker_and_retains_prefix():
    payload = provider(DeepSeekProvider, "deepseek-v4-pro")._build_responses_payload(MESSAGES, stream=False)
    assert payload["instructions"] == "Stable rules"
    assert payload["input"][0]["content"] == "Story bible"
    assert "_cache_stable" not in json.dumps(payload)


def test_cache_usage_counts_reads_writes_without_double_counting():
    usage = parse_responses_usage({
        "input_tokens": 12000, "output_tokens": 100,
        "input_tokens_details": {
            "cached_tokens": 4000, "cache_write_tokens": 7000,
            "cache_write_tokens_details": {"ttl_30m_tokens": 3000, "ttl_12h_tokens": 4000},
        },
    })
    assert usage.total_tokens == 12100
    assert usage.cache_write_tokens == 7000
    assert usage.cache_usage_available is True
    assert usage.cache_write_30m_tokens + usage.cache_write_12h_tokens == 7000
    anthropic = AnthropicProvider._parse_usage({
        "input_tokens": 1000, "output_tokens": 100,
        "cache_read_input_tokens": 4000, "cache_creation_input_tokens": 7000,
        "cache_creation": {"ephemeral_5m_input_tokens": 3000, "ephemeral_1h_input_tokens": 4000},
    })
    assert anthropic.input_tokens == usage.input_tokens
    assert anthropic.total_tokens == usage.total_tokens
    assert anthropic.cached_input_tokens == usage.cached_input_tokens
    assert anthropic.cache_write_tokens == usage.cache_write_tokens
    assert anthropic.cache_usage_available is True
    assert anthropic.cache_write_5m_tokens + anthropic.cache_write_1h_tokens == 7000


def test_missing_cache_telemetry_is_distinct_from_reported_zero_hits():
    unknown = parse_responses_usage({"input_tokens": 100})
    zero = parse_responses_usage({"input_tokens": 100, "input_tokens_details": {"cached_tokens": 0}})
    assert unknown.cached_input_tokens == zero.cached_input_tokens == 0
    assert unknown.cache_usage_available is False
    assert zero.cache_usage_available is True
    assert AnthropicProvider._parse_usage({"input_tokens": 100}).cache_usage_available is False
    assert AnthropicProvider._parse_usage({"input_tokens": 100, "cache_read_input_tokens": 0}).cache_usage_available is True


@pytest.mark.asyncio
async def test_anthropic_stream_and_response_normalize_same_cache_usage(monkeypatch):
    from app.llm.providers import anthropic as module
    usage = {"input_tokens": 10, "cache_read_input_tokens": 40, "cache_creation_input_tokens": 20, "output_tokens": 7}
    events = [
        {"type": "message_start", "message": {"usage": {**usage, "output_tokens": 0}}},
        {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "draft"}},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 7}},
        {"type": "message_stop"},
    ]
    original_client = httpx.AsyncClient
    def handle(request):
        assert "_cache_stable" not in request.content.decode()
        return httpx.Response(200, text="\n\n".join("data: " + json.dumps(event) for event in events))
    monkeypatch.setattr(module.httpx, "AsyncClient", lambda **kwargs: original_client(transport=httpx.MockTransport(handle), **kwargs))
    instance = provider(AnthropicProvider, "claude-sonnet-4-6")
    result = instance._parse_result({"usage": usage, "content": [], "stop_reason": "end_turn"})
    streamed = [event async for event in instance.stream_completion_events(MESSAGES)]
    assert streamed[-1]["usage"] == result.usage.to_dict()
    assert streamed[-1]["usage"]["input_tokens"] == 70
    assert streamed[-1]["usage"]["total_tokens"] == 77


@pytest.mark.asyncio
async def test_orchestrator_logs_final_counts_once_for_text_and_event_streams(monkeypatch, caplog):
    class FakeProvider:
        config = {"provider": "fake", "model_name": "fake", "api_key_encrypted": "SECRET"}
        async def response(self, messages, **kwargs):
            return LLMResult(text="private draft", usage=LLMUsage(input_tokens=100, cached_input_tokens=90, cache_usage_available=True))
        async def stream_completion_events(self, messages, **kwargs):
            yield {"type": "content", "content": "private draft"}
            yield {"type": "usage", "usage": {"input_tokens": 900, "cached_input_tokens": 20, "cache_usage_available": True}}
            yield {"type": "usage", "usage": {"input_tokens": 900, "cached_input_tokens": 90, "cache_usage_available": True}}
    class Limiter:
        async def acquire(self):
            pass
    orchestrator = LLMOrchestrator()
    async def load(config_id):
        return FakeProvider(), Limiter()
    monkeypatch.setattr(orchestrator, "_provider_and_limiter", load)
    with caplog.at_level(logging.INFO, logger="app.services.llm_orchestrator"):
        await orchestrator.chat("test", MESSAGES)
        chunks = [chunk async for chunk in orchestrator.stream_chat("test", MESSAGES)]
    assert chunks == ["private draft"]
    records = [json.loads(record.message.removeprefix("llm_usage ")) for record in caplog.records if record.message.startswith("llm_usage ")]
    assert len(records) == 2
    assert sum(row["cached_input_tokens"] for row in records) / sum(row["input_tokens"] for row in records) == 0.18
    assert sum(row["cache_reported_input_tokens"] for row in records) == 1000
    assert "SECRET" not in caplog.text
    assert "private draft" not in caplog.text
