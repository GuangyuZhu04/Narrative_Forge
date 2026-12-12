"""Exercise config, provider discovery and concurrent HTTP/SSE requests offline."""

import asyncio
import json

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import session
from app.llm.thinking import metadata_levels, model_levels, request_depth
from app.main import app
from app.models.base import Base
from app.services.llm_orchestrator import llm_orchestrator


URL = "/api/v1/llm-configs"
CUSTOM = {
    "provider": "openai_compatible",
    "model_name": "gateway/chat",
    "base_url": "https://gateway.example/v1",
    "api_key": "only-for-test",
}


@pytest_asyncio.fixture
async def client(monkeypatch, tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def db():
        async with sessions() as connection:
            yield connection

    monkeypatch.setitem(app.dependency_overrides, session.get_db, db)
    monkeypatch.setattr(session, "AsyncSessionLocal", sessions)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://local"
        ) as local:
            yield local
    finally:
        await engine.dispose()


def mock_upstream(monkeypatch, handler):
    client_class = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: client_class(transport=httpx.MockTransport(handler), **kwargs),
    )


@pytest.mark.parametrize(
    ("provider", "name", "host", "expected"),
    [
        ("deepseek", "deepseek-flash", "api.deepseek.com", "none low high max"),
        ("openai", "gpt-6-astra", "api.openai.com", "low medium high xhigh max"),
        ("openai", "gpt-6-luna-2026-11-01", "api.openai.com", "none low medium high xhigh max"),
        ("openai", "gpt-4o", "api.openai.com", ""),
        ("openai", "gpt-6-astra", "proxy.example", ""),
        ("openai_compatible", "deepseek-flash", "api.deepseek.com", ""),
        ("anthropic", "claude-sonnet-4-6", "api.anthropic.com", "none low medium high max"),
        (
            "google",
            "gemini-3.1-pro-preview",
            "generativelanguage.googleapis.com",
            "low medium high",
        ),
        (
            "google",
            "models/gemini-3.5-flash",
            "generativelanguage.googleapis.com",
            "minimal low medium high",
        ),
    ],
)
def test_native_levels(provider, name, host, expected):
    assert model_levels(provider, name, f"https://{host}/v1") == expected.split()


@pytest.mark.asyncio
async def test_settings_round_trip_and_model_change(client):
    params = {"temperature": 0.9, "api_mode": "chat"}
    data = {
        "provider": "deepseek",
        "model_name": "deepseek-flash",
        "base_url": "https://api.deepseek.com",
    }
    preview = await client.post(f"{URL}/thinking-levels", json=data)
    assert preview.json()["levels"] == ["none", "low", "high", "max"]
    created = await client.post(
        URL,
        json={
            **data,
            "default_params": params,
            "api_key": "test",
            "thinking_depth": "none",
        },
    )
    assert created.status_code == 201
    assert created.json()["thinking_depth"] == "none"
    path = f"{URL}/{created.json()['id']}"
    for invalid in (
        {"thinking_depth": "medium"},
        {"thinking_levels": ["bad level"]},
        {"thinking_levels": ["a" * 33]},
        {"thinking_levels": ["a"] * 33},
    ):
        assert (await client.put(path, json=invalid)).status_code == 400
    assert (await client.get(path)).json()["thinking_depth"] == "none"
    updated = (
        await client.put(
            path,
            json={
                "thinking_levels": ["quick", "quick", "detailed"],
                "thinking_depth": "quick",
            },
        )
    ).json()
    assert updated["thinking_levels"] == ["quick", "detailed"]
    assert updated["default_params"]["temperature"] == 0.9
    assert (await client.get(URL)).json()["data"][0] == updated
    legacy = (await client.put(path, json={"default_params": params})).json()
    assert legacy["thinking_depth"] == "quick"
    assert legacy["thinking_levels"] == ["quick", "detailed"]
    disabled = (await client.put(path, json={"thinking_levels": []})).json()
    assert disabled["thinking_depth"] is None and disabled["thinking_levels"] == []
    restored = (await client.put(path, json={"thinking_levels": None})).json()
    assert restored["default_params"] == params
    assert restored["thinking_levels"] == preview.json()["levels"]
    await client.put(path, json={"thinking_levels": ["quick"], "thinking_depth": "quick"})
    switched = (await client.put(path, json={"base_url": "https://proxy.example"})).json()
    assert switched["thinking_levels"] == [] and switched["thinking_depth"] is None
    assert switched["default_params"] == params


