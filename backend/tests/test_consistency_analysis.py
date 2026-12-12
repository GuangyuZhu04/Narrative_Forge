import asyncio
import json
import os

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

os.environ["DEBUG"] = "false"

from app.db.session import get_db  # noqa: E402
from app.llm.json_mode import DEEPSEEK_JSON_OBJECT_RESPONSE_FORMAT  # noqa: E402
from app.main import app  # noqa: E402
from app.models.base import Base  # noqa: E402
import app.services.consistency_service as consistency_module  # noqa: E402


@pytest_asyncio.fixture
async def client():
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    session_factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False
    )

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as test_client:
        yield test_client

    app.dependency_overrides.pop(get_db, None)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.parametrize("enabled", [True, False])
async def test_repeated_evidence_is_warmed_once_and_failures_stay_isolated(client, monkeypatch, enabled):
    project, chapter = await _create_project_with_outline_chapter(client)
    model = (await client.post("/api/v1/llm-configs", json={
        "provider": "deepseek", "model_name": "deepseek-flash", "api_key": "local-only",
        "base_url": "https://api.deepseek.com", "default_params": {"prompt_cache_enabled": enabled},
    })).json()
    text = "门口留下了第二把钥匙。" * 200
    await client.put(f"/api/v1/projects/{project}/chapters/{chapter}", json={"content": text})
    calls = []
    first_completed = False

    async def analyze(config_id, messages, **kwargs):
        nonlocal first_completed
        calls.append((messages, first_completed))
        first = len(calls) == 1
        await asyncio.sleep(0)
        if first:
            first_completed = True
            raise RuntimeError("one dimension failed")
        return '{"issues":[],"suggestions":[],"score":100}'

    monkeypatch.setattr(consistency_module.llm_orchestrator, "chat", analyze)
    response = await client.post(f"/api/v1/projects/{project}/analysis/consistency", json={
        "chapter_id": chapter, "llm_config_id": model["id"],
    })
    assert response.status_code == 200
    dimensions = consistency_module.DEFAULT_CONSISTENCY_DIMENSIONS
    assert list(response.json()) == dimensions
    assert [r["status"] for r in response.json().values()] == ["failed"] + ["completed"] * 3
    assert len(calls) == 4
    assert [ready for _, ready in calls] == [False, enabled, enabled, enabled]
    for dimension, (messages, _) in zip(dimensions, calls):
        assert messages[:2] == calls[0][0][:2]
        assert all(m["_cache_stable"] for m in messages[:2])
        assert messages[1]["content"].count(text) == 1
        assert dimension in messages[-1]["content"] and text not in messages[-1]["content"]


async def _create_project_with_outline_chapter(
    client: AsyncClient,
    project_name: str = "consistency project",
) -> tuple[str, str]:
    project_response = await client.post(
        "/api/v1/projects",
        json={"name": project_name},
    )
    assert project_response.status_code == 201
    project_id = project_response.json()["id"]

    outline_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines",
        json={"title": "主线大纲", "description": "主线大纲说明"},
    )
    assert outline_response.status_code == 201
    outline_id = outline_response.json()["id"]

    volume_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "node_type": "VOLUME",
            "title": "第一卷",
            "summary": "第一卷摘要",
        },
    )
    assert volume_response.status_code == 201
    volume_id = volume_response.json()["id"]

    node_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "parent_id": volume_id,
            "node_type": "CHAPTER",
            "title": "大纲章节标题",
            "summary": "大纲章节摘要",
        },
    )
    assert node_response.status_code == 201
    node_id = node_response.json()["id"]

    chapter_response = await client.post(
        f"/api/v1/projects/{project_id}/chapters",
        json={
            "outline_node_id": node_id,
            "title": "章节记录标题",
            "summary": "章节记录摘要",
            "content": "当前章节正文内容。",
            "sort_order": 1,
        },
    )
    assert chapter_response.status_code == 201
    chapter_id = chapter_response.json()["id"]
    return project_id, chapter_id


