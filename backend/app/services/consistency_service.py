import asyncio
import json
from copy import deepcopy
from typing import AsyncIterator

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.exceptions import ValidationException
from app.llm.json_mode import json_object_response_kwargs
from app.llm.prompt_cache import cache_endpoint
from app.llm.prompts.consistency import (
    CONSISTENCY_COMMON_USER,
    CONSISTENCY_REVIEW_RULES,
    CONSISTENCY_SYSTEM_PROMPTS,
    CONSISTENCY_CHARACTER_PERSONALITY_SYSTEM,
    CONSISTENCY_CHARACTER_PERSONALITY_USER,
    CONSISTENCY_CONTENT_CONSISTENCY_SYSTEM,
    CONSISTENCY_CONTENT_CONSISTENCY_USER,
    CONSISTENCY_PLOT_CONSISTENCY_SYSTEM,
    CONSISTENCY_PLOT_CONSISTENCY_USER,
    CONSISTENCY_PLOT_CONTINUITY_SYSTEM,
    CONSISTENCY_PLOT_CONTINUITY_USER,
    build_consistency_system_prompt,
)
from app.models.analysis import AnalysisReport
from app.models.chapter import Chapter
from app.models.character import Character
from app.models.llm_config import LLMConfig
from app.models.outline import Outline, OutlineNode
from app.models.project import Project
from app.services.llm_orchestrator import llm_orchestrator
from app.services.story_context import STORY_RULE_KEYS, project_settings
from app.services.system_prompt_service import (
    CONSISTENCY_ANALYSIS_SYSTEM_KEYS,
    CONSISTENCY_ANALYSIS_TEMPERATURE_KEY,
    system_prompt_service,
)


DEFAULT_CONSISTENCY_DIMENSIONS = [
    "character_personality",
    "plot_consistency",
    "plot_continuity",
    "content_consistency",
]

DIMENSION_ALIASES = {
    "character": "character_personality",
    "plot": "plot_consistency",
    "timeline": "plot_continuity",
    "setting": "content_consistency",
    "logic": "content_consistency",
}

DIMENSION_PROMPTS = {
    "character_personality": (
        CONSISTENCY_CHARACTER_PERSONALITY_SYSTEM,
        CONSISTENCY_CHARACTER_PERSONALITY_USER,
    ),
    "plot_consistency": (
        CONSISTENCY_PLOT_CONSISTENCY_SYSTEM,
        CONSISTENCY_PLOT_CONSISTENCY_USER,
    ),
    "plot_continuity": (
        CONSISTENCY_PLOT_CONTINUITY_SYSTEM,
        CONSISTENCY_PLOT_CONTINUITY_USER,
    ),
    "content_consistency": (
        CONSISTENCY_CONTENT_CONSISTENCY_SYSTEM,
        CONSISTENCY_CONTENT_CONSISTENCY_USER,
    ),
}


