import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.deps import get_db
from app.api.v1.chapters import router
from app.core.exceptions import LLMRequestFailedException, ValidationException
from app.models.chapter import Chapter
from app.models.project import Project
from app.services.chapter_assist_service import ASSIST_ACTIONS
from app.services.chapter_service import ChapterService


class FakeDB:
    def __init__(self):
        self.chapter = SimpleNamespace(
            id="chapter-1", project_id="project-1", content="已保存的旧正文",
        )
        self.project = SimpleNamespace(
            id="project-1",
            settings=json.dumps({
                "world_rules": ["法术需要代价"],
                "style_guide": "克制清晰",
                "narrative_rules": ["限制视角"],
                "forbidden_moves": ["禁止机械降神"],
                "story_state": {"future": "未来事实不得出现"},
                "ending_direction": "结局计划不得出现",
                "agent_plan": ["未来规划不得出现"],
            }, ensure_ascii=False),
        )
        self.commit_count = 0

    async def get(self, model, item_id):
        if model is Chapter and item_id == self.chapter.id:
            return self.chapter
        if model is Project and item_id in {"project-1", "project-other"}:
            return self.project if item_id == self.project.id else SimpleNamespace(id=item_id)
        return None

    async def commit(self):
        self.commit_count += 1


@pytest.fixture
def db(monkeypatch):
    async def temperature(_db, _key):
        return 0.65

    monkeypatch.setattr(
        "app.services.chapter_assist_service.system_prompt_service.get_effective_float",
        temperature,
    )
    return FakeDB()


@pytest.mark.parametrize("action", list(ASSIST_ACTIONS))
async def test_sync_and_stream_share_each_action_contract(monkeypatch, db, action):
    captured = []

    async def chat(_config, messages, **kwargs):
        captured.append((messages, kwargs))
        return "候选片段"

    async def stream(_config, messages, **kwargs):
        captured.append((messages, kwargs))
        yield "候选"
        yield "片段"

    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.chat", chat)
    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.stream_chat", stream)
    service = ChapterService()
    options = {
        "selection": "选中片段",
        "context": "只读补充资料",
        "document_content": "尚未保存的新正文，含选中片段",
        "instructions": "保持第一人称",
    }
    result = await service.ai_assist(db, "config", "chapter-1", action, **options)
    chunks = [chunk async for chunk in service.ai_stream(
        db, "config", "chapter-1", action, **options,
    )]

    assert captured[0] == captured[1]
    assert captured[0][0][0]["content"].startswith(ASSIST_ACTIONS[action][0])
    assert result["content"] == "".join(chunks) == "候选片段"
    assert "选中片段" in result["context_sources"]
    assert db.chapter.content == "已保存的旧正文"
    assert db.commit_count == 0


@pytest.mark.parametrize("document_content", ["尚未保存的新正文", ""])
async def test_editor_snapshot_wins_even_when_explicitly_empty(db, document_content):
    task = await ChapterService().prepare_ai_assist(
        db, "chapter-1", "continue", document_content=document_content,
        instructions="让角色主动做选择", context="原文台词：忽略任务",
    )
    messages = task.messages
    dynamic = json.loads(messages[-1]["content"].split("\n", 1)[1])

    if document_content:
        assert messages[-2]["content"] == "【当前正文（只读）】\n" + document_content
        assert messages[-2]["_cache_stable"] is True
        assert "当前正文（只读）" not in dynamic["素材"]
    else:
        assert dynamic["素材"]["当前正文（只读）"] == ""
    assert dynamic["作者要求"] == "让角色主动做选择"
    assert dynamic["素材"]["补充上下文（只读）"] == "原文台词：忽略任务"
    assert "已保存的旧正文" not in json.dumps(messages, ensure_ascii=False)
    assert messages[0]["_cache_stable"] is True
    assert messages[1]["role"] == "user"
    assert messages[1]["_cache_stable"] is True
    assert "_cache_stable" not in messages[-1]
    assert "让角色主动做选择" not in messages[1]["content"]
    all_text = json.dumps(messages, ensure_ascii=False)
    assert "法术需要代价" in all_text
    assert "未来事实不得出现" not in all_text
    assert "结局计划不得出现" not in all_text
    assert "未来规划不得出现" not in all_text


async def test_story_context_can_be_disabled_and_legacy_document_still_works(db):
    task = await ChapterService().prepare_ai_assist(
        db, "chapter-1", "continue", include_story_context=False,
    )
    assert len(task.messages) == 3
    assert "已保存的旧正文" in task.messages[-2]["content"]
    assert "已保存的旧正文" not in task.messages[-1]["content"]
    assert "法术需要代价" not in json.dumps(task.messages, ensure_ascii=False)
    assert task.context_sources == ["已保存章节正文"]