async def _create_project_with_neighbor_chapters(
    client: AsyncClient,
) -> tuple[str, str]:
    project_response = await client.post(
        "/api/v1/projects",
        json={"name": "continuity neighbor project"},
    )
    assert project_response.status_code == 201
    project_id = project_response.json()["id"]

    outline_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines",
        json={"title": "跨卷大纲", "description": "用于测试前后章节"},
    )
    assert outline_response.status_code == 201
    outline_id = outline_response.json()["id"]

    first_volume_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "node_type": "VOLUME",
            "title": "第一卷",
            "summary": "第一卷摘要",
            "sort_order": 0,
        },
    )
    assert first_volume_response.status_code == 201
    first_volume_id = first_volume_response.json()["id"]

    second_volume_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "node_type": "VOLUME",
            "title": "第二卷",
            "summary": "第二卷摘要",
            "sort_order": 1,
        },
    )
    assert second_volume_response.status_code == 201
    second_volume_id = second_volume_response.json()["id"]

    previous_node_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "parent_id": first_volume_id,
            "node_type": "CHAPTER",
            "title": "上一章",
            "summary": "上一章摘要",
            "sort_order": 0,
        },
    )
    assert previous_node_response.status_code == 201
    previous_node_id = previous_node_response.json()["id"]

    current_node_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "parent_id": first_volume_id,
            "node_type": "CHAPTER",
            "title": "当前章",
            "summary": "当前章摘要",
            "sort_order": 1,
        },
    )
    assert current_node_response.status_code == 201
    current_node_id = current_node_response.json()["id"]

    next_node_response = await client.post(
        f"/api/v1/projects/{project_id}/outlines/nodes",
        json={
            "outline_id": outline_id,
            "parent_id": second_volume_id,
            "node_type": "CHAPTER",
            "title": "下一章",
            "summary": "下一章摘要",
            "sort_order": 0,
        },
    )
    assert next_node_response.status_code == 201
    next_node_id = next_node_response.json()["id"]

    previous_chapter_response = await client.post(
        f"/api/v1/projects/{project_id}/chapters",
        json={
            "outline_node_id": previous_node_id,
            "title": "上一章记录",
            "content": "上一章正文：主角在雨夜收到密信。",
            "sort_order": 0,
        },
    )
    assert previous_chapter_response.status_code == 201

    current_chapter_response = await client.post(
        f"/api/v1/projects/{project_id}/chapters",
        json={
            "outline_node_id": current_node_id,
            "title": "当前章记录",
            "content": "当前章正文：主角决定启程寻找真相。",
            "sort_order": 1,
        },
    )
    assert current_chapter_response.status_code == 201

    next_chapter_response = await client.post(
        f"/api/v1/projects/{project_id}/chapters",
        json={
            "outline_node_id": next_node_id,
            "title": "下一章记录",
            "content": "下一章正文：主角抵达边城并遇见旧友。",
            "sort_order": 2,
        },
    )
    assert next_chapter_response.status_code == 201

    return project_id, current_chapter_response.json()["id"]


@pytest.mark.anyio
async def test_consistency_analysis_uses_outline_chapter_info(client, monkeypatch):
    project_id, chapter_id = await _create_project_with_outline_chapter(client)
    captured_messages = []
    captured_kwargs = []

    async def fake_chat(config_id, messages, **kwargs):
        captured_messages.append(messages)
        captured_kwargs.append(kwargs)
        return json.dumps({"issues": [], "suggestions": ["保持本章演绎方向。"], "score": 91})

    monkeypatch.setattr(consistency_module.llm_orchestrator, "chat", fake_chat)

    analyze_response = await client.post(
        f"/api/v1/projects/{project_id}/analysis/consistency",
        json={
            "llm_config_id": "test-config",
            "chapter_id": chapter_id,
            "dimensions": ["plot"],
        },
    )

    assert analyze_response.status_code == 200
    assert captured_messages
    assert (
        captured_kwargs[0]["response_format"] == DEEPSEEK_JSON_OBJECT_RESPONSE_FORMAT
    )
    user_prompt = "\n".join(item["content"] for item in captured_messages[0][1:])
    assert "大纲章节标题" in user_prompt
    assert "大纲章节摘要" in user_prompt
    assert "章节记录标题" not in user_prompt
    assert "章节记录摘要" not in user_prompt

    reports_response = await client.get(
        f"/api/v1/projects/{project_id}/analysis/reports"
    )
    assert reports_response.status_code == 200
    reports = reports_response.json()["data"]
    assert reports[0]["chapter_id"] == chapter_id
    assert reports[0]["chapter_title"] == "大纲章节标题"
    assert reports[0]["suggestions"] == ["保持本章演绎方向。"]