class ConsistencyService:
    async def analyze_chapter(
        self,
        db: AsyncSession,
        project_id: str,
        chapter_id: str,
        llm_config_id: str,
        dimensions: list[str] | None = None,
        reference_chapter_ids: list[str] | None = None,
    ) -> dict | None:
        chapter = await self.get_active_chapter(db, project_id, chapter_id)
        if not chapter:
            return None

        normalized_dimensions = self.normalize_dimensions(dimensions)
        characters = await self.get_project_characters(db, project_id)
        context = await self._assemble_context(db, project_id, chapter, reference_chapter_ids)
        context["character_profiles"] = self.format_character_profiles(characters)
        temperature = await system_prompt_service.get_effective_float(
            db, CONSISTENCY_ANALYSIS_TEMPERATURE_KEY
        )
        prompt_values = await system_prompt_service.get_effective_values(
            db, [CONSISTENCY_ANALYSIS_SYSTEM_KEYS[dim] for dim in normalized_dimensions]
        )
        context["analysis_system_prompts"] = {
            dim: build_consistency_system_prompt(prompt_values[CONSISTENCY_ANALYSIS_SYSTEM_KEYS[dim]], dim)
            for dim in normalized_dimensions
        }

        context["shared_evidence"] = self._format_analysis_user(CONSISTENCY_COMMON_USER, context)
        defaults = [
            dim for dim in normalized_dimensions
            if context["analysis_system_prompts"][dim] == CONSISTENCY_SYSTEM_PROMPTS[dim]
        ]
        # Reuse the first real review as the cache writer. A cold four-way
        # fan-out can otherwise pay for the entire manuscript four times.
        # Byte length is a scheduling heuristic, not a provider token estimate.
        first = None
        if len(defaults) > 1 and len(context["shared_evidence"].encode("utf-8")) >= 4096:
            config = await db.get(LLMConfig, llm_config_id)
            if (config and (config.default_params or {}).get("prompt_cache_enabled") is not False
                    and cache_endpoint(config.provider, config.base_url, config.default_params or {})):
                first = defaults[0]

        async def review(dim: str):
            try:
                return await self._analyze_dimension(llm_config_id, dim, context, temperature)
            except Exception as error:
                return error

        completed = {}
        if first:
            completed[first] = await review(first)
        remaining = [dim for dim in normalized_dimensions if dim != first]
        responses = await asyncio.gather(*(review(dim) for dim in remaining))
        completed.update(zip(remaining, responses))

        results = {}
        for dim in normalized_dimensions:
            result = completed[dim]
            if isinstance(result, Exception):
                results[dim] = {
                    "issues": [],
                    "suggestions": [],
                    "score": None,
                    "status": "failed",
                    "error": "模型调用或结构化结果校验失败",
                }
            else:
                results[dim] = {**result, "status": "completed"}

        await self.save_reports(db, project_id, chapter_id, results, context.get("analysis_context"))
        return results

    async def save_reports(
        self, db: AsyncSession, project_id: str, chapter_id: str,
        results: dict, analysis_context: dict | None,
    ) -> None:
        existing_reports = list(
            (
                await db.execute(
                    select(AnalysisReport)
                    .where(AnalysisReport.project_id == project_id)
                    .where(AnalysisReport.chapter_id == chapter_id)
                    .where(AnalysisReport.analysis_type.in_(results.keys()))
                )
            )
            .scalars()
            .all()
        )
        for report in existing_reports:
            await db.delete(report)

        for dim, result in results.items():
            record = deepcopy(analysis_context)
            if record is not None:
                template = DIMENSION_PROMPTS[dim][1]
                automatic = record.get("automatic_chapters", [])
                previous = [item for item in automatic if item["position"] == "previous"]
                following = [item for item in automatic if item["position"] == "next"]
                included = previous if "{previous_summary}" in template else (
                    previous[-1:] if "{previous_chapter_context}" in template else []
                )
                if "{next_chapter_context}" in template:
                    included += following
                record["automatic_chapters"] = included
            db.add(
                AnalysisReport(
                    project_id=project_id,
                    chapter_id=chapter_id,
                    analysis_type=dim,
                    status=result.get("status", "completed"),
                    issues=result.get("issues", []),
                    suggestions=result.get("suggestions", []),
                    score=result.get("score"),
                    analysis_context=record,
                )
            )
        await db.commit()

    def normalize_dimensions(self, dimensions: list[str] | None = None) -> list[str]:
        requested = dimensions or DEFAULT_CONSISTENCY_DIMENSIONS
        normalized = []
        for dim in requested:
            canonical = DIMENSION_ALIASES.get(dim, dim)
            if canonical in DIMENSION_PROMPTS and canonical not in normalized:
                normalized.append(canonical)
        return normalized or DEFAULT_CONSISTENCY_DIMENSIONS

    async def get_active_chapter(
        self, db: AsyncSession, project_id: str, chapter_id: str
    ) -> Chapter | None:
        return (
            await db.execute(
                select(Chapter)
                .join(OutlineNode, Chapter.outline_node_id == OutlineNode.id)
                .join(Outline, OutlineNode.outline_id == Outline.id)
                .where(Chapter.id == chapter_id)
                .where(Chapter.project_id == project_id)
                .where(Outline.project_id == project_id)
                .where(OutlineNode.node_type == "CHAPTER")
            )
        ).scalar_one_or_none()

    async def get_active_chapter_options(
        self, db: AsyncSession, project_id: str
    ) -> list[dict]:
        parent = aliased(OutlineNode)
        rows = (
            await db.execute(
                select(Chapter, OutlineNode, parent.title, parent.sort_order)
                .join(OutlineNode, Chapter.outline_node_id == OutlineNode.id)
                .join(Outline, OutlineNode.outline_id == Outline.id)
                .outerjoin(parent, OutlineNode.parent_id == parent.id)
                .where(Chapter.project_id == project_id)
                .where(Outline.project_id == project_id)
                .where(OutlineNode.node_type == "CHAPTER")
                .order_by(parent.sort_order, OutlineNode.sort_order, Chapter.sort_order,
                          Chapter.created_at, Chapter.id)
            )
        ).all()
        return [
            {
                "id": chapter.id,
                "outline_node_id": node.id,
                "title": node.title or chapter.title,
                "summary": node.summary or chapter.summary,
                "volume_title": volume_title,
                "sort_order": node.sort_order,
                "outline_id": node.outline_id,
                "has_content": bool((chapter.content or "").strip()),
                "content_length": len((chapter.content or "").strip()),
                "updated_at": chapter.updated_at.isoformat(),
            }
            for chapter, node, volume_title, _volume_order in rows
        ]

    async def _assemble_context(
        self, db: AsyncSession, project_id: str, chapter: Chapter,
        reference_chapter_ids: list[str] | None = None,
    ) -> dict:
        chapter_info = await self._get_chapter_info(db, chapter)
        project = await db.get(Project, project_id)
        settings = project_settings(project.settings if project else None)
        previous_sources = await self._get_neighbor_sources(
            db, project_id, chapter, before=True, limit=3
        )
        next_sources = await self._get_neighbor_sources(
            db, project_id, chapter, before=False, limit=1
        )
        selection = await self.get_reference_context(
            db, project_id, chapter, reference_chapter_ids
        )
        selected_ids = set(selection["reference_chapter_ids"])
        selected_options = [
            item for item in selection["reference_chapters"] if item["id"] in selected_ids
        ]
        reference_chapters = list((await db.execute(
            select(Chapter).where(Chapter.project_id == project_id, Chapter.id.in_(selected_ids))
        )).scalars().all()) if selected_ids else []
        chapters_by_id = {item.id: item for item in reference_chapters}
        if selected_ids != chapters_by_id.keys():
            raise ValidationException("参考章节已变更，请刷新后重新选择")
        generation_ids = {
            item["id"] for item in (selection["generation_context"] or {}).get("prerequisite_chapters", [])
        }
        selected_options = [
            {**item, "origin": "generation" if item["id"] in generation_ids else "additional"}
            for item in selected_options
        ]
        reference_snapshots = [
            {
                **{key: item[key] for key in (
                    "id", "title", "volume_title", "updated_at", "content_length", "position"
                )},
                "origin": "generation" if item["id"] in generation_ids else "additional",
            }
            for item in selected_options
        ]
        return {
            "reference_context": self._format_reference_context(selected_options, chapters_by_id),
            "analysis_context": {
                "generation_context": selection["generation_context"],
                "reference_chapters": reference_snapshots,
                "unavailable_generation_chapters": selection["unavailable_generation_chapters"],
                "automatic_chapters": [
                    {
                        **{key: source[key] for key in ("id", "title", "updated_at")},
                        "position": position,
                    }
                    for sources, position in ((previous_sources, "previous"), (next_sources, "next"))
                    for source in sources
                ],
                "target_chapter": {
                    "id": chapter.id, "title": chapter_info["title"],
                    "updated_at": chapter.updated_at.isoformat(),
                },
            },
            "chapter_content": chapter.content or "",
            "chapter_title": chapter_info["title"],
            "chapter_summary": chapter_info["summary"] or "暂无章节摘要",
            "chapter_contract": json.dumps(
                (
                    chapter_info["node"].metadata_
                    if chapter_info.get("node") and chapter_info["node"].metadata_
                    else {}
                ),
                ensure_ascii=False,
                sort_keys=True,
            ),
            "novel_bible": json.dumps(
                {
                    key: settings.get(key)
                    for key in (
                        "logline",
                        "core_promise",
                        "theme",
                        "world_rules",
                        *STORY_RULE_KEYS,
                        "long_term_hooks",
                        "ending_direction",
                        "story_state",
                    )
                    if settings.get(key) is not None
                },
                ensure_ascii=False,
                sort_keys=True,
            ),
            "previous_summary": self._format_sources(previous_sources),
            "previous_chapter_context": self._format_single_source(
                previous_sources[-1] if previous_sources else None
            ),
            "next_chapter_context": self._format_single_source(
                next_sources[0] if next_sources else None
            ),
        }

    async def get_reference_context(
        self, db: AsyncSession, project_id: str, chapter: Chapter,
        reference_chapter_ids: list[str] | None = None,
    ) -> dict:
        options = await self.get_active_chapter_options(db, project_id)
        current_index = next(
            (index for index, item in enumerate(options) if item["id"] == chapter.id), None
        )
        if current_index is None:
            raise ValidationException("当前章节已不在作品目录中，请刷新后重试")
        current_outline = options[current_index]["outline_id"]
        candidates = [
            {
                **item,
                "position": (
                    "其他大纲" if item["outline_id"] != current_outline
                    else "前文" if index < current_index else "后文"
                ),
            }
            for index, item in enumerate(options) if item["id"] != chapter.id
        ]
        generation_context = deepcopy(chapter.generation_context)
        generation_references = (generation_context or {}).get("prerequisite_chapters", [])
        available = {item["id"]: item for item in candidates if item["has_content"]}
        unavailable = [
            {**item, "reason": "章节已删除、不在当前目录或暂无正文"}
            for item in generation_references if item["id"] not in available
        ]
        selected_ids = (
            {item["id"] for item in generation_references if item["id"] in available}
            if reference_chapter_ids is None else set(reference_chapter_ids)
        )
        if selected_ids - available.keys():
            raise ValidationException("参考章节必须是当前作品目录中有正文的其他章节，请刷新后重新选择")
        return {
            "chapter_id": chapter.id,
            "generation_context": generation_context,
            "reference_chapters": candidates,
            "reference_chapter_ids": [item["id"] for item in candidates if item["id"] in selected_ids],
            "unavailable_generation_chapters": unavailable,
        }

    @staticmethod
    def _format_reference_context(options: list[dict], chapters_by_id: dict[str, Chapter]) -> str:
        if not options:
            return ""
        limit = min(6000, 30000 // len(options))
        parts = [
            "## 本次选择的参考章节\n"
            "以下为分析时读取的已保存正文，用于核对当前章的人物、情节、衔接与设定。"
            "章节可能跨卷或不连续，不应推断缺失章节的经历。"
            "后文仅用于反向核对，不能要求本章人物提前知道后文信息。其他大纲的材料须先核对是否适用。"
        ]
        for option in options:
            chapter = chapters_by_id[option["id"]]
            content = (chapter.content or "").strip()
            if len(content) > limit:
                head = limit // 2
                content = content[:head] + "\n[中间正文已省略]\n" + content[-(limit - head):]
            title = " / ".join(filter(None, [option.get("volume_title"), option["title"]]))
            origin = "生成时选中的前置章节" if option.get("origin") == "generation" else "本次追加参考"
            parts.append(
                f"【参考章节：{title}；{option['position']}；来源：{origin}】\n"
                f"摘要：{(option.get('summary') or '暂无摘要')[:600]}\n已写正文：\n{content}"
            )
        return "\n\n".join(parts)

    async def _get_chapter_info(self, db: AsyncSession, chapter: Chapter) -> dict:
        node = await self._get_active_outline_node(db, chapter)
        if node:
            return {
                "title": node.title or chapter.title or "未命名章节",
                "summary": node.summary or chapter.summary or "",
                "node": node,
            }
        return {
            "title": chapter.title or "未命名章节",
            "summary": chapter.summary or "",
            "node": None,
        }

    async def _get_active_outline_node(
        self, db: AsyncSession, chapter: Chapter
    ) -> OutlineNode | None:
        if not chapter.outline_node_id:
            return None
        return (
            await db.execute(
                select(OutlineNode)
                .join(Outline, OutlineNode.outline_id == Outline.id)
                .where(OutlineNode.id == chapter.outline_node_id)
                .where(Outline.project_id == chapter.project_id)
                .where(OutlineNode.node_type == "CHAPTER")
            )
        ).scalar_one_or_none()

    async def _get_neighbor_sources(
        self,
        db: AsyncSession,
        project_id: str,
        chapter: Chapter,
        before: bool,
        limit: int,
    ) -> list[dict[str, str]]:
        parent = aliased(OutlineNode)
        rows = list(
            (
                await db.execute(
                    select(Chapter, OutlineNode)
                    .join(OutlineNode, Chapter.outline_node_id == OutlineNode.id)
                    .join(Outline, OutlineNode.outline_id == Outline.id)
                    .outerjoin(parent, OutlineNode.parent_id == parent.id)
                    .where(Chapter.project_id == project_id)
                    .where(Outline.project_id == project_id)
                    .where(OutlineNode.node_type == "CHAPTER")
                    .order_by(
                        parent.sort_order,
                        OutlineNode.sort_order,
                        Chapter.sort_order,
                        Chapter.created_at,
                        Chapter.id,
                    )
                )
            ).all()
        )
        current_index = next(
            (
                index
                for index, (candidate_chapter, _node) in enumerate(rows)
                if candidate_chapter.id == chapter.id
            ),
            None,
        )
        if current_index is not None:
            if before:
                neighbors = rows[max(0, current_index - limit) : current_index]
            else:
                neighbors = rows[current_index + 1 : current_index + 1 + limit]
            return [
                self._build_chapter_source(neighbor_chapter, node, tail=before)
                for neighbor_chapter, node in neighbors
            ]

        chapter_query = (
            select(Chapter)
            .where(Chapter.project_id == project_id)
            .where(
                Chapter.sort_order < chapter.sort_order
                if before
                else Chapter.sort_order > chapter.sort_order
            )
            .order_by(Chapter.sort_order.desc() if before else Chapter.sort_order.asc())
            .limit(limit)
        )
        neighbors = list((await db.execute(chapter_query)).scalars().all())
        if before:
            neighbors.reverse()
        return [
            self._build_chapter_source(item, None, tail=before)
            for item in neighbors
        ]

    def _build_chapter_source(
        self,
        chapter: Chapter | None,
        node: OutlineNode | None,
        *,
        tail: bool = False,
    ) -> dict[str, str]:
        title = node.title if node else None
        summary = node.summary if node else None
        if chapter:
            title = title or chapter.title
            summary = summary or chapter.summary
        content = ((chapter.content if chapter else "") or "").strip()
        excerpt = content[-3000:] if tail else content[:3000]
        return {
            "id": chapter.id if chapter else "",
            "updated_at": chapter.updated_at.isoformat() if chapter else "",
            "title": title or "未命名章节",
            "summary": (summary or "").strip(),
            "content": excerpt,
        }

    def _format_sources(self, sources: list[dict[str, str]]) -> str:
        if not sources:
            return "暂无前文信息"
        return "\n\n".join(self._format_single_source(source) for source in sources)

    def _format_single_source(self, source: dict[str, str] | None) -> str:
        if not source:
            return "暂无相邻章节信息"
        parts = [f"标题：{source['title']}"]
        if source["summary"]:
            parts.append(f"摘要：{source['summary']}")
        if source["content"]:
            parts.append(f"内容摘录：{source['content']}")
        return "\n".join(parts)

    async def get_report_chapter_title(
        self, db: AsyncSession, report: AnalysisReport
    ) -> str | None:
        if not report.chapter_id:
            return None
        chapter = await self.get_active_chapter(db, report.project_id, report.chapter_id)
        if not chapter:
            return None
        return (await self._get_chapter_info(db, chapter))["title"]

    async def get_project_characters(
        self, db: AsyncSession, project_id: str
    ) -> list[Character]:
        return list(
            (
                await db.execute(
                    select(Character)
                    .where(Character.project_id == project_id)
                    .order_by(Character.sort_order, Character.created_at, Character.id)
                )
            )
            .scalars()
            .all()
        )

    def format_character_profiles(self, characters: list[Character]) -> str:
        if not characters:
            return "暂无人物定义"
        return "\n\n".join(
            (
                f"姓名：{c.name}\n"
                f"别名：{c.aliases or '暂无'}\n"
                f"基本信息：{c.basic_info or '暂无'}\n"
                f"性格与动机：{c.personality or '暂无'}\n"
                f"成长弧：{c.growth_arc or '暂无'}\n"
                f"人物小传：{c.biography or '暂无'}\n"
                f"备注与边界：{c.notes or '暂无'}"
            )
            for c in characters
        )

    async def _analyze_dimension(
        self, llm_config_id: str, dimension: str, context: dict, temperature: float
    ) -> dict:
        system, _ = DIMENSION_PROMPTS[dimension]
        system = context.get("analysis_system_prompts", {}).get(dimension, system)
        response = await llm_orchestrator.chat(
            llm_config_id,
            self._analysis_messages(context, dimension, system),
            temperature=temperature,
            **json_object_response_kwargs(),
        )
        return self.parse_dimension_result(response)

    @classmethod
    def _analysis_messages(cls, context: dict, dimension: str, system: str) -> list[dict]:
        _, template = DIMENSION_PROMPTS[dimension]
        if system != CONSISTENCY_SYSTEM_PROMPTS[dimension]:
            # Preserve the authority and layout of user-edited instructions.
            return [
                {"role": "system", "content": system, "_cache_stable": True},
                {"role": "user", "content": cls._format_analysis_user(template, context)},
            ]
        shared = context.get("shared_evidence") or cls._format_analysis_user(
            CONSISTENCY_COMMON_USER, context
        )
        rubric = system.removeprefix(CONSISTENCY_REVIEW_RULES).strip()
        extra = template.removeprefix(CONSISTENCY_COMMON_USER).strip().format(**context)
        return [
            {
                "role": "system",
                "content": CONSISTENCY_REVIEW_RULES + "\n\n"
                "共用资料只供核对。以最后一条消息指定的维度、字段和示例为准，"
                "仅审查该维度。示例后的补充资料同样只读。",
                "_cache_stable": True,
            },
            {"role": "user", "content": shared, "_cache_stable": True},
            {"role": "user", "content": rubric + "\n\n" + extra},
        ]

    @staticmethod
    def _format_analysis_user(user_template: str, context: dict) -> str:
        user = user_template.format(**context)
        record = context.get("analysis_context")
        if record is not None:
            generation = record.get("generation_context")
            selected_ids = {item["id"] for item in record.get("reference_chapters", [])}
            unavailable_ids = {
                item["id"] for item in record.get("unavailable_generation_chapters", [])
            }
            lines = [
                "## 生成参考记录（仅说明来源，不作为正文证据）",
                "本次正文参考范围以实际提供的摘录为准；历史标题不能用于还原生成时的原文。",
            ]
            if generation is None:
                lines.append("暂无生成参考记录，无法追溯历史选择。")
            elif not generation.get("prerequisite_chapters"):
                lines.append("最近一次生成未选择额外前置章节。")
            else:
                for item in generation["prerequisite_chapters"]:
                    title = " / ".join(filter(None, [item.get("volume_title"), item["title"]]))
                    status = (
                        "已无法读取，只有历史名称记录" if item["id"] in unavailable_ids
                        else "本次已选入，正文采用本次读取的版本" if item["id"] in selected_ids
                        else "本次未选入，历史记录不提供正文证据"
                    )
                    lines.append(f"- {title}：{status}")
            user += "\n\n" + "\n".join(lines)
        if context.get("reference_context"):
            user += "\n\n" + context["reference_context"]
        return user

    @staticmethod
    def parse_dimension_result(response: str) -> dict:
        parsed = json.loads(response)
        if not isinstance(parsed, dict):
            raise ValueError("一致性分析结果必须是 JSON 对象")
        issues = parsed.get("issues")
        suggestions = parsed.get("suggestions")
        score = parsed.get("score")
        if not isinstance(issues, list) or not isinstance(suggestions, list):
            raise ValueError("一致性分析缺少 issues 或 suggestions 数组")
        if score is not None and (
            not isinstance(score, (int, float)) or not 0 <= score <= 100
        ):
            raise ValueError("一致性评分必须在 0 到 100 之间")
        return {
            "issues": [item for item in issues if isinstance(item, dict)],
            "suggestions": suggestions,
            "score": score,
        }

    async def stream_analyze(
        self,
        db: AsyncSession,
        llm_config_id: str,
        context: dict,
        dimension: str,
    ) -> AsyncIterator[str]:
        canonical = self.normalize_dimensions([dimension])[0]
        system = build_consistency_system_prompt(
            await system_prompt_service.get_effective_value(db, CONSISTENCY_ANALYSIS_SYSTEM_KEYS[canonical]),
            canonical,
        )
        temperature = await system_prompt_service.get_effective_float(
            db, CONSISTENCY_ANALYSIS_TEMPERATURE_KEY
        )

        async for chunk in llm_orchestrator.stream_chat(
            llm_config_id,
            self._analysis_messages(context, canonical, system),
            temperature=temperature,
            **json_object_response_kwargs(),
        ):
            yield chunk

    async def get_reports(
        self,
        db: AsyncSession,
        project_id: str,
        chapter_id: str | None = None,
        analysis_type: str | None = None,
    ) -> list[AnalysisReport]:
        query = (
            select(AnalysisReport)
            .join(Chapter, AnalysisReport.chapter_id == Chapter.id)
            .join(OutlineNode, Chapter.outline_node_id == OutlineNode.id)
            .join(Outline, OutlineNode.outline_id == Outline.id)
            .where(AnalysisReport.project_id == project_id)
            .where(Chapter.project_id == project_id)
            .where(Outline.project_id == project_id)
            .where(OutlineNode.node_type == "CHAPTER")
        )
        if chapter_id:
            query = query.where(AnalysisReport.chapter_id == chapter_id)
        if analysis_type:
            query = query.where(
                AnalysisReport.analysis_type
                == DIMENSION_ALIASES.get(analysis_type, analysis_type)
            )
        result = await db.execute(query.order_by(AnalysisReport.created_at.desc()))
        reports = list(result.scalars().all())
        latest_reports = []
        seen = set()
        for report in reports:
            key = (report.chapter_id, report.analysis_type)
            if key in seen:
                continue
            seen.add(key)
            latest_reports.append(report)
        return latest_reports

    async def get_report(
        self, db: AsyncSession, report_id: str
    ) -> AnalysisReport | None:
        return await db.get(AnalysisReport, report_id)


consistency_service = ConsistencyService()