@pytest.mark.asyncio
async def test_discovery_matches_exact_model_without_mutating_settings(client, monkeypatch):
    config = (await client.post(URL, json=CUSTOM)).json()
    assert config["thinking_levels"] == []
    calls = []

    def lookup(request):
        assert request.method == "GET"
        assert request.headers["Authorization"] == "Bearer only-for-test"
        calls.append(request.url.raw_path)
        if request.url.path.endswith("/models"):
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "other", "reasoning_efforts": ["wrong"]},
                        {
                            "id": "gateway/chat",
                            "capabilities": {"reasoning": {"efforts": ["a", "b"]}},
                        },
                    ]
                },
            )
        return httpx.Response(404)

    mock_upstream(monkeypatch, lookup)
    path = f"{URL}/{config['id']}"
    assert (await client.get(f"{path}/thinking-levels")).json() == {"levels": ["a", "b"]}
    assert calls == [b"/v1/models/gateway%2Fchat", b"/v1/models"]
    assert (await client.get(path)).json()["thinking_levels"] == []


def test_explicit_metadata_and_unsupported_models():
    assert metadata_levels({"reasoning": True}) is None
    assert metadata_levels({"thinking": False}) == []
    assert metadata_levels({"reasoning_effort": {"enum": ["a", "b"]}}) == ["a", "b"]
    assert metadata_levels(
        {
            "capabilities": {
                "effort": {"high": {"supported": True}, "max": {"supported": False}},
                "thinking": {"types": {"disabled": {"supported": True}}},
            }
        }
    ) == ["none", "high"]


@pytest.mark.asyncio
async def test_discovery_failure_is_sanitized_and_keeps_default(client, monkeypatch):
    config = (
        await client.post(
            URL,
            json={
                **CUSTOM,
                "thinking_levels": ["quick"],
                "thinking_depth": "quick",
            },
        )
    ).json()
    mock_upstream(monkeypatch, lambda _: httpx.Response(401, text=CUSTOM["api_key"]))
    path = f"{URL}/{config['id']}"
    response = await client.get(f"{path}/thinking-levels")
    assert response.status_code == 400 and CUSTOM["api_key"] not in response.text
    assert (await client.get(path)).json()["thinking_depth"] == "quick"


@pytest.mark.asyncio
async def test_connection_uses_saved_effort_and_ignores_unknown_endpoints(client, monkeypatch):
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "OK"}, "finish_reason": "stop"}],
            },
        )

    mock_upstream(monkeypatch, handler)
    for settings in ({"thinking_levels": ["quick", "deep"], "thinking_depth": "quick"}, {}):
        config = (await client.post(URL, json={**CUSTOM, **settings})).json()
        assert (await client.post(f"{URL}/{config['id']}/test")).json()["success"]
    assert seen[0]["reasoning_effort"] == "quick"
    assert "reasoning_effort" not in seen[1]


@pytest.mark.asyncio
async def test_concurrent_overrides_do_not_change_cached_provider(client, monkeypatch):
    config = (
        await client.post(
            URL,
            json={
                **CUSTOM,
                "thinking_levels": ["fast", "deep", "standard"],
                "thinking_depth": "standard",
            },
        )
    ).json()
    project = (await client.post("/api/v1/projects", json={"name": "test"})).json()
    path = f"/api/v1/projects/{project['id']}/discussions"
    ids = [(await client.post(path, json={})).json()["id"] for _ in range(2)]
    seen = []

    async def upstream(request):
        await asyncio.sleep(0)
        payload = json.loads(request.content)
        assert request.url.host == "gateway.example"
        assert not any(k.startswith("_thinking") for k in payload)
        seen.append((payload["stream"], payload["reasoning_effort"]))
        if payload["stream"]:
            return httpx.Response(
                200,
                text=(
                    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'
                    "data: [DONE]\n\n"
                ),
            )
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
            },
        )

    mock_upstream(monkeypatch, upstream)
    data = {"llm_config_id": config["id"], "content": "test"}
    first = f"{path}/{ids[0]}/messages"
    second = f"{path}/{ids[1]}/messages/stream"
    regular, stream = await asyncio.gather(
        client.post(first, json=data, headers={"X-Thinking-Depth": "fast"}),
        client.post(second, json=data, headers={"X-Thinking-Depth": "deep"}),
    )
    assert regular.status_code == 200 and '"type": "done"' in stream.text
    assert sorted(seen) == [(False, "fast"), (True, "deep")]
    assert request_depth.get() is None
    assert (await client.post(first, json=data)).status_code == 200
    assert seen[-1] == (False, "standard")
    for bad in ("unknown", "invalid level"):
        denied = await client.post(first, json=data, headers={"X-Thinking-Depth": bad})
        assert denied.status_code == 400
    assert len(seen) == 3
    llm_orchestrator.invalidate(config["id"])