@pytest.mark.anyio
async def test_plot_continuity_includes_previous_and_next_chapter_content(
    client, monkeypatch
):
    project_id, chapter_id = await _create_project_with_neighbor_chapters(client)
    captured_messages = []
    captured_kwargs = []

    async def fake_chat(config_id, messages, **kwargs):
        captured_messages.append(messages)
        captured_kwargs.append(kwargs)
        return json.dumps({"issues": [], "suggestions": [], "score": 90})

    monkeypatch.setattr(consistency_module.llm_orchestrator, "chat", fake_chat)

    analyze_response = await client.post(
        f"/api/v1/projects/{project_id}/analysis/consistency",
        json={
            "llm_config_id": "test-config",
            "chapter_id": chapter_id,
            "dimensions": ["plot_continuity"],
        },
    )

    assert analyze_response.status_code == 200
    assert captured_messages
    assert (
        captured_kwargs[0]["response_format"] == DEEPSEEK_JSON_OBJECT_RESPONSE_FORMAT
    )
    user_prompt = "\n".join(item["content"] for item in captured_messages[0][1:])
    assert "上一章正文：主角在雨夜收到密信。" in user_prompt
    assert "当前章正文：主角决定启程寻找真相。" in user_prompt
    assert "下一章正文：主角抵达边城并遇见旧友。" in user_prompt


@pytest.mark.anyio
async def test_consistency_chapter_options_hide_deleted_outline_nodes(
    client, monkeypatch
):
    project_id, chapter_id = await _create_project_with_outline_chapter(client)

    async def fake_chat(config_id, messages, **kwargs):
        return json.dumps({"issues": [], "suggestions": [], "score": 90})

    monkeypatch.setattr(consistency_module.llm_orchestrator, "chat", fake_chat)

    chapter_list_response = await client.get(
        f"/api/v1/projects/{project_id}/chapters"
    )
    assert chapter_list_response.status_code == 200
    stored_title = chapter_list_response.json()["data"][0]["title"]

    options_response = await client.get(
        f"/api/v1/projects/{project_id}/analysis/chapters"
    )
    assert options_response.status_code == 200
    options = options_response.json()["data"]
    assert len(options) == 1
    assert options[0]["id"] == chapter_id
    assert options[0]["title"] != stored_title
    outline_node_id = options[0]["outline_node_id"]

    analyze_response = await client.post(
        f"/api/v1/projects/{project_id}/analysis/consistency",
        json={
            "llm_config_id": "test-config",
            "chapter_id": chapter_id,
            "dimensions": ["plot_consistency"],
        },
    )
    assert analyze_response.status_code == 200

    delete_response = await client.delete(
        f"/api/v1/projects/{project_id}/outlines/nodes/{outline_node_id}"
    )
    assert delete_response.status_code == 204

    options_after_delete = await client.get(
        f"/api/v1/projects/{project_id}/analysis/chapters"
    )
    assert options_after_delete.status_code == 200
    assert options_after_delete.json()["data"] == []

    reports_after_delete = await client.get(
        f"/api/v1/projects/{project_id}/analysis/reports"
    )
    assert reports_after_delete.status_code == 200
    assert reports_after_delete.json()["data"] == []

    stale_analyze_response = await client.post(
        f"/api/v1/projects/{project_id}/analysis/consistency",
        json={
            "llm_config_id": "test-config",
            "chapter_id": chapter_id,
            "dimensions": ["plot_consistency"],
        },
    )
    assert stale_analyze_response.status_code == 404


@pytest.mark.anyio
async def test_consistency_reports_only_show_latest_result(client, monkeypatch):
    project_id, chapter_id = await _create_project_with_outline_chapter(client)
    call_count = 0

    async def fake_chat(config_id, messages, **kwargs):
        nonlocal call_count
        call_count += 1
        return json.dumps(
            {
                "issues": [],
                "suggestions": [f"第 {call_count} 次分析建议"],
                "score": 80 + call_count,
            }
        )

    monkeypatch.setattr(consistency_module.llm_orchestrator, "chat", fake_chat)

    for _ in range(2):
        response = await client.post(
            f"/api/v1/projects/{project_id}/analysis/consistency",
            json={
                "llm_config_id": "test-config",
                "chapter_id": chapter_id,
                "dimensions": ["plot_consistency"],
            },
        )
        assert response.status_code == 200

    reports_response = await client.get(
        f"/api/v1/projects/{project_id}/analysis/reports",
        params={"chapter_id": chapter_id},
    )

    assert reports_response.status_code == 200
    reports = reports_response.json()["data"]
    assert len(reports) == 1
    assert reports[0]["analysis_type"] == "plot_consistency"
    assert reports[0]["score"] == 82
    assert reports[0]["suggestions"] == ["第 2 次分析建议"]


