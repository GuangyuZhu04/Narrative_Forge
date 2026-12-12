"""Regression coverage for Android's Pydantic 1 API compatibility contract."""

import json
import sys
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))

from pydantic import ValidationError

from app.schemas.audiobook import AudiobookConfigUpdate
from app.schemas.novel_agent import (
    NovelAgentChatAnswer,
    NovelAgentChatQuestion,
    NovelAgentChatTurnRequest,
    NovelAgentSessionUpdate,
    NovelAgentWriteRequest,
)
from app.schemas.outline import OutlineNodeCreate, OutlineNodeResponse
from app.schemas.project import ProjectUpdate


class SchemaCompatibilityTests(unittest.TestCase):
    def test_outline_orm_and_dict_keep_public_metadata_name_and_json_dates(self):
        attributes = dict(
            id="node", outline_id="outline", parent_id=None, node_type="CHAPTER",
            title="第一章", summary=None, sort_order=0, llm_generated=False,
            created_at=datetime(2026, 1, 2, 3, 4, 5), updated_at=datetime(2026, 1, 2),
        )
        source = SimpleNamespace(**attributes, metadata_={"characters": ["人物"]}, metadata=object())
        result = OutlineNodeResponse.model_validate(source).model_dump(mode="json")
        self.assertEqual(result["metadata"], {"characters": ["人物"]})
        self.assertEqual(result["created_at"], "2026-01-02T03:04:05")
        self.assertNotIn("metadata_", result)
        self.assertNotIn("model_config", result)
        json.dumps(result)
        self.assertEqual(
            OutlineNodeResponse.model_validate({**attributes, "metadata_": {"a": 1}}).metadata,
            {"a": 1},
        )
        self.assertEqual(OutlineNodeResponse.model_validate({**attributes, "metadata": {"b": 2}}).metadata, {"b": 2})

    def test_patch_dump_preserves_explicit_null_and_excludes_omitted_fields(self):
        self.assertEqual(ProjectUpdate(name="作品", description=None).model_dump(exclude_unset=True), {
            "name": "作品", "description": None,
        })

    def test_regex_and_field_validators_remain_enforced(self):
        with self.assertRaises(ValidationError):
            OutlineNodeCreate(outline_id="o", node_type="invalid", title="x")
        with self.assertRaises(ValidationError):
            AudiobookConfigUpdate(provider="invalid", base_url="https://example.test")
        config = AudiobookConfigUpdate(
            provider="openai_compatible", base_url=" https://example.test/ ",
            character_voices={"one": " voice ", "two": " "},
        )
        self.assertEqual(config.base_url, "https://example.test")
        self.assertEqual(config.character_voices, {"one": "voice"})
        with self.assertRaises(ValidationError):
            NovelAgentSessionUpdate(name="   ")

    def test_agent_cross_field_constraints_and_answer_limits(self):
        with self.assertRaises(ValidationError):
            NovelAgentWriteRequest(llm_config_id="m", idea="书", chapter_count=1, volume_count=3)
        with self.assertRaises(ValidationError):
            NovelAgentChatAnswer(question_id="q", custom_text=" ")
        with self.assertRaises(ValidationError):
            NovelAgentChatTurnRequest(llm_config_id="m", session_id="s", message=" ")
        with self.assertRaises(ValidationError):
            NovelAgentChatTurnRequest(llm_config_id="m", answers=[
                {"question_id": str(index), "option_id": "a"} for index in range(4)
            ])
        # An empty first request is valid and asks the agent to start a session.
        self.assertEqual(NovelAgentChatTurnRequest(llm_config_id="m").answers, [])

    def test_question_card_requires_distinct_options_and_one_recommendation(self):
        options = [
            {"id": "a", "label": "A", "description": "甲", "recommended": True},
            {"id": "b", "label": "B", "description": "乙"},
        ]
        base = dict(id="q", header="方向", question="选择方向", state_version=1)
        self.assertEqual(len(NovelAgentChatQuestion(**base, options=options).options), 2)
        for invalid in (
            options[:1], options * 2,
            [options[0], {**options[1], "id": "a"}],
            [{**item, "recommended": False} for item in options],
            [{**item, "recommended": True} for item in options],
        ):
            with self.subTest(options=invalid), self.assertRaises(ValidationError):
                NovelAgentChatQuestion(**base, options=invalid)


if __name__ == "__main__":
    unittest.main()
