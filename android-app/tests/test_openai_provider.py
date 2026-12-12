"""OpenAI Responses wire-contract regressions; no live API calls."""

import json
import os
import sys
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

os.environ["DEBUG"] = "false"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))

from app.core.security import encrypt_api_key  # noqa: E402
from app.llm.providers.base import (  # noqa: E402
    LLMContentFilteredError,
    LLMOutputTruncatedError,
    LLMStreamProtocolError,
)
from app.llm.providers.openai import OpenAIProvider  # noqa: E402


MESSAGES = [
    {"role": "system", "content": "You are a novelist. Return JSON when requested."},
    {"role": "user", "content": "Write an opening."},
]


@pytest.fixture(scope="module")
def encrypted_key():
    return encrypt_api_key("sk-test")


@pytest.fixture
def make_provider(encrypted_key):
    def create(model="gpt-6-astra", **defaults):
        return OpenAIProvider(
            {
                "api_key_encrypted": encrypted_key,
                "model_name": model,
                "default_params": defaults,
            }
        )

    return create


def patch_http(monkeypatch, handler):
    """Exercise real httpx request serialization and SSE line decoding."""

    client_class = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_class(transport=httpx.MockTransport(handler), **kwargs),
    )


@pytest.mark.parametrize(
    "model",
    ["gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna"],
)
def test_reasoning_defaults_omit_unsupported_sampling(make_provider, model):
    provider = make_provider(model, temperature=1.3, top_p=0.9)
    payload = provider._build_payload(
        MESSAGES,
        stream=True,
        top_logprobs=5,
        include=["message.output_text.logprobs", "reasoning.encrypted_content"],
    )
    assert payload["model"] == model
    assert not {"temperature", "top_p", "top_logprobs"} & payload.keys()
    assert payload["include"] == ["reasoning.encrypted_content"]


@pytest.mark.parametrize(
    ("model", "expected_effort"),
    [
        ("gpt-6-astra", "low"),
        ("gpt-6.1-sol", "low"),
        ("gpt-6.1-terra", "none"),
        ("gpt-6-sol", "none"),
        ("gpt-6-luna", "none"),
        ("gpt-6.1-sol-2026-10-01", "low"),
    ],
)
def test_none_reasoning_respects_model_capabilities(make_provider, model, expected_effort):
    payload = make_provider(model)._build_payload(
        MESSAGES, stream=False, reasoning_effort="none", temperature=0.8, top_logprobs=3
    )
    assert payload["reasoning"] == {"effort": expected_effort}
    assert "reasoning_effort" not in payload
    assert ("temperature" in payload) == (expected_effort == "none")
    assert ("top_logprobs" in payload) == (expected_effort == "none")


def test_minimal_migrates_without_mutating_defaults_or_call_params(make_provider):
    defaults = {"reasoning": {"effort": "high", "summary": "auto"}}
    overrides = {"reasoning_effort": "minimal", "text": {"verbosity": "low"}}
    before = deepcopy(overrides)
    provider = make_provider(**defaults)
    payload = provider._build_payload(MESSAGES, stream=False, **overrides)
    assert payload["reasoning"] == {"effort": "low", "summary": "auto"}
    assert provider.default_params == defaults
    assert overrides == before


@pytest.mark.parametrize("default_key", ["max_tokens", "max_completion_tokens", "max_output_tokens"])
@pytest.mark.parametrize("override_key", ["max_tokens", "max_completion_tokens", "max_output_tokens"])
def test_call_token_budget_overrides_every_saved_alias(make_provider, default_key, override_key):
    provider = make_provider(**{default_key: 128000})
    payload = provider._build_payload(MESSAGES, stream=False, **{override_key: 4096})
    assert payload["max_output_tokens"] == 4096
    assert "max_tokens" not in payload
    assert "max_completion_tokens" not in payload


def test_native_reasoning_override_beats_saved_chat_alias(make_provider):
    provider = make_provider(reasoning_effort="high")
    payload = provider._build_payload(MESSAGES, stream=False, reasoning={"effort": "low"})
    assert payload["reasoning"] == {"effort": "low"}