@pytest.mark.anyio
async def test_consistency_analysis_rejects_chapter_from_other_project(client):
    project_one_response = await client.post(
        "/api/v1/projects",
        json={"name": "project one"},
    )
    assert project_one_response.status_code == 201
    project_one_id = project_one_response.json()["id"]

    _, other_chapter_id = await _create_project_with_outline_chapter(
        client, "project two"
    )

    response = await client.post(
        f"/api/v1/projects/{project_one_id}/analysis/consistency",
        json={
            "llm_config_id": "test-config",
            "chapter_id": other_chapter_id,
            "dimensions": ["plot"],
        },
    )

    assert response.status_code == 404


@pytest.mark.anyio
async def test_stream_consistency_analysis_uses_outline_and_character_info(
    client, monkeypatch
):
    project_id, chapter_id = await _create_project_with_outline_chapter(client)
    character_response = await client.post(
        f"/api/v1/projects/{project_id}/characters",
        json={"name": "林远", "biography": "少年时曾失去师门。"},
    )
    assert character_response.status_code == 201
    captured = {}

    async def fake_stream_chat(config_id, messages, **kwargs):
        captured["messages"] = messages
        yield json.dumps({"issues": [], "suggestions": [], "score": 90})

    monkeypatch.setattr(
        consistency_module.llm_orchestrator, "stream_chat", fake_stream_chat
    )

    response = await client.post(
        f"/api/v1/projects/{project_id}/analysis/consistency/stream",
        json={
            "llm_config_id": "test-config",
            "chapter_id": chapter_id,
            "dimensions": ["character"],
        },
    )

    assert response.status_code == 200
    assert "event: chunk" in response.text
    user_prompt = "\n".join(item["content"] for item in captured["messages"][1:])
    assert "大纲章节标题" in user_prompt
    assert "大纲章节摘要" in user_prompt
    assert "林远" in user_prompt
    assert "少年时曾失去师门" in user_prompt
    assert "event: done" in response.text
    reports = (await client.get(f"/api/v1/projects/{project_id}/analysis/reports")).json()['data']
    assert reports[0]['analysis_context']['reference_chapters'] == []


async def _reference_fixture(client, monkeypatch):
    project_id, chapter_id = await _create_project_with_neighbor_chapters(client)
    base = f'/api/v1/projects/{project_id}'
    chapters = (await client.get(f'{base}/chapters')).json()['data']
    previous = next(item for item in chapters if item['title'] == '上一章记录')
    following = next(item for item in chapters if item['title'] == '下一章记录')

    async def fake_write(*args, **kwargs):
        return '生成后的当前章正文。'

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', fake_write)
    response = await client.post(f'{base}/chapters/{chapter_id}/novel-write', json={
        'llm_config_id': 'test-config', 'prerequisite_chapter_ids': [previous['id']],
    })
    assert response.status_code == 200
    return base, chapter_id, previous, following


