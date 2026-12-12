from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class ChapterHighlight(BaseModel):
    id: str = Field(..., min_length=1, max_length=100)
    start: int = Field(..., ge=0)
    end: int = Field(..., gt=0)
    text: str = Field(..., min_length=1, max_length=100000)
    prefix: str = Field("", max_length=24)
    suffix: str = Field("", max_length=24)
    color: Literal["yellow", "green", "blue", "pink"]

    @field_validator("end")
    @classmethod
    def end_follows_start(cls, value, info):
        if value <= info.data.get("start", 0):
            raise ValueError("Highlight end must follow start")
        return value


class ChapterCreate(BaseModel):
    outline_node_id: str | None = None
    title: str
    content: str | None = None
    sort_order: int = 0


class ChapterUpdate(BaseModel):
    highlights: list[ChapterHighlight] = Field(default_factory=list)
    title: str | None = None
    content: str | None = None
    summary: str | None = None
    status: str | None = Field(
        None, pattern="^(draft|in_progress|completed|revised)$"
    )
    word_count: int | None = None


class ChapterResponse(BaseModel):
    highlights: list[ChapterHighlight] = Field(default_factory=list)
    generation_context: dict | None = None
    id: str
    project_id: str
    outline_node_id: str | None
    title: str
    content: str | None
    summary: str | None
    sort_order: int
    status: str
    word_count: int
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class AIAssistRequest(BaseModel):
    llm_config_id: str
    action: str = Field(
        ..., pattern="^(continue|rewrite|polish|expand|summarize|dialogue)$"
    )
    selection: str | None = None
    context: str | None = Field(None, description="补充只读素材；作者任务要求请使用 instructions")
    document_content: str | None = Field(None, description="当前编辑器正文；空字符串表示明确空章")
    instructions: str | None = None
    include_story_context: bool = True

    @model_validator(mode="after")
    def require_edit_selection(self):
        if self.action in {"rewrite", "polish", "expand"} and not (self.selection or "").strip():
            raise ValueError("请先选择需要修改的正文片段")
        return self


class AIAssistResponse(BaseModel):
    content: str
    action: str
    tokens_used: int
    context_sources: list[str] = Field(default_factory=list)


class NovelWriteContextOverride(BaseModel):
    outline_context: str | None = None
    volume_context: str | None = None
    chapter_title: str | None = None
    chapter_summary: str | None = None
    character_definitions: str | None = None
    scene_context: str | None = None
    previous_context: str | None = None
    previous_chapter_content: str | None = None
    style_requirements: str | None = None


class NovelWriteRequest(BaseModel):
    llm_config_id: str
    style_requirements: str | None = None
    write_context: NovelWriteContextOverride | None = None
    prerequisite_chapter_ids: list[str] = Field(default_factory=list, max_length=50)


class NovelWriteContextRequest(BaseModel):
    style_requirements: str | None = None
    prerequisite_chapter_ids: list[str] = Field(default_factory=list, max_length=50)


class NovelWritePreviousContextSummaryRequest(BaseModel):
    llm_config_id: str
    style_requirements: str | None = None
    prerequisite_chapter_ids: list[str] = Field(default_factory=list, max_length=50)


class NovelPolishRequest(BaseModel):
    llm_config_id: str
    polish_suggestions: str
    chapter_content: str | None = None
    include_previous_chapter: bool = False
    include_next_chapter: bool = False


class VersionCreate(BaseModel):
    change_summary: str | None = None


class VersionResponse(BaseModel):
    id: str
    chapter_id: str
    version_number: int
    word_count: int
    change_summary: str | None
    created_at: datetime

    model_config = {"from_attributes": True}


class VersionCompareResponse(BaseModel):
    version1: int
    version2: int
    additions: int
    deletions: int
    unified_diff: list[str]
    html_diff: str