def test_legacy_model_keeps_sampling_and_cache_retention(make_provider):
    payload = make_provider("gpt-4.1")._build_payload(
        MESSAGES, stream=False, temperature=1.2, top_p=0.9, prompt_cache_retention="24h"
    )
    assert payload["temperature"] == 1.2
    assert payload["top_p"] == 0.9
    assert payload["prompt_cache_retention"] == "24h"
    assert "prompt_cache_options" not in payload


@pytest.mark.parametrize("options", [None, {"ttl": "12h", "mode": "explicit"}])
def test_gpt6_cache_migration_preserves_explicit_options(make_provider, options):
    payload = make_provider(prompt_cache_retention="24h")._build_payload(
        MESSAGES,
        stream=False,
        prompt_cache_options=options,
        prompt_cache_key="novel:123",
    )
    assert "prompt_cache_retention" not in payload
    assert payload["prompt_cache_options"] == (options or {"ttl": "30m"})
    assert payload["prompt_cache_key"] == "novel:123"


@pytest.mark.asyncio
async def test_gpt6_json_response_uses_responses_wire_format(make_provider, monkeypatch):
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(
            200,
            json={
                "id": "resp_json",
                "model": "gpt-6-astra",
                "status": "completed",
                "output": [
                    {"type": "reasoning", "summary": []},
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": '{"title":"Opening"}'}],
                    },
                ],
                "usage": {
                    "input_tokens": 100,
                    "output_tokens": 30,
                    "input_tokens_details": {"cached_tokens": 50},
                    "output_tokens_details": {"reasoning_tokens": 20},
                },
            },
        )

    patch_http(monkeypatch, handler)
    schema = {
        "type": "object",
        "properties": {"title": {"type": "string"}},
        "required": ["title"],
        "additionalProperties": False,
    }
    result = await make_provider(temperature=1.3).response(
        MESSAGES, max_tokens=4096, json_schema=schema, schema_name="outline", verbosity="low"
    )
    request = requests[0]
    payload = json.loads(request.content)
    assert str(request.url) == "https://api.openai.com/v1/responses"
    assert request.headers["authorization"] == "Bearer sk-test"
    assert payload["instructions"] == MESSAGES[0]["content"]
    assert payload["input"] == [MESSAGES[1]]
    assert payload["text"]["format"] == {
        "type": "json_schema", "name": "outline", "schema": schema, "strict": True
    }
    assert payload["text"]["verbosity"] == "low"
    assert "temperature" not in payload
    assert result.text == '{"title":"Opening"}'
    assert result.response_id == "resp_json"
    assert result.usage.cached_input_tokens == 50
    assert result.usage.reasoning_tokens == 20


def test_tool_choice_async_tools_and_semantic_history_survive(make_provider):
    history = [
        {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "opaque"},
        {"type": "function_call", "call_id": "call_1", "name": "save", "arguments": "{}"},
        {"role": "tool", "tool_call_id": "call_1", "content": "saved"},
        {"type": "configuration_update", "reasoning": {"effort": "high"}},
    ]
    tools = [{"type": "function", "async": True, "function": {"name": "save"}}]
    payload = make_provider()._build_payload(
        history,
        stream=False,
        tools=tools,
        tool_choice={"type": "function", "function": {"name": "save"}},
        previous_response_id="resp_previous",
        store=False,
    )
    assert payload["input"][:2] == history[:2]
    assert payload["input"][2] == {
        "type": "function_call_output", "call_id": "call_1", "output": "saved"
    }
    assert payload["input"][3] == history[3]
    assert payload["tool_choice"] == {"type": "function", "name": "save"}
    assert payload["tools"] == [{"type": "function", "async": True, "name": "save"}]
    assert payload["previous_response_id"] == "resp_previous"
    assert payload["store"] is False
    assert "function" in tools[0]