@pytest.mark.anyio
async def test_analysis_inherits_generation_references_and_snapshots_extra_chapters(client, monkeypatch):
    base, chapter_id, previous, following = await _reference_fixture(client, monkeypatch)
    loaded = (await client.get(f'{base}/analysis/chapters/{chapter_id}/context')).json()
    generation = loaded['generation_context']
    assert generation['prerequisite_chapters'][0]['id'] == previous['id']
    assert generation['prerequisite_chapters'][0]['title'] == '上一章'
    assert loaded['reference_chapter_ids'] == [previous['id']]
    assert next(item for item in loaded['reference_chapters'] if item['id'] == following['id'])['position'] == '后文'
    assert not loaded['unavailable_generation_chapters']

    prompts = []

    async def fake_analysis(config_id, messages, **kwargs):
        prompts.append(messages[1]['content'])
        return json.dumps({'issues': [], 'suggestions': [], 'score': 95})

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', fake_analysis)
    # Omitted IDs inherit the saved generation selection in every analysis dimension.
    response = await client.post(f'{base}/analysis/consistency', json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config',
    })
    assert response.status_code == 200
    assert len(prompts) == 4
    for prompt in prompts:
        assert '## 本次选择的参考章节' in prompt
        assert '上一章正文：主角在雨夜收到密信。' in prompt

    # Analyze the latest saved references while preserving the historical generation titles.
    await client.put(f"{base}/outlines/nodes/{previous['outline_node_id']}", json={'title': '重新命名的前章'})
    await client.put(f"{base}/chapters/{following['id']}", json={'content': '后续补充证据：信物已归还。'})
    response = await client.post(f'{base}/analysis/consistency', json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config',
        'reference_chapter_ids': [following['id'], previous['id'], following['id']],
    })
    assert response.status_code == 200
    for prompt in prompts[-4:]:
        evidence = prompt.split('## 本次选择的参考章节', 1)[1]
        assert '后续补充证据：信物已归还。' in evidence
        assert evidence.count('后续补充证据：信物已归还。') == 1
        assert '后文仅用于反向核对' in evidence
    reports = (await client.get(f'{base}/analysis/reports', params={'chapter_id': chapter_id})).json()['data']
    assert len(reports) == 4
    for report in reports:
        automatic_ids = [item['id'] for item in report['analysis_context']['automatic_chapters']]
        if report['analysis_type'] == 'plot_continuity':
            assert automatic_ids == [previous['id'], following['id']]
        elif report['analysis_type'] == 'plot_consistency':
            assert automatic_ids == []
        else:
            assert automatic_ids == [previous['id']]
    snapshot = reports[0]['analysis_context']
    assert snapshot['generation_context'] == generation
    assert [item['id'] for item in snapshot['reference_chapters']] == [previous['id'], following['id']]
    assert [item['origin'] for item in snapshot['reference_chapters']] == ['generation', 'additional']
    assert snapshot['reference_chapters'][0]['title'] == '重新命名的前章'
    assert snapshot['target_chapter']['id'] == chapter_id
    assert snapshot['automatic_chapters']
    await client.put(f"{base}/outlines/nodes/{previous['outline_node_id']}", json={'title': '再次改名'})
    await client.delete(f"{base}/chapters/{following['id']}")
    persisted = (await client.get(f"{base}/analysis/reports/{reports[0]['id']}")).json()
    assert persisted['analysis_context'] == snapshot
    assert (await client.get(f'{base}/chapters/{chapter_id}')).json()['generation_context'] == generation


@pytest.mark.anyio
@pytest.mark.parametrize('stream', [False, True])
async def test_clear_selection_and_deleted_generation_reference(client, monkeypatch, stream):
    base, chapter_id, previous, following = await _reference_fixture(client, monkeypatch)
    captured = []

    async def fake_chat(config_id, messages, **kwargs):
        captured.append(messages[1]['content'])
        return json.dumps({'issues': [], 'suggestions': [], 'score': 90})

    async def fake_stream(config_id, messages, **kwargs):
        yield await fake_chat(config_id, messages, **kwargs)

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', fake_chat)
    monkeypatch.setattr(consistency_module.llm_orchestrator, 'stream_chat', fake_stream)
    endpoint = f"{base}/analysis/consistency" + ('/stream' if stream else '')
    response = await client.post(endpoint, json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config',
        'dimensions': ['plot_continuity'], 'reference_chapter_ids': [],
    })
    assert response.status_code == 200
    assert '## 本次选择的参考章节' not in captured[0]
    reports = (await client.get(f'{base}/analysis/reports')).json()['data']
    assert reports[0]['analysis_context']['reference_chapters'] == []
    assert reports[0]['analysis_context']['generation_context']['prerequisite_chapters'][0]['id'] == previous['id']
    await client.delete(f"{base}/chapters/{previous['id']}")
    context = (await client.get(f'{base}/analysis/chapters/{chapter_id}/context')).json()
    assert context['reference_chapter_ids'] == []
    assert context['unavailable_generation_chapters'][0]['title'] == '上一章'
    response = await client.post(endpoint, json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config', 'dimensions': ['plot_continuity'],
        'reference_chapter_ids': [following['id']],
    })
    assert response.status_code == 200
    if stream:
        assert 'event: done' in response.text
    report = (await client.get(f'{base}/analysis/reports')).json()['data'][0]
    assert report['analysis_context']['unavailable_generation_chapters'][0]['id'] == previous['id']
    assert report['analysis_context']['reference_chapters'][0]['id'] == following['id']


