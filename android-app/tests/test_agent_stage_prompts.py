"""Editable stage settings must reach real request builders, without model calls."""

import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite://")
os.environ.setdefault("DEBUG", "false")

from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.db.session import get_db
from app.llm.contracts import LLMResult
from app.llm.prompts.novel_agent_chat import NOVEL_AGENT_CHAT_KERNEL
from app.main import app
from app.models.base import Base
from app.services.agent_chapter_pipeline_service import AgentChapterPipelineService
from app.services.novel_agent_chat_service import NovelAgentChatService, QUESTION_RESPONSE_SCHEMA
from app.services.system_prompt_service import (
    NOVEL_AGENT_CHAT_JSON_CONTRACT,
    NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS,
    system_prompt_service,
)


class AgentStagePromptTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
        self.factory = async_sessionmaker(self.engine, class_=AsyncSession, expire_on_commit=False)
        async with self.engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

        async def database():
            async with self.factory() as session:
                yield session

        self.previous = app.dependency_overrides.get(get_db)
        app.dependency_overrides[get_db] = database
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        if self.previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = self.previous
        await self.engine.dispose()

    async def update(self, stage, text):
        key = NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS[stage]
        result = await self.client.put(f"/api/v1/system-settings/prompts/{key}", json={"value": text})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()["effective_value"], text)

    async def test_registry_exposes_editable_settings_for_all_actual_model_phases(self):
        response = await self.client.get("/api/v1/system-settings/prompts")
        self.assertEqual(response.status_code, 200)
        settings = {item["key"]: item for item in response.json()["data"]}
        self.assertEqual(len(NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS), 15)
        for stage, key in NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS.items():
            with self.subTest(stage=stage):
                self.assertEqual(settings[key]["default_value"], NOVEL_AGENT_CHAT_KERNEL)
                self.assertEqual(settings[key]["category"], "对话创作")
                self.assertEqual(settings[key]["value_type"], "text")

    async def test_each_saved_stage_marker_reaches_the_model_system_message(self):
        service = NovelAgentChatService()
        response = AsyncMock(return_value=LLMResult(text='{"ok":true}'))
        with patch("app.services.novel_agent_chat_service.llm_orchestrator.response", response):
            async with self.factory() as db:
                for stage in NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS:
                    with self.subTest(stage=stage):
                        marker = f"CUSTOM_SYSTEM_FOR_{stage}：保持人物声音，语句简洁。"
                        await self.update(stage, marker)
                        result = await service._request_json(db, "model", stage, {}, "本阶段任务", max_tokens=100)
                        self.assertEqual(result, {"ok": True})
                        messages = response.call_args.args[1]
                        self.assertEqual(messages[0]["role"], "system")
                        self.assertEqual(messages[0]["content"], marker + "\n\n" + NOVEL_AGENT_CHAT_JSON_CONTRACT)
                        self.assertIn("本阶段任务", messages[-1]["content"])
                        self.assertEqual(response.call_args.kwargs["response_format"], {"type": "json_object"})

    async def test_defaults_and_reset_preserve_original_system_and_other_stages(self):
        async with self.factory() as db:
            for stage in NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS:
                self.assertEqual(await system_prompt_service.get_agent_stage_system(db, stage), NOVEL_AGENT_CHAT_KERNEL)
            await self.update("foundation", "只用于核心设定")
            self.assertEqual(await system_prompt_service.get_agent_stage_system(db, "characters"), NOVEL_AGENT_CHAT_KERNEL)
            key = NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS["foundation"]
            reset = await self.client.post(f"/api/v1/system-settings/prompts/{key}/reset")
            self.assertEqual(reset.status_code, 200)
            self.assertFalse(reset.json()["is_custom"])
            self.assertEqual(await system_prompt_service.get_agent_stage_system(db, "foundation"), NOVEL_AGENT_CHAT_KERNEL)

    async def test_editing_existing_session_rereads_settings_not_stale_orm_rows(self):
        await self.update("chapters", "FIRST_SYSTEM")
        service = NovelAgentChatService()
        response = AsyncMock(return_value=LLMResult(text='{"chapters":[]}'))
        with patch("app.services.novel_agent_chat_service.llm_orchestrator.response", response):
            async with self.factory() as long_running_db:
                key = NOVEL_AGENT_CHAT_STAGE_SYSTEM_KEYS["chapters"]
                held_row = await system_prompt_service._get_row(long_running_db, key)
                self.assertEqual(held_row.value, "FIRST_SYSTEM")
                await service._request_json(long_running_db, "model", "chapters", {}, "规划", max_tokens=100)
                await self.update("chapters", "UPDATED_SYSTEM")
                await service._request_json(long_running_db, "model", "chapters", {}, "规划", max_tokens=100)
                self.assertTrue(response.call_args.args[1][0]["content"].startswith("UPDATED_SYSTEM\n"))

    async def test_custom_question_prompt_keeps_structured_output_contract(self):
        await self.update("direction", "使用温和简练的提问方式。")
        response = AsyncMock(return_value=LLMResult(text='{"question":{}}'))
        with patch("app.services.novel_agent_chat_service.llm_orchestrator.response", response):
            async with self.factory() as db:
                await NovelAgentChatService()._request_json(
                    db, "model", "outline_direction", {}, "返回问题卡片", max_tokens=100,
                    response_schema=QUESTION_RESPONSE_SCHEMA,
                )
        self.assertIn("2 至 3", response.call_args.args[1][0]["content"])
        self.assertIn("使用温和简练的提问方式。", response.call_args.args[1][0]["content"])
        output_format = response.call_args.kwargs["response_format"]
        self.assertEqual(output_format["type"], "json_schema")
        self.assertEqual(output_format["schema"], QUESTION_RESPONSE_SCHEMA)
        self.assertTrue(output_format["strict"])

    async def test_shared_chapter_pipeline_uses_the_same_story_state_setting(self):
        await self.update("story_state_delta", "STATE_MARKER：只记录有正文证据的事实。")
        response = AsyncMock(return_value=LLMResult(text=json.dumps({"summary": "本章真实事实"}, ensure_ascii=False)))
        with patch("app.services.agent_chapter_pipeline_service.llm_orchestrator.response", response):
            async with self.factory() as db:
                delta = await AgentChapterPipelineService().extract_story_state(
                    db, "model", {}, SimpleNamespace(id="chapter", title="第一章"), "正文事实",
                )
        self.assertEqual(delta["summary"], "本章真实事实")
        self.assertTrue(response.call_args.args[1][0]["content"].startswith("STATE_MARKER："))
        self.assertTrue(response.call_args.args[1][0]["content"].endswith(NOVEL_AGENT_CHAT_JSON_CONTRACT))
        self.assertEqual(response.call_args.kwargs["response_format"], {"type": "json_object"})


if __name__ == "__main__":
    unittest.main()
