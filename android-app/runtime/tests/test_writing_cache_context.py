"""Cache boundaries must survive chapter changes without freezing story facts."""

import json
from copy import deepcopy
from types import SimpleNamespace

import pytest

from app.llm.contracts import LLMResult
from app.llm.agent_messages import agent_cache_key, agent_messages
from app.llm.prompt_cache import template_messages
from app.services.discussion_service import discussion_service
from app.services.chapter_service import chapter_service
from app.services.novel_agent_chat_service import novel_agent_chat_service
from app.services.novel_agent_continue_service import NovelAgentContinueService
from app.services.system_prompt_service import NOVEL_POLISH_USER_TEMPLATE_KEY


def test_write_reuses_project_across_volumes_and_polish_reuses_draft():
    draft = "保留原文中的【一致性分析结果与打磨建议】和 {chapter_content}"
    first = chapter_service.build_novel_write_messages({"volume_context": "一"})
    second = chapter_service.build_novel_write_messages({"volume_context": "二"})
    assert first[:2] == second[:2] and first[2] != second[2]
    assert first[2]["_cache_stable"] and "【章节标题】" not in first[2]["content"]
    first = chapter_service.build_novel_polish_messages(draft, "放慢节奏")
    second = chapter_service.build_novel_polish_messages(draft, "调整对白")
    assert first[:-1] == second[:-1] and first[-1] != second[-1]
    assert draft in first[1]["content"] and first[1]["_cache_stable"]
    assert draft not in first[-1]["content"]
    custom = chapter_service.build_novel_polish_messages(
        draft, "建议", {NOVEL_POLISH_USER_TEMPLATE_KEY: "{polish_suggestions}→{chapter_content}"}
    )
    assert custom[1:] == [{"role": "user", "content": "建议→" + draft}]


def test_agent_can_extend_outline_prefix_across_stages_without_reusing_task():
    outline = {"title": "雨夜", "items": ["a", "b"]}
    people = [{"name": "阿澄"}]
    first = agent_messages("characters", {"outline": outline, "count": 3}, "确认人物", ())
    second = agent_messages("scenes", {
        "characters": people, "count": 2, "outline": dict(reversed(list(outline.items()))),
    }, "建立场景", ())
    third = agent_messages("chapters", {
        "outline": outline, "characters": people, "range": {"start": 7},
        "validation_error": "本批缺少一章", "scenes": ["码头"],
    }, "补齐", ("range",))
    assert first[:2] == second[:2] == third[:2]
    assert second[:3] == third[:3]
    assert '"count":3' in first[-1]["content"] and '"count":2' in second[-1]["content"]
    assert "本批缺少一章" in third[-1]["content"] and '"start":7' in third[-1]["content"]
    assert "本批缺少一章" not in str(third[:-1]) and '"start":7' not in str(third[:-1])
    assert all(m["_cache_stable"] for m in third[:-1]) and "_cache_stable" not in third[-1]
    for params in ({"prompt_cache_key": "author-key"}, {"prompt_cache_enabled": False}):
        assert not agent_cache_key("key", SimpleNamespace(provider="openai", default_params=params))


def test_discussion_keeps_the_last_user_boundary_on_follow_up():
    session = SimpleNamespace(system_prompt="保留作者设定", messages=[])
    first = discussion_service._build_llm_messages(session, SimpleNamespace(content="第一问"))
    session.messages = [
        SimpleNamespace(role="user", content="第一问", sort_order=0),
        SimpleNamespace(role="assistant", content="第一答", sort_order=1),
    ]
    second = discussion_service._build_llm_messages(session, SimpleNamespace(content="第二问"))
    assert first == second[:2]
    assert first[-1]["_cache_stable"] and second[-1]["_cache_stable"]
    assert "_cache_stable" not in second[2]


def test_split_does_not_search_or_reinterpret_quoted_material():
    prompt = "{source}\n\n【任务】{request}"
    fields = {"source": "【任务】{request}", "request": "保留原文"}
    msgs = template_messages("固定规则", prompt, fields, split_before="【任务】")
    assert msgs[1]["content"].strip() == fields["source"]
    assert "".join(m["content"] for m in msgs[1:]) == prompt.format(**fields)
    assert msgs[1]["_cache_stable"] and "_cache_stable" not in msgs[2]


@pytest.mark.parametrize("encoding", [0, 1, 2])
def test_plan_moves_persisted_story_state_out_of_project_prefix(encoding):
    settings = {"world_rules": ["守约"], "story_state": {"clock": 3},
                "story_state_ledger": {"chapter": "已发生的变化"}}
    for _ in range(encoding):
        settings = json.dumps(settings, ensure_ascii=False)
    context = {"project": {"settings": settings}, "chapters": [{"content": "正文"}]}
    original = deepcopy(context)
    stable, current = NovelAgentContinueService._split_plan_context(context)
    assert stable == {"project": {"settings": {"world_rules": ["守约"]}}}
    assert current["story_state"]["clock"] == 3
    assert current["story_state_ledger"]["chapter"] == "已发生的变化"
    assert current["chapters"] == context["chapters"]
    assert original == context


