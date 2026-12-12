"""Versioned, single-project archives shared by the desktop, web and mobile apps."""

import json
import math
import zipfile
import zlib
from contextlib import ExitStack
from datetime import datetime
from graphlib import CycleError, TopologicalSorter
from typing import BinaryIO
from uuid import uuid4

from sqlalchemy import JSON, select
from sqlalchemy.exc import DataError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.core.security import decrypt_api_key
from app.models.agent_session import NovelAgentSession
from app.models.analysis import AnalysisReport
from app.models.audiobook import AudiobookConfig, AudiobookJob
from app.models.chapter import Chapter, ChapterVersion
from app.models.character import Character, CharacterRelationship
from app.models.discussion import NovelDiscussionMessage, NovelDiscussionSession
from app.models.llm_config import LLMConfig
from app.models.outline import Outline, OutlineNode
from app.models.project import Project
from app.models.scene import Scene
from app.schemas.project import NovelImportResponse, ProjectResponse
from app.services.novel_agent_continue_service import OUTLINE_CHAPTER_TARGET_PREFIX
from app.services.project_archive_assets import export_assets, restore_assets


MAX_ARCHIVE_BYTES = 8 * 1024**3
MAX_MANIFEST_BYTES = 256 * 1024**2
MAX_ENTRIES = 100_000

# Ownership and insertion order. Only three tables are owned indirectly.
TABLES = {
    model.__tablename__: model.__table__
    for model in (
        Project, Outline, OutlineNode, Chapter, ChapterVersion, Character,
        CharacterRelationship, Scene, AnalysisReport, NovelDiscussionSession,
        NovelDiscussionMessage, NovelAgentSession, AudiobookConfig, AudiobookJob,
    )
}
PARENTS = {
    "outline_nodes": (OutlineNode.outline_id, Outline),
    "chapter_versions": (ChapterVersion.chapter_id, Chapter),
    "novel_discussion_messages": (NovelDiscussionMessage.session_id, NovelDiscussionSession),
}


class ArchiveError(ValueError):
    pass


async def _read_project(db: AsyncSession, project_id: str) -> dict:
    tables = {}
    # A SAVEPOINT establishes an actual SQLite read snapshot even in the
    # sqlite3 driver's legacy transaction mode, where SELECT does not begin one.
    async with db.begin_nested():
        for name, table in TABLES.items():
            if name == "projects":
                scope = table.c.id == project_id
            elif name in PARENTS:
                column, parent = PARENTS[name]
                scope = column.in_(select(parent.id).where(parent.project_id == project_id))
            else:
                scope = table.c.project_id == project_id
            rows = (await db.execute(select(table).where(scope))).mappings()
            tables[name] = [dict(row) for row in rows]
    return tables


def _validate_graph(tables: dict, *, clean_stale_links: bool = False) -> int:
    if len(tables["projects"]) != 1 or len(tables["audiobook_configs"]) > 1:
        raise ArchiveError("项目包必须包含一个项目，每个项目最多一份有声书配置")
    ids = {}
    seen = set()
    for name, rows in tables.items():
        ids[name] = {row["id"] for row in rows}
        if "" in ids[name] or len(ids[name]) != len(rows) or seen.intersection(ids[name]):
            raise ArchiveError("项目包记录 ID 为空或重复")
        seen.update(ids[name])

    stale = 0
    for name, table in TABLES.items():
        for fk in table.foreign_keys:
            target = fk.column.table.name
            if target == "llm_configs":
                continue  # This is an installation setting, resolved on import.
            key = fk.parent.name
            for row in tables[name]:
                value = row[key]
                if value is None or value in ids[target]:
                    continue
                if clean_stale_links and fk.ondelete == "SET NULL":
                    # Older SQLite installations did not enforce ON DELETE.
                    row[key] = None
                    stale += 1
                    continue
                raise ArchiveError(f"项目包中的 {name}.{key} 引用了项目外的记录")

    nodes = {row["id"]: row for row in tables["outline_nodes"]}
    graph = TopologicalSorter()
    for node_id, node in nodes.items():
        parent = node["parent_id"]
        if parent and nodes[parent]["outline_id"] != node["outline_id"]:
            raise ArchiveError("大纲节点的父节点属于另一份大纲")
        graph.add(node_id, *([parent] if parent else []))
    try:
        tables["outline_nodes"] = [nodes[node_id] for node_id in graph.static_order()]
    except CycleError as exc:
        raise ArchiveError("大纲节点包含循环引用") from exc
    return stale