@pytest.mark.anyio
@pytest.mark.parametrize('stream', [False, True])
@pytest.mark.parametrize('invalid', ['current', 'missing', 'foreign', 'blank', 'too_many'])
async def test_reference_validation_happens_before_analysis(client, monkeypatch, stream, invalid):
    base, chapter_id, previous, following = await _reference_fixture(client, monkeypatch)
    ids = [chapter_id] if invalid == 'current' else ['missing']
    if invalid == 'foreign':
        other_project, foreign_id = await _create_project_with_outline_chapter(client, '另一作品')
        ids = [foreign_id]
    elif invalid == 'blank':
        await client.put(f"{base}/chapters/{following['id']}", json={'content': '  '})
        ids = [following['id']]
    elif invalid == 'too_many':
        ids = [previous['id']] * 51
    calls = []

    async def forbidden(*args, **kwargs):
        calls.append(True)
        raise AssertionError('Invalid references must not call the model')

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', forbidden)
    monkeypatch.setattr(consistency_module.llm_orchestrator, 'stream_chat', forbidden)
    response = await client.post(f'{base}/analysis/consistency' + ('/stream' if stream else ''), json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config', 'reference_chapter_ids': ids,
    })
    assert response.status_code == (422 if invalid == 'too_many' else 400)
    assert not calls
    assert (await client.get(f'{base}/analysis/reports')).json()['data'] == []


@pytest.mark.anyio
async def test_legacy_generation_record_stays_unknown_and_empty_generation_is_distinct(client, monkeypatch):
    project_id, chapter_id = await _create_project_with_neighbor_chapters(client)
    base = f'/api/v1/projects/{project_id}'
    context = (await client.get(f'{base}/analysis/chapters/{chapter_id}/context')).json()
    assert context['generation_context'] is None
    assert context['reference_chapter_ids'] == []

    async def fake_write(*args, **kwargs):
        return '新正文'

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', fake_write)
    await client.post(f'{base}/chapters/{chapter_id}/novel-write', json={'llm_config_id': 'test-config'})
    record = (await client.get(f'{base}/chapters/{chapter_id}')).json()['generation_context']
    assert record['prerequisite_chapters'] == []
    assert record['generated_at']


def test_long_analysis_references_keep_every_selected_chapter():
    from types import SimpleNamespace
    service = consistency_module.consistency_service
    options = [{'id': str(i), 'title': f'章节{i}', 'summary': '', 'position': '前文'} for i in range(50)]
    chapters = {str(i): SimpleNamespace(content=f'开头事实{i}' + '字' * 10000 + f'结尾事实{i}') for i in range(50)}
    prompt = service._format_reference_context(options, chapters)
    assert prompt.count('[中间正文已省略]') == 50
    assert len(prompt) < 35000
    for i in range(50):
        assert f'开头事实{i}' in prompt
        assert f'结尾事实{i}' in prompt


@pytest.mark.anyio
async def test_reference_metadata_migration_preserves_existing_chapters_and_reports():
    from sqlalchemy import text
    from app.main import ensure_runtime_schema
    from app.models.chapter import Chapter
    from app.models.project import Project
    from app.models.analysis import AnalysisReport
    engine = create_async_engine('sqlite+aiosqlite:///:memory:')
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as db:
            project = Project(name='旧数据迁移')
            db.add(project)
            await db.flush()
            chapter = Chapter(project_id=project.id, title='旧章节', content='正文必须保留')
            db.add(chapter)
            await db.flush()
            db.add(AnalysisReport(project_id=project.id, chapter_id=chapter.id,
                                  analysis_type='plot_consistency', score=91, issues=[], suggestions=[]))
            await db.commit()
        async with engine.begin() as conn:
            await conn.execute(text('ALTER TABLE chapters DROP COLUMN generation_context'))
            await conn.execute(text('ALTER TABLE analysis_reports DROP COLUMN analysis_context'))
            await ensure_runtime_schema(conn)
            await ensure_runtime_schema(conn)
            content, generation = (await conn.execute(text('SELECT content, generation_context FROM chapters'))).one()
            score, context = (await conn.execute(text('SELECT score, analysis_context FROM analysis_reports'))).one()
            assert content == '正文必须保留'
            assert generation is None
            assert score == 91
            assert context is None
    finally:
        await engine.dispose()