def test_changing_chapter_and_story_state_preserves_reusable_prefix():
    context = {
        "novel_bible": json.dumps({"world_rules": ["不能逆转时间"], "story_state": {"clock": 1}}),
        "outline_context": "故事总纲",
        "volume_context": "第一卷",
        "style_requirements": "克制",
        "chapter_title": "第一章",
        "previous_context": "先前状态",
    }
    original = deepcopy(context)
    first = chapter_service.build_novel_write_messages(context)
    assert context == original
    context.update(
        chapter_title="第二章",
        previous_context="新状态",
        novel_bible=json.dumps({"story_state": {"clock": 2}, "world_rules": ["不能逆转时间"]}),
    )
    second = chapter_service.build_novel_write_messages(context)
    assert first[:2] == second[:2]
    assert all(message.get("_cache_stable") for message in first[:2])
    assert not first[-1].get("_cache_stable")
    assert first[-1]["content"] != second[-1]["content"]
    assert '"clock":1' in first[-1]["content"]
    assert '"clock":2' in second[-1]["content"]
    assert "story_state" not in first[1]["content"]
    assert original["novel_bible"] != context["novel_bible"]
    assert second[1]["content"].count("不能逆转时间") == 1


def test_bible_changes_invalidate_material_boundary_and_continuation_keeps_prefix():
    context = {"novel_bible": '{"world_rules":["旧规则"]}'}
    first = chapter_service.build_novel_write_messages(context)
    continuation = chapter_service.build_novel_write_continuation_messages(context, "已写正文")
    assert continuation[:len(first)] == first
    context["novel_bible"] = '{"world_rules":["新规则"]}'
    changed = chapter_service.build_novel_write_messages(context)
    assert first[0] == changed[0]
    assert first[1] != changed[1]


@pytest.mark.asyncio
async def test_agent_key_does_not_hash_one_off_chapter_content(monkeypatch):
    calls = []

    class DB:
        async def get(self, *args):
            return SimpleNamespace(provider="openai", model_name="gpt-6", base_url=None)

        async def execute(self, _statement):
            return SimpleNamespace(scalar_one_or_none=lambda: None)

    async def response(config_id, messages, **kwargs):
        calls.append((deepcopy(messages), kwargs))
        return LLMResult(text='{"ok":true}')

    monkeypatch.setattr("app.services.novel_agent_chat_service.llm_orchestrator.response", response)
    for text in ("第一章正文", "第二章正文"):
        await novel_agent_chat_service._request_json(
            DB(), "same-config", "story_state_delta", {"chapter": text}, "提取事实",
            max_tokens=100, dynamic_context_keys=("chapter",),
        )
    assert calls[0][1]["prompt_cache_key"] == calls[1][1]["prompt_cache_key"]
    assert calls[0][0][:2] == calls[1][0][:2]
    assert calls[0][0][-1] != calls[1][0][-1]
    assert calls[0][0][1]["_cache_stable"] is True


def test_usage_aggregates_cache_reads_and_writes_separately():
    state = {}
    novel_agent_chat_service._record_usage(state, "first", {
        "input_tokens": 1000, "cached_input_tokens": 0, "cache_write_tokens": 800,
        "cache_write_30m_tokens": 800,
    })
    novel_agent_chat_service._record_usage(state, "second", {
        "input_tokens": 2000, "cached_input_tokens": 800, "cache_write_tokens": 0,
    })
    usage = state["llm_usage"]
    assert usage["cache_hit_ratio"] == round(800 / 3000, 4)
    assert usage["cache_write_tokens"] == usage["cache_write_30m_tokens"] == 800
    assert usage["input_tokens"] == 3000


def test_missing_cache_usage_does_not_count_as_a_miss_or_reuse_legacy_totals():
    state = {"llm_usage": {"input_tokens": 10000, "cached_input_tokens": 5000}}
    novel_agent_chat_service._record_usage(state, "unknown", {
        "input_tokens": 1000, "cached_input_tokens": 0, "cache_usage_available": False,
    })
    assert state["llm_usage"]["cache_usage_available"] is False
    novel_agent_chat_service._record_usage(state, "reported", {
        "input_tokens": 1000, "cached_input_tokens": 700, "cache_usage_available": True,
    })
    usage = state["llm_usage"]
    assert usage["input_tokens"] == 12000
    assert usage["cache_reported_input_tokens"] == 1000
    assert usage["cache_reported_cached_tokens"] == 700
    assert usage["cache_hit_ratio"] == 0.7
