import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from app.api.v1 import llm_config as config_api
from app.core.security import encrypt_api_key
from app.llm.contracts import LLMResult, LLMUsage
from app.llm.providers.base import LLMOutputTruncatedError
from app.llm.providers.openai import OpenAIProvider
from app.llm.providers.google import GoogleProvider
from app.llm.responses import parse_responses_usage
from app.llm.usage_metrics import LLMUsageMetrics
from app.services.llm_orchestrator import LLMOrchestrator


def reported_usage(input_tokens=100, output_tokens=10, cached=50):
    return LLMUsage(
        input_tokens=input_tokens, output_tokens=output_tokens,
        cached_input_tokens=cached, cache_write_tokens=5,
        usage_available=True, cache_usage_available=True,
    )


def test_metrics_group_by_configuration_provider_model_and_snapshot_is_independent():
    metrics = LLMUsageMetrics()
    metrics.record("a", "openai", "model-1", reported_usage().to_dict())
    metrics.record("a", "openai", "model-1", reported_usage(900, 20, 90).to_dict())
    metrics.record("a", "openai", "model-2", {"input_tokens": 1000, "output_tokens": 30, "usage_available": True})
    metrics.record("b", "deepseek", "model-2", None)
    snapshot = metrics.snapshot()
    assert snapshot["scope"] == "process"
    assert snapshot["since"].endswith("Z")
    assert len(snapshot["groups"]) == 3
    totals = snapshot["totals"]
    assert totals["request_count"] == 4
    assert totals["usage_reported_calls"] == 3
    assert totals["input_tokens"] == 2000
    assert totals["output_tokens"] == 60
    assert totals["cache_reported_input_tokens"] == 1000
    assert totals["cache_reported_cached_tokens"] == 140
    assert totals["cache_hit_ratio"] == 0.14
    unknown = next(group for group in snapshot["groups"] if group["config_id"] == "b")
    assert unknown["cache_hit_ratio"] is None
    assert unknown["cache_usage_available"] is False
    snapshot["groups"][0]["input_tokens"] = -1
    snapshot["totals"]["input_tokens"] = -1
    snapshot["groups"].clear()
    assert metrics.snapshot()["totals"]["input_tokens"] == 2000
    assert len(metrics.snapshot()["groups"]) == 3


class FakeProvider:
    config = {"provider": "openai", "model_name": "configured-model", "api_key_encrypted": "SECRET"}
    model = "actual-model"

    async def response(self, messages, **kwargs):
        return LLMResult(text="private manuscript", usage=reported_usage())

    async def stream_completion_events(self, messages, **kwargs):
        yield {"type": "content", "content": "private manuscript"}
        yield {"type": "usage", "usage": reported_usage(100, 2, 50).to_dict()}
        yield {"type": "usage", "usage": reported_usage(100, 10, 50).to_dict()}


def attach_provider(monkeypatch, orchestrator, provider):
    class Limiter:
        async def acquire(self):
            pass
    async def load(config_id):
        return provider, Limiter()
    monkeypatch.setattr(orchestrator, "_provider_and_limiter", load)


@pytest.mark.asyncio
async def test_all_orchestrator_facades_count_each_call_once(monkeypatch):
    orchestrator = LLMOrchestrator()
    attach_provider(monkeypatch, orchestrator, FakeProvider())
    messages = [{"role": "user", "content": "private request"}]
    await orchestrator.response("a", messages)
    await orchestrator.chat("a", messages)
    _ = [event async for event in orchestrator.stream_chat_events("a", messages)]
    assert [chunk async for chunk in orchestrator.stream_chat("a", messages)] == ["private manuscript"]
    snapshot = orchestrator.usage_metrics.snapshot()
    assert snapshot["totals"]["request_count"] == 4
    assert snapshot["totals"]["usage_reported_calls"] == 4
    assert snapshot["totals"]["input_tokens"] == 400
    assert snapshot["totals"]["output_tokens"] == 40
    assert snapshot["totals"]["cached_input_tokens"] == 200
    assert snapshot["groups"][0]["model"] == "actual-model"
    assert "SECRET" not in json.dumps(snapshot)
    assert "private" not in json.dumps(snapshot)
    orchestrator.invalidate("a")
    assert orchestrator.usage_metrics.snapshot() == snapshot


@pytest.mark.asyncio
async def test_failed_and_cancelled_calls_remain_visible_without_invented_usage(monkeypatch):
    class FailingProvider(FakeProvider):
        async def response(self, messages, **kwargs):
            raise RuntimeError("provider failed")
        async def stream_completion_events(self, messages, **kwargs):
            yield {"type": "content", "content": "partial"}
            raise asyncio.CancelledError()
    orchestrator = LLMOrchestrator()
    attach_provider(monkeypatch, orchestrator, FailingProvider())
    with pytest.raises(RuntimeError, match="provider failed"):
        await orchestrator.chat("a", [])
    with pytest.raises(asyncio.CancelledError):
        _ = [event async for event in orchestrator.stream_chat_events("a", [])]
    totals = orchestrator.usage_metrics.snapshot()["totals"]
    assert totals["request_count"] == 2
    assert totals["usage_reported_calls"] == 0
    assert totals["input_tokens"] == totals["output_tokens"] == 0
    assert totals["cache_hit_ratio"] is None