@pytest.mark.asyncio
async def test_stream_links_interleaved_tool_deltas_and_returns_usage(make_provider, monkeypatch):
    wire_events = [
        {"type": "response.reasoning_summary_text.delta", "delta": "Planning"},
        {"type": "response.output_item.added", "output_index": 0, "item": {
            "type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "save"
        }},
        {"type": "response.output_item.added", "output_index": 1, "item": {
            "type": "function_call", "id": "fc_2", "call_id": "call_2", "name": "read"
        }},
        {"type": "response.function_call_arguments.delta", "item_id": "fc_2", "delta": "{}"},
        {"type": "response.function_call_arguments.delta", "item_id": "fc_1", "delta": "{}"},
        {"type": "response.output_text.delta", "delta": "Opening"},
        {"type": "response.completed", "response": {
            "status": "completed", "id": "resp_stream", "model": "gpt-6.1-sol",
            "output": [], "usage": {"input_tokens": 100, "output_tokens": 20}
        }},
    ]
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content="".join(f"data: {json.dumps(event)}\n\n" for event in wire_events),
        )

    patch_http(monkeypatch, handler)
    events = [
        event async for event in make_provider("gpt-6.1-sol").stream_completion_events(
            MESSAGES, reasoning_effort="medium", temperature=1.3
        )
    ]
    assert requests[0]["stream"] is True
    assert "temperature" not in requests[0]
    assert events[0] == {"type": "thinking", "content": "Planning"}
    assert events[1] == {
        "type": "tool_call_delta", "call_id": "call_2", "name": "read", "content": "{}"
    }
    assert events[2]["call_id"] == "call_1"
    assert events[3] == {"type": "content", "content": "Opening"}
    assert events[-1]["finish_status"] == "completed"
    assert events[-1]["usage"]["total_tokens"] == 120


@pytest.mark.parametrize(
    ("terminal", "exception", "message"),
    [
        ({"type": "error", "message": "Request rejected"}, RuntimeError, "Request rejected"),
        ({"type": "response.refusal.delta", "delta": "Cannot comply"},
         LLMContentFilteredError, "refused"),
        ({"type": "response.incomplete", "response": {
            "status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}
        }}, LLMOutputTruncatedError, "max_output_tokens"),
        (None, LLMStreamProtocolError, "terminal event"),
    ],
)
@pytest.mark.asyncio
async def test_stream_errors_never_succeed_as_partial_text(
    make_provider, monkeypatch, terminal, exception, message
):
    events = [{"type": "response.output_text.delta", "delta": "partial"}]
    if terminal:
        events.append(terminal)
    patch_http(monkeypatch, lambda request: httpx.Response(
        200, content="".join(f"data: {json.dumps(event)}\n\n" for event in events)
    ))
    with pytest.raises(exception, match=message):
        async for _ in make_provider().stream_completion(MESSAGES):
            pass


@pytest.mark.asyncio
async def test_nonstream_refusal_is_not_an_empty_success(make_provider, monkeypatch):
    patch_http(monkeypatch, lambda request: httpx.Response(200, json={
        "status": "completed",
        "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "No"}]}],
    }))
    with pytest.raises(LLMContentFilteredError, match="refused"):
        await make_provider().chat_completion(MESSAGES)


@pytest.mark.asyncio
async def test_connection_probe_has_reasoning_budget_and_overrides_defaults(
    encrypted_key, monkeypatch
):
    from app.api.v1.llm_config import _test_connection_kwargs, test_config

    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={
            "status": "completed",
            "output": [{"type": "message", "content": [{"type": "output_text", "text": "OK"}]}],
        })

    class FakeDB:
        async def get(self, model, config_id):
            return SimpleNamespace(
                provider="openai", model_name="gpt-6-astra", is_active=True,
                api_key_encrypted=encrypted_key, base_url="https://api.openai.com/v1",
                default_params={"max_output_tokens": 128000, "reasoning_effort": "max"},
                rate_limit=None,
            )

    patch_http(monkeypatch, handler)
    result = await test_config("config-test", db=FakeDB())
    assert result.success is True
    assert requests[0]["max_output_tokens"] == 4096
    assert requests[0]["reasoning"]["effort"] == "low"
    assert _test_connection_kwargs("anthropic")["max_tokens"] == 64