@pytest.mark.anyio
@pytest.mark.parametrize('interrupted', [False, True])
async def test_failed_analysis_stream_preserves_previous_report_and_scope(client, monkeypatch, interrupted):
    base, chapter_id, previous, following = await _reference_fixture(client, monkeypatch)

    async def fake_analysis(*args, **kwargs):
        return json.dumps({'issues': [], 'suggestions': [], 'score': 90})

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', fake_analysis)
    response = await client.post(f'{base}/analysis/consistency', json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config', 'dimensions': ['plot_continuity'],
    })
    assert response.status_code == 200
    before = (await client.get(f'{base}/analysis/reports')).json()['data']

    async def failed_stream(*args, **kwargs):
        yield '{"issues": ['
        if interrupted:
            raise RuntimeError('simulated interruption')

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'stream_chat', failed_stream)
    response = await client.post(f'{base}/analysis/consistency/stream', json={
        'chapter_id': chapter_id, 'llm_config_id': 'test-config', 'dimensions': ['plot_continuity'],
        'reference_chapter_ids': [following['id']],
    })
    assert 'event: error' in response.text
    assert 'event: done' not in response.text
    assert (await client.get(f'{base}/analysis/reports')).json()['data'] == before


@pytest.mark.anyio
@pytest.mark.parametrize('dimension', [
    'character_personality', 'plot_consistency', 'plot_continuity', 'content_consistency',
])
@pytest.mark.parametrize('stream', [False, True])
async def test_editable_consistency_prompts_reach_model_with_reference_rules(client, monkeypatch, dimension, stream):
    from app.llm.prompts.consistency import CONSISTENCY_REVIEW_RULES, CONSISTENCY_SYSTEM_PROMPTS
    from app.services.system_prompt_service import CONSISTENCY_ANALYSIS_SYSTEM_KEYS
    base, chapter_id, previous, following = await _reference_fixture(client, monkeypatch)
    key = CONSISTENCY_ANALYSIS_SYSTEM_KEYS[dimension]
    settings = {item['key']: item for item in (await client.get('/api/v1/system-settings/prompts')).json()['data']}
    assert settings[key]['category'] == '一致性分析'
    assert settings[key]['default_value'] == CONSISTENCY_SYSTEM_PROMPTS[dimension]
    assert '生成参考记录只说明历史选择' in settings[key]['default_value']
    captured = []

    async def fake_chat(config_id, messages, **kwargs):
        captured.append(messages)
        return json.dumps({'issues': [], 'suggestions': [], 'score': 90})

    async def fake_stream(config_id, messages, **kwargs):
        yield await fake_chat(config_id, messages, **kwargs)

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', fake_chat)
    monkeypatch.setattr(consistency_module.llm_orchestrator, 'stream_chat', fake_stream)
    endpoint = f'{base}/analysis/consistency' + ('/stream' if stream else '')
    for marker in ('自定义审校重点一', '更新后的审校重点二', None):
        if marker:
            changed = await client.put(f'/api/v1/system-settings/prompts/{key}', json={'value': marker})
            assert changed.json()['value'] == marker
        else:
            await client.post(f'/api/v1/system-settings/prompts/{key}/reset')
        response = await client.post(endpoint, json={
            'chapter_id': chapter_id, 'llm_config_id': 'test-config',
            'dimensions': [dimension], 'reference_chapter_ids': [previous['id'], following['id']],
        })
        assert response.status_code == 200
        if stream:
            assert 'event: done' in response.text
        system, user = [item['content'] for item in captured[-1][:2]]
        assert system.count(CONSISTENCY_REVIEW_RULES) == 1
        assert '后文仅用于反向核对' in system
        if marker:
            assert marker in system
            assert '【程序保留的输出契约】' in system
            assert f'type 为 {dimension}' in system
        else:
            expected = CONSISTENCY_SYSTEM_PROMPTS[dimension]
            assert system.startswith(CONSISTENCY_REVIEW_RULES)
            assert captured[-1][1]['_cache_stable'] is True
            assert captured[-1][-1]['content'].startswith(expected.removeprefix(CONSISTENCY_REVIEW_RULES).strip())
            assert '_cache_stable' not in captured[-1][-1]
        assert '来源：生成时选中的前置章节' in user
        assert '来源：本次追加参考' in user
        assert '生成参考记录（仅说明来源，不作为正文证据）' in user
        assert '历史标题不能用于还原生成时的原文' in user