@pytest.mark.asyncio
async def test_telemetry_failure_cannot_replace_successful_generation(monkeypatch):
    orchestrator = LLMOrchestrator()
    attach_provider(monkeypatch, orchestrator, FakeProvider())
    def broken(*args, **kwargs):
        raise RuntimeError("metrics failure")
    monkeypatch.setattr(orchestrator.usage_metrics, "record", broken)
    assert await orchestrator.chat("a", []) == "private manuscript"
    assert [chunk async for chunk in orchestrator.stream_chat("a", [])] == ["private manuscript"]


@pytest.mark.asyncio
async def test_usage_route_precedes_config_id_and_never_queries_database(monkeypatch):
    orchestrator = LLMOrchestrator()
    orchestrator.usage_metrics.record("deleted-config", "openai", "test-model", reported_usage().to_dict())
    monkeypatch.setattr(config_api, "llm_orchestrator", orchestrator)
    app = FastAPI()
    app.include_router(config_api.router, prefix="/api/v1/llm-configs")
    async def forbidden_db():
        raise AssertionError("usage route must not read the DB")
    app.dependency_overrides[config_api.get_db] = forbidden_db
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        first = await client.get("/api/v1/llm-configs/usage")
        second = await client.get("/api/v1/llm-configs/usage")
    assert first.status_code == 200
    assert first.json() == second.json()
    assert first.json()["groups"][0]["config_id"] == "deleted-config"
    assert first.json()["totals"]["request_count"] == 1


@pytest.mark.asyncio
async def test_connection_probe_is_included_in_global_usage(monkeypatch):
    orchestrator = LLMOrchestrator()
    class ProbeProvider(FakeProvider):
        def __init__(self, config):
            self.config = config
    class FakeDB:
        async def get(self, model, config_id):
            return SimpleNamespace(
                provider="openai", model_name="gpt-6-astra", is_active=True,
                api_key_encrypted="SECRET", base_url=None, default_params={}, rate_limit=None,
            )
    monkeypatch.setattr(config_api, "llm_orchestrator", orchestrator)
    monkeypatch.setitem(config_api.PROVIDER_MAP, "openai", ProbeProvider)
    response = await config_api.test_config("test-config", db=FakeDB())
    assert response.success is True
    assert orchestrator.usage_metrics.snapshot()["totals"]["request_count"] == 1
    assert orchestrator.usage_metrics.snapshot()["totals"]["output_tokens"] == 10


@pytest.mark.asyncio
async def test_truncated_sync_and_stream_responses_keep_reported_tokens(monkeypatch):
    from app.llm.providers import openai as module
    terminal = {
        "status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"},
        "output": [], "usage": {"input_tokens": 100, "output_tokens": 20,
                                  "input_tokens_details": {"cached_tokens": 60}},
    }
    original_client = httpx.AsyncClient
    def handler(request):
        if json.loads(request.content).get("stream"):
            return httpx.Response(200, text="data: " + json.dumps({"type": "response.incomplete", "response": terminal}) + "\n\n")
        return httpx.Response(200, json=terminal)
    monkeypatch.setattr(module.httpx, "AsyncClient", lambda **kwargs: original_client(transport=httpx.MockTransport(handler), **kwargs))
    provider = OpenAIProvider({
        "provider": "openai", "model_name": "gpt-6-astra",
        "api_key_encrypted": encrypt_api_key("not-a-real-key"), "default_params": {},
    })
    orchestrator = LLMOrchestrator()
    attach_provider(monkeypatch, orchestrator, provider)
    with pytest.raises(LLMOutputTruncatedError):
        await orchestrator.chat("a", [])
    with pytest.raises(LLMOutputTruncatedError):
        _ = [event async for event in orchestrator.stream_chat_events("a", [])]
    totals = orchestrator.usage_metrics.snapshot()["totals"]
    assert totals["request_count"] == totals["usage_reported_calls"] == 2
    assert totals["input_tokens"] == 200
    assert totals["output_tokens"] == 40
    assert totals["cached_input_tokens"] == 120


def test_complete_zero_usage_is_reported_but_partial_or_missing_usage_is_not():
    assert parse_responses_usage({}).usage_available is False
    assert parse_responses_usage({"input_tokens": 50}).usage_available is False
    assert parse_responses_usage({"input_tokens": 0, "output_tokens": 0}).usage_available is True


def test_google_thinking_and_tool_prompt_tokens_use_common_input_output_totals():
    usage = GoogleProvider._parse_usage({
        "promptTokenCount": 100, "toolUsePromptTokenCount": 15,
        "candidatesTokenCount": 20, "thoughtsTokenCount": 30,
        "cachedContentTokenCount": 60, "totalTokenCount": 165,
    })
    assert usage.input_tokens == 115
    assert usage.output_tokens == 50
    assert usage.reasoning_tokens == 30
    assert usage.total_tokens == usage.input_tokens + usage.output_tokens == 165
    assert usage.cached_input_tokens == 60
    assert usage.usage_available is True