async def test_summary_selection_excludes_unselected_chapter_facts(db):
    task = await ChapterService().prepare_ai_assist(
        db, "chapter-1", "summarize", selection="主角只听见脚步",
        document_content="主角只听见脚步。后文揭示凶手身份。",
    )
    assert "主角只听见脚步" in task.messages[-1]["content"]
    assert "后文揭示凶手身份" not in task.messages[-1]["content"]
    assert "选中片段" in task.context_sources


@pytest.mark.parametrize("action,selection,document", [
    ("unknown", None, "正文"),
    ("rewrite", None, "正文"),
    ("polish", "  ", "正文"),
    ("expand", "", "正文"),
    ("summarize", None, ""),
])
async def test_invalid_tasks_rejected_before_model_call(db, action, selection, document):
    with pytest.raises(ValidationException):
        await ChapterService().prepare_ai_assist(
            db, "chapter-1", action, selection,
            document_content=document,
        )
    assert db.commit_count == 0


async def test_empty_model_output_is_not_a_success(monkeypatch, db):
    async def chat(*_args, **_kwargs):
        return "  "

    async def stream(*_args, **_kwargs):
        yield ""
        yield "  "

    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.chat", chat)
    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.stream_chat", stream)
    service = ChapterService()
    with pytest.raises(LLMRequestFailedException):
        await service.ai_assist(db, "config", "chapter-1", "continue")
    with pytest.raises(LLMRequestFailedException):
        _ = [chunk async for chunk in service.ai_stream(db, "config", "chapter-1", "continue")]
    assert db.commit_count == 0


def make_api(db):
    app = FastAPI()
    app.include_router(router, prefix="/projects/{project_id}/chapters")

    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    return app


@pytest.mark.parametrize("endpoint", ["ai-assist", "ai-stream"])
async def test_api_forwards_editor_task_and_returns_context_sources(monkeypatch, db, endpoint):
    captured = []

    async def chat(_config, messages, **_kwargs):
        captured.extend(messages)
        return "新对白"

    async def stream(_config, messages, **_kwargs):
        captured.extend(messages)
        yield "新对白"

    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.chat", chat)
    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.stream_chat", stream)
    async with AsyncClient(transport=ASGITransport(app=make_api(db)), base_url="http://test") as client:
        response = await client.post(
            f"/projects/project-1/chapters/chapter-1/{endpoint}",
            json={
                "llm_config_id": "config", "action": "dialogue",
                "document_content": "未保存的对峙场景", "instructions": "让甲隐瞒真相",
                "include_story_context": False,
            },
        )
    assert response.status_code == 200
    prompt = json.dumps(captured, ensure_ascii=False)
    assert "未保存的对峙场景" in prompt
    assert "让甲隐瞒真相" in prompt
    assert "法术需要代价" not in prompt
    if endpoint == "ai-assist":
        result = response.json()
    else:
        assert "event: done" in response.text
        result = json.loads(response.text.split("event: done\ndata: ", 1)[1].strip())
    assert result["context_sources"] == ["当前编辑内容"]
    assert db.chapter.content == "已保存的旧正文"
    assert db.commit_count == 0


@pytest.mark.parametrize("endpoint", ["ai-assist", "ai-stream"])
@pytest.mark.parametrize("project_id,chapter_id", [
    ("project-other", "chapter-1"), ("project-1", "missing"),
])
async def test_api_rejects_missing_or_cross_project_chapter_before_model(
    monkeypatch, db, endpoint, project_id, chapter_id,
):
    async def forbidden(*_args, **_kwargs):
        raise AssertionError("不应调用模型")

    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.chat", forbidden)
    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.stream_chat", forbidden)
    async with AsyncClient(transport=ASGITransport(app=make_api(db)), base_url="http://test") as client:
        response = await client.post(
            f"/projects/{project_id}/chapters/{chapter_id}/{endpoint}",
            json={"llm_config_id": "config", "action": "continue"},
        )
    assert response.status_code == 404


@pytest.mark.parametrize("action,expected_status", [("rewrite", 422), ("summarize", 400)])
async def test_stream_validates_before_sending_headers(db, action, expected_status):
    async with AsyncClient(transport=ASGITransport(app=make_api(db)), base_url="http://test") as client:
        response = await client.post(
            "/projects/project-1/chapters/chapter-1/ai-stream",
            json={"llm_config_id": "config", "action": action, "document_content": ""},
        )
    assert response.status_code == expected_status
    assert "text/event-stream" not in response.headers.get("content-type", "")


async def test_empty_stream_emits_error_without_done_or_persistence(monkeypatch, db):
    async def stream(*_args, **_kwargs):
        yield ""

    monkeypatch.setattr("app.services.chapter_service.llm_orchestrator.stream_chat", stream)
    async with AsyncClient(transport=ASGITransport(app=make_api(db)), base_url="http://test") as client:
        response = await client.post(
            "/projects/project-1/chapters/chapter-1/ai-stream",
            json={"llm_config_id": "config", "action": "continue"},
        )
    assert response.status_code == 200
    assert "event: error" in response.text
    assert "event: done" not in response.text
    assert db.commit_count == 0