@pytest.mark.anyio
@pytest.mark.parametrize('stream', [False, True])
async def test_latest_deepseek_flash_writer_and_analysis_use_real_adapter(client, monkeypatch, stream):
    import httpx
    from app.core.security import encrypt_api_key
    from app.llm.providers.deepseek import DeepSeekProvider
    from app.llm.providers import deepseek as provider_module

    project_id, chapter_id = await _create_project_with_neighbor_chapters(client)
    base = f'/api/v1/projects/{project_id}'
    chapters = (await client.get(f'{base}/chapters')).json()['data']
    previous = next(item for item in chapters if item['title'] == '上一章记录')
    captured = []
    generated = '新版 Flash 生成的章节正文。'

    def handler(request):
        assert str(request.url) == 'https://api.deepseek.com/responses'
        payload = json.loads(request.content)
        captured.append(payload)
        assert payload['model'] == 'deepseek-flash'
        assert 'instructions' in payload and 'input' in payload
        is_analysis = '一致性审校共用规则' in payload['instructions']
        body = json.dumps({'issues': [], 'suggestions': [], 'score': 94}) if is_analysis else generated
        response = {
            'id': 'mock-flash-response', 'model': 'deepseek-flash', 'status': 'completed',
            'output': [{'type': 'message', 'role': 'assistant',
                        'content': [{'type': 'output_text', 'text': body}]}],
            'usage': {'input_tokens': 30, 'output_tokens': 10},
        }
        if payload['stream']:
            events = [
                {'event': 'response.reasoning_text.delta', 'delta': '思考内容不应写入正文'},
                {'event': 'response.output_text.delta', 'delta': body},
                {'event': 'response.completed', 'response': response},
            ]
            return httpx.Response(200, headers={'Content-Type': 'text/event-stream'},
                                  content='\n\n'.join('data: ' + json.dumps(event) for event in events) + '\n\n')
        return httpx.Response(200, json=response)

    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(provider_module.httpx, 'AsyncClient', lambda **kwargs: real_client(transport=transport, **kwargs))
    provider = DeepSeekProvider({
        'api_key_encrypted': encrypt_api_key('sk-test'), 'model_name': 'deepseek-flash',
        'base_url': 'https://api.deepseek.com', 'default_params': {},
    })

    async def chat(config_id, messages, **kwargs):
        return await provider.chat_completion(messages, **kwargs)

    async def stream_chat(config_id, messages, **kwargs):
        async for chunk in provider.stream_completion(messages, **kwargs):
            yield chunk

    monkeypatch.setattr(consistency_module.llm_orchestrator, 'chat', chat)
    monkeypatch.setattr(consistency_module.llm_orchestrator, 'stream_chat', stream_chat)
    endpoint = 'novel-write-stream' if stream else 'novel-write'
    write = await client.post(f'{base}/chapters/{chapter_id}/{endpoint}', json={
        'llm_config_id': 'test-config', 'prerequisite_chapter_ids': [previous['id']],
    })
    assert write.status_code == 200
    assert (await client.get(f'{base}/chapters/{chapter_id}')).json()['content'] == generated
    assert captured[0]['reasoning'] == {'effort': 'max'}
    assert captured[0]['max_output_tokens'] == 16384
    assert '可选前置章节' in json.dumps(captured[0]['input'], ensure_ascii=False)
    analysis = await client.post(f'{base}/analysis/consistency', json={
        'llm_config_id': 'test-config', 'chapter_id': chapter_id,
    })
    assert analysis.status_code == 200
    assert len(captured) == 5
    for payload in captured[1:]:
        assert payload['text']['format'] == {'type': 'json_object'}
        assert 'response_format' not in payload
        assert 'JSON' in payload['instructions']
        assert '来源：生成时选中的前置章节' in json.dumps(payload['input'], ensure_ascii=False)
    reports = (await client.get(f'{base}/analysis/reports')).json()['data']
    assert len(reports) == 4
    assert all(report['status'] == 'completed' and report['score'] == 94 for report in reports)