def _check_zip_index(archive: zipfile.ZipFile):
    entries = archive.infolist()
    if len(entries) > MAX_ENTRIES or sum(item.file_size for item in entries) > MAX_ARCHIVE_BYTES:
        raise ArchiveError("项目包展开后过大或附件数量超限")
    if len({item.filename for item in entries}) != len(entries):
        raise ArchiveError("项目包包含重名文件")
    for item in entries:
        if item.flag_bits & 1 or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ArchiveError("项目包的附件加密或压缩方式不受支持")
        if item.filename != "manifest.json" and not item.filename.startswith("assets/"):
            raise ArchiveError("项目包包含无法识别的文件")
    if "manifest.json" not in archive.namelist():
        raise ArchiveError("项目包缺少 manifest.json 清单")
    if archive.getinfo("manifest.json").file_size > MAX_MANIFEST_BYTES:
        raise ArchiveError("项目包的数据清单超过 256 MiB")


async def export_archive(
    db: AsyncSession, project_id: str, client_state: dict, output: BinaryIO,
) -> None:
    _client_state(client_state, {})
    tables = await _read_project(db, project_id)
    await run_in_threadpool(_write_archive, output, tables, project_id, client_state)


def _write_archive(output: BinaryIO, tables: dict, project_id: str, client_state: dict):
    stale = _validate_graph(tables, clean_stale_links=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        missing = export_assets(archive, tables, project_id)
        manifest = {
            "format": "nwa", "version": 1, "tables": tables, "client_state": client_state,
            "missing_assets": missing, "detached_links": stale,
        }
        archive.writestr("manifest.json", json.dumps(
            manifest, ensure_ascii=False, allow_nan=False, separators=(",", ":"),
            default=datetime.isoformat,
        ).encode("utf-8"))
        _check_zip_index(archive)
    if output.tell() > MAX_ARCHIVE_BYTES:
        raise ArchiveError("项目包超过 8 GiB")
    output.seek(0)


def _decode_tables(manifest: dict) -> dict:
    tables = manifest.get("tables")
    if not isinstance(tables, dict) or tables.keys() != TABLES.keys():
        raise ArchiveError("项目包中的数据表不完整")
    for name, table in TABLES.items():
        columns = set(table.c.keys())
        if not isinstance(tables[name], list):
            raise ArchiveError(f"项目包中的 {name} 不是记录列表")
        for row in tables[name]:
            if not isinstance(row, dict) or row.keys() != columns:
                raise ArchiveError(f"项目包中的 {name} 字段不完整")
            for column in table.c:
                key = column.name
                value = row[key]
                if isinstance(column.type, JSON) or (column.nullable and value is None):
                    continue
                expected = column.type.python_type
                if expected is datetime and isinstance(value, str):
                    row[key] = datetime.fromisoformat(value)
                elif expected is float and type(value) in (float, int) and math.isfinite(value):
                    continue
                elif expected is int and type(value) is int and not -(2**63) <= value < 2**63:
                    raise ArchiveError(f"项目包中的 {name}.{key} 超过整数范围")
                elif type(value) is not expected:
                    raise ArchiveError(f"项目包中的 {name}.{key} 类型无效")
    _validate_graph(tables)
    return tables


# Structured references used by writing contexts, Agent checkpoints, TTS
# scripts, and device-local reading state. Never substitute inside prose.
_ID_FIELDS = {
    "id", "parent_id", "source_id", "target_id", "speaker_id", "scope_id",
    "chapterId", "start_chapter", "end_chapter", "characters", "scene_focus",
    "chapter_character_refs",
}
_ID_SUFFIXES = tuple(
    noun + ending for noun in ("project", "chapter", "outline", "node", "character",
                              "scene", "session", "version", "report")
    for ending in ("_id", "_ids")
)
_KEYED_BY_ID = {
    "chapter_contracts_by_id", "story_state_deltas", "speech_scripts", "character_voices",
}

# Only project-owned reference-bearing JSON is traversed. Provider workflows,
# voice IDs, highlight IDs and arbitrary character profiles are opaque payloads.
_STRUCTURED_FIELDS = {
    "metadata", "generation_context", "analysis_context", "request_payload", "plan",
    "result", "steps", "issues", "suggestions", "character_voices", "chapter_ids",
    "speech_scripts", "segment_tasks", "output_files",
}


def _remap(value, ids: dict, field: str):
    if isinstance(value, dict):
        return {
            (ids.get(key, key) if field in _KEYED_BY_ID else key): _remap(item, ids, key)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_remap(item, ids, field) for item in value]
    if isinstance(value, str) and (field in _ID_FIELDS or field.endswith(_ID_SUFFIXES)):
        return ids.get(value, value)
    return value


def _client_state(state, ids: dict) -> dict:
    """Re-key per-device state while keeping draft text and bookmark/mark IDs opaque."""
    if not isinstance(state, dict):
        raise ArchiveError("项目包中的本地数据格式无效")
    result = dict(state)
    for field in ("chat_draft", "discussion_draft", "workspace_section", "last_outline_id"):
        if field in state and not isinstance(state[field], str):
            raise ArchiveError(f"项目包中的 {field} 格式无效")
    if "last_outline_id" in state:
        result["last_outline_id"] = ids.get(state["last_outline_id"], state["last_outline_id"])
    for field in ("chapter_drafts", "novel_drafts", "highlight_drafts", "last_chapters"):
        if field not in state:
            continue
        if not isinstance(state[field], dict):
            raise ArchiveError(f"项目包中的 {field} 格式无效")
        mapped = {}
        for key, value in state[field].items():
            if field == "highlight_drafts":
                if not isinstance(value, list) or not all(isinstance(mark, dict) for mark in value):
                    raise ArchiveError("项目包中的高亮草稿格式无效")
            elif not isinstance(value, str):
                raise ArchiveError(f"项目包中的 {field} 内容无效")
            mapped[ids.get(key, key)] = ids.get(value, value) if field == "last_chapters" else value
        result[field] = mapped
    if "reading_history" in state:
        history = state["reading_history"]
        if not isinstance(history, dict) or not isinstance(history.get("positions", {}), dict):
            raise ArchiveError("项目包中的阅读进度格式无效")
        bookmarks = history.get("bookmarks", [])
        if not isinstance(history.get("chapterId", ""), str):
            raise ArchiveError("项目包中的阅读章节格式无效")
        if not isinstance(bookmarks, list) or not all(
            isinstance(mark, dict) and isinstance(mark.get("chapterId"), str)
            for mark in bookmarks
        ):
            raise ArchiveError("项目包中的阅读书签格式无效")
        history = dict(history)
        if "positions" in history:
            history["positions"] = {ids.get(k, k): v for k, v in history["positions"].items()}
        if "chapterId" in history:
            history["chapterId"] = ids.get(history["chapterId"], history["chapterId"])
        if "bookmarks" in history:
            history["bookmarks"] = [
                {**mark, "chapterId": ids.get(mark["chapterId"], mark["chapterId"])}
                for mark in bookmarks
            ]
        result["reading_history"] = history
    return result


def _restore_row(table, row, ids):
    result = dict(row)
    for col in table.c:
        key = col.name
        value = row[key]
        if key == "id" or (col.foreign_keys and key != "script_llm_config_id"):
            result[key] = ids[value] if value is not None else None
        elif key in _STRUCTURED_FIELDS or key in {"scope_id", "start_chapter", "end_chapter"}:
            result[key] = _remap(value, ids, key)
        elif table.name == "projects" and key == "settings" and value:
            try:
                settings = json.loads(value)
            except ValueError:
                continue  # Early projects stored free-form text here.
            mapped = _remap(settings, ids, key)
            if mapped != settings:
                result[key] = json.dumps(mapped, ensure_ascii=False)
    return result


def _read_manifest(archive: zipfile.ZipFile):
    _check_zip_index(archive)

    def invalid_number(value):
        raise ArchiveError("项目包中的数字格式无效")

    manifest = json.loads(archive.read("manifest.json"), parse_constant=invalid_number)
    if not isinstance(manifest, dict) or manifest.get("format") != "nwa":
        raise ArchiveError("无法识别此项目包格式")
    if type(manifest.get("version")) is not int or manifest["version"] != 1:
        raise ArchiveError("当前软件不支持此项目包版本")
    return manifest, _decode_tables(manifest)


async def _restore(db: AsyncSession, archive: zipfile.ZipFile, project_name: str | None):
    manifest, tables = await run_in_threadpool(_read_manifest, archive)
    ids = {row["id"]: str(uuid4()) for rows in tables.values() for row in rows}
    # Continue plans can refer to a chapter before its Chapter row exists.
    prefix = OUTLINE_CHAPTER_TARGET_PREFIX
    for node in tables["outline_nodes"]:
        ids[prefix + node["id"]] = prefix + ids[node["id"]]
    project_row = tables["projects"][0]
    source_id = project_row["id"]
    if project_name and project_name.strip():
        if len(project_name.strip()) > 200:
            raise ArchiveError("项目名称最多 200 个字符")
        project_row["name"] = project_name.strip()
    client_state = _client_state(manifest.get("client_state", {}), ids)
    warnings = []
    if manifest.get("detached_links"):
        warnings.append("源项目中已有失效关联，相关记录已保留并解除失效关联。")
    missing = manifest.get("missing_assets", [])
    if missing:
        warnings.append(f"源项目导出时已有 {len(missing)} 个附件缺失。")
    jobs = tables["audiobook_jobs"]
    for job in jobs:
        if job["status"] in {"queued", "processing"}:
            # The startup worker resumes those two states automatically. A copy
            # keeps the checkpoint without submitting another paid synthesis.
            job["status"] = "snapshot_" + job["status"]
    if any(job["status"].startswith("snapshot_") for job in jobs):
        warnings.append("进行中的有声书任务已保存为历史快照。需要继续合成时，可手动新建任务。")
    for config in tables["audiobook_configs"]:
        if config["api_key_encrypted"]:
            try:
                await run_in_threadpool(decrypt_api_key, config["api_key_encrypted"])
            except Exception:
                warnings.append("本机无法解密备份中的有声书 API Key，使用合成功能前请重新填写。")
    model_ids = {job["script_llm_config_id"] for job in jobs if job["script_llm_config_id"]}
    if model_ids:
        available = set(await db.scalars(select(LLMConfig.id).where(LLMConfig.id.in_(model_ids))))
        if model_ids - available:
            warnings.append("本机缺少部分有声书任务使用的全局模型配置，历史任务和音频已保留。")
            for job in jobs:
                if job["script_llm_config_id"] not in available:
                    job["script_llm_config_id"] = None

    with ExitStack() as stack:
        # Enter on a worker thread so extracting a large audiobook does not
        # block the API. The stack unwinds on cancellation and commit failures.
        await run_in_threadpool(
            stack.enter_context, restore_assets(archive, tables, ids, source_id, missing_assets=missing)
        )
        for name, table in TABLES.items():
            rows = [_restore_row(table, row, ids) for row in tables[name]]
            if rows:
                await db.execute(table.insert(), rows)
        project = await db.get(Project, ids[source_id])
        response = NovelImportResponse(
            project=ProjectResponse.model_validate(project),
            chapter_count=len(tables["chapters"]),
            total_word_count=sum(row["word_count"] for row in tables["chapters"]),
            format="nwa", warnings=warnings, client_state=client_state,
        )
        await db.commit()
    return response


async def import_archive(db: AsyncSession, file: BinaryIO, project_name: str | None):
    try:
        with zipfile.ZipFile(file) as archive:
            return await _restore(db, archive, project_name)
    except ArchiveError:
        raise
    except (DataError, IntegrityError) as exc:
        raise ArchiveError("项目包中的记录违反数据库约束") from exc
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError, zipfile.BadZipFile,
            EOFError, NotImplementedError, zlib.error) as exc:
        raise ArchiveError(f"无法读取项目包：{exc}") from exc
    finally:
        if db.in_transaction():
            await db.rollback()
