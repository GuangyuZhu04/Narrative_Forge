import io
import json
from datetime import datetime
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZipFile

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.security import decrypt_api_key, encrypt_api_key
from app.db.session import get_db
from app.main import app
from app.models.base import Base


PROJECTS = "/api/v1/projects"
CREATED = datetime(2024, 6, 1, 12, 15, 33, 123456)
UPDATED = datetime(2025, 7, 2, 13, 16, 34, 654321)
IDS = {
    name: str(uuid5(NAMESPACE_URL, f"archive-test/{name}"))
    for name in (
        "project outline volume node character target relationship scene chapter version "
        "report agent discussion message config job llm"
    ).split()
}
AUDIO = b"ID3\x00chapter audio"
SEGMENT = b"ID3\x00segment audio"
COVER = b"\x89PNG\r\n\x1a\ncover"
AVATAR = b"\x89PNG\r\n\x1a\navatar"


def client_state(ids):
    chapter = ids["chapter"]
    return {
        "reading_history": {
            "chapterId": chapter,
            "positions": {chapter: 0.62},
            "bookmarks": [{"id": IDS["chapter"], "chapterId": chapter, "progress": 0.6,
                           "excerpt": "雨巷", "createdAt": 150}],
        },
        "chat_draft": IDS["chapter"],
        "workspace_section": "novel",
        "chapter_drafts": {chapter: "<p>未提交的改稿</p>"},
        "highlight_drafts": {chapter: [{"text": IDS["chapter"], "start": 0, "end": 36}]},
        "discussion_draft": "另一种结局",
        "novel_drafts": {chapter: "移动端改稿"},
        "last_outline_id": ids["outline"],
        "last_chapters": {ids["outline"]: chapter},
    }


def project_rows(ids, name, cover, avatar):
    project, chapter, character = ids["project"], ids["chapter"], ids["character"]
    # The original UUID is also literal user-authored text in several fields.
    literal = IDS["chapter"]
    settings = {"story_state_ledger": {"story_state_deltas": {chapter: {"chapter_id": chapter}}},
                "style_guide": "保留\n换行。"}
    return {
        "projects": [dict(id=project, name=name, description="多年后", genre="悬疑",
                          cover_url=cover, status="completed", word_count_target=158000,
                          settings=json.dumps(settings, ensure_ascii=False))],
        "outlines": [dict(id=ids["outline"], project_id=project, title="四季大纲",
                          description="概要", version=4)],
        "outline_nodes": [
            dict(id=ids["volume"], outline_id=ids["outline"], parent_id=None, node_type="VOLUME",
                 title="卷", summary="卷概述", sort_order=5, metadata=None, llm_generated=False),
            dict(id=ids["node"], outline_id=ids["outline"], parent_id=ids["volume"],
                 node_type="CHAPTER", title="雨", summary="巷中", sort_order=2,
                 metadata={"weather": "rain"}, llm_generated=True),
        ],
        "characters": [
            dict(id=character, project_id=project, name="阿澈", avatar_url=avatar,
                 aliases=["阿水"], basic_info={"职业": "工匠"}, personality={"性格": "内敛"},
                 growth_arc={"最后": "决断"}, biography="往事", setting_collection="雨季",
                 notes=literal, sort_order=5),
            dict(id=ids["target"], project_id=project, name="老人", sort_order=8,
                 avatar_url="https://example.test/头像.png"),
        ],
        "character_relationships": [
            dict(id=ids["relationship"], project_id=project, source_id=character,
                 target_id=ids["target"], relationship_type="MENTOR", description="恩师",
                 intensity=8, start_chapter="初遇", end_chapter=None, metadata={"见证": ["邻居"]})
        ],
        "scenes": [dict(id=ids["scene"], project_id=project, name="灯塔", location="海岸",
                        time="夜", atmosphere="阴冷", description="潮声", details="三层",
                        notes="不要直呼其名", sort_order=3)],
        "chapters": [dict(id=chapter, project_id=project, outline_node_id=ids["node"],
                          title="巷中", content=literal, summary="他的归处", status="revised",
                          highlights=[{"id": "mark", "text": literal, "start": 0, "end": 36}],
                          generation_context={"chapter_id": chapter, "outline_node_id": ids["node"]},
                          sort_order=9, word_count=32)],
        "chapter_versions": [dict(id=ids["version"], chapter_id=chapter, version_number=8,
                                  content="<p>梦里的巷子。</p>", word_count=6, change_summary="重写前")],
        "analysis_reports": [dict(id=ids["report"], project_id=project, chapter_id=chapter,
                                  analysis_type="overall", status="completed", score=89.5,
                                  issues=[{"问题": "时间不合"}], suggestions=["调整一处"],
                                  analysis_context={"reference_chapter_ids": [chapter]})],
        "novel_agent_sessions": [
            dict(id=ids["agent"], project_id=project, mode="chat_generate", name="构思",
                 status="awaiting_input",
                 request_payload={"chat_state": {"execution": {
                     "chapter_contracts_by_id": {chapter: {"chapter_id": chapter}}
                 }}},
                 plan={"actions": [{"chapter_id": f"outline-node:{ids['node']}"}]},
                 result={"backup_version_id": ids["version"]},
                 steps=[{"status": "waiting"}], error_message=None)
        ],
        "novel_discussion_sessions": [dict(id=ids["discussion"], project_id=project, title="讨论",
                                           system_prompt="以编辑身份审阅")],
        "novel_discussion_messages": [dict(id=ids["message"], session_id=ids["discussion"],
                                           role="assistant", content=literal, sort_order=7)],
        "audiobook_configs": [dict(id=ids["config"], project_id=project, narrator_voice="rain",
                                   character_voices={character: "voice-5"},
                                   managed_voices=[{"id": "voice-5"}], deleted_voice_ids=["voice-1"],
                                   speed=1.2, use_ffmpeg=False, custom_request={"method": "POST"},
                                   comfyui_workflow={"node": 8})],
        "audiobook_jobs": [
            dict(id=ids["job"], project_id=project, config_id=ids["config"],
                 script_llm_config_id=IDS["llm"], scope_type="chapter", scope_id=chapter,
                 scope_title="巷中", chapter_ids=[chapter], progress=100, status="completed",
                 processed_chapters=1, total_chapters=1, started_at=CREATED, completed_at=UPDATED,
                 speech_scripts={chapter: {"segments": [{"speaker_id": character, "text": literal}]}},
                 segment_tasks=[{"chapter_id": chapter, "chapter_index": 1, "segment_index": 0,
                                 "voice_id": "voice-5", "status": "completed",
                                 "audio_filename": "segment_0000.mp3"}],
                 output_files=[{"kind": "chapter", "filename": "巷中.mp3", "title": "巷中",
                                "size_bytes": len(AUDIO), "chapter_id": chapter}])
        ],
    }


@pytest_asyncio.fixture
async def archive_db(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://")

    @event.listens_for(engine.sync_engine, "connect")
    def enable_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_db():
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, override_db)
    project = IDS["project"]
    cover = f"/uploads/projects/{project}/cover_123.png"
    avatar = f"/uploads/characters/{project}/{IDS['character']}_123.png"
    audio_dir = Path("data/audiobooks") / project / IDS["job"]
    files = {
        Path("data" + cover): COVER, Path("data" + avatar): AVATAR,
        audio_dir / "巷中.mp3": AUDIO,
        audio_dir / ".segments" / IDS["chapter"] / "segment_0000.mp3": SEGMENT,
    }
    for path, data in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        tables = Base.metadata.tables
        await conn.execute(tables["llm_configs"].insert(), dict(
            id=IDS["llm"], provider="stub", model_name="global-only", base_url="local",
            api_key_encrypted="global-only-key"))
        await conn.execute(tables["system_prompt_settings"].insert(), dict(
            setting_key="global-only", value="global-only-prompt"))
        await conn.execute(tables["projects"].insert(), dict(name="另一本书"))
        for table, rows in project_rows(IDS, "潮声", cover, avatar).items():
            for row in rows:
                await conn.execute(tables[table].insert(), dict(row, created_at=CREATED, updated_at=UPDATED))

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, session_factory
    finally:
        await engine.dispose()


async def export(client, project_id, state=None):
    response = await client.post(f"{PROJECTS}/{project_id}/export", json={
        "format": "nwa", "options": {"client_state": state or {}},
    })
    assert response.status_code == 200
    assert ".nwa" in response.headers["Content-Disposition"]
    return response.content


def manifest(content):
    with ZipFile(io.BytesIO(content)) as archive:
        return json.loads(archive.read("manifest.json"))


async def import_file(client, content, name=None):
    params = {"filename": "潮声.nwa"}
    if name is not None:
        params["project_name"] = name
    return await client.post(f"{PROJECTS}/import", params=params, content=content)


@pytest.mark.asyncio
async def test_full_project_round_trip(archive_db):
    client, session_factory = archive_db
    content = await export(client, IDS["project"], client_state(IDS))
    source = manifest(content)
    assert (source["format"], source["version"]) == ("nwa", 1)
    tables = source["tables"]
    assert set(tables) == set(Base.metadata.tables) - {"llm_configs", "system_prompt_settings"}
    assert [row["name"] for row in tables["projects"]] == ["潮声"]
    for table, rows in tables.items():
        assert rows
        assert set(rows[0]) == set(Base.metadata.tables[table].c.keys())
    seen_ids = {row["id"] for rows in tables.values() for row in rows}
    for name in ("潮声", "另存的潮声"):
        response = await import_file(client, content, None if name == "潮声" else name)
        assert response.status_code == 201, response.text
        payload = response.json()
        project = payload["project"]
        assert (payload["format"], payload["chapter_count"], payload["total_word_count"]) == ("nwa", 1, 32)
        restored = manifest(await export(client, project["id"]))["tables"]
        # Recover test IDs from the copy's own rows and verify every original field in the database.
        copy_ids = {}
        for table, rows in restored.items():
            assert len(rows) == len(tables[table])
            if table == "outline_nodes":
                labels = ["volume" if row["parent_id"] is None else "node" for row in rows]
            elif table == "characters":
                labels = ["character" if row["name"] == "阿澈" else "target" for row in rows]
            else:
                labels = [next(key for key, val in IDS.items() if val == tables[table][0]["id"])]
            for label, row in zip(labels, rows, strict=True):
                assert row["id"] not in seen_ids
                seen_ids.add(row["id"])
                copy_ids[label] = row["id"]
        assert copy_ids["project"] == project["id"]
        assert payload["client_state"] == client_state(copy_ids)
        avatar = next(row["avatar_url"] for row in restored["characters"] if row["name"] == "阿澈")
        assert project["cover_url"].startswith(f"/uploads/projects/{project['id']}/")
        assert avatar.startswith(f"/uploads/characters/{project['id']}/")
        assert Path("data" + project["cover_url"]).read_bytes() == COVER
        assert Path("data" + avatar).read_bytes() == AVATAR
        expected = project_rows(copy_ids, name, project["cover_url"], avatar)
        async with session_factory() as db:
            for table, rows in expected.items():
                model = Base.metadata.tables[table]
                for row in rows:
                    actual = (await db.execute(model.select().where(model.c.id == row["id"]))).mappings().one()
                    for key, value in row.items():
                        if key == "settings":
                            assert json.loads(actual[key]) == json.loads(value)
                        else:
                            assert actual[key] == value, (table, key)
                    assert (actual["created_at"], actual["updated_at"]) == (CREATED, UPDATED)
        audio_dir = Path("data/audiobooks") / project["id"] / copy_ids["job"]
        segment = audio_dir / ".segments" / copy_ids["chapter"] / "segment_0000.mp3"
        assert segment.read_bytes() == SEGMENT
        download = await client.get(f"{PROJECTS}/{project['id']}/audiobook/jobs/{copy_ids['job']}/files/巷中.mp3")
        assert download.status_code == 200 and download.content == AUDIO
    assert manifest(await export(client, IDS["project"], client_state(IDS))) == source


@pytest.mark.asyncio
@pytest.mark.parametrize("damage", ["unknown version", "missing foreign key", "missing media", "invalid bookmarks"])
async def test_invalid_archive_does_not_partially_restore(archive_db, damage):
    client, session_factory = archive_db
    content = await export(client, IDS["project"])
    output = io.BytesIO()
    with ZipFile(io.BytesIO(content)) as source, ZipFile(output, "w") as broken:
        data = manifest(content)
        if damage == "unknown version":
            data["version"] = 999
        if damage == "missing foreign key":
            data["tables"]["novel_discussion_messages"][0]["session_id"] = IDS["llm"]
        if damage == "invalid bookmarks":
            data["client_state"] = {"reading_history": {"bookmarks": [None]}}
        for item in source.infolist():
            if item.filename == "manifest.json":
                broken.writestr(item, json.dumps(data).encode())
            elif damage != "missing media" or source.read(item) != COVER:
                broken.writestr(item, source.read(item))

    async def row_counts():
        async with session_factory() as db:
            return {table.name: await db.scalar(select(func.count()).select_from(table))
                    for table in Base.metadata.tables.values()}

    def files():
        return {path: path.read_bytes() for path in Path("data").rglob("*") if path.is_file()}

    before_counts, before_files = await row_counts(), files()
    response = await import_file(client, output.getvalue())
    assert 400 <= response.status_code < 500
    assert await row_counts() == before_counts
    assert files() == before_files


@pytest.mark.asyncio
async def test_empty_project_with_legacy_plain_text_settings(archive_db):
    client, _ = archive_db
    settings = '旧版写作说明\n  保留空格与 "引号"。'
    created = await client.post(PROJECTS, json={"name": "留白", "settings": settings})
    assert created.status_code == 201
    content = await export(client, created.json()["id"])
    imported = await client.post(
        f"{PROJECTS}/import",
        files={"file": ("空白.nwa", content, "application/octet-stream")},
    )
    assert imported.status_code == 201, imported.text
    payload = imported.json()
    assert payload["project"]["settings"] == settings
    assert payload["chapter_count"] == payload["total_word_count"] == 0


@pytest.mark.asyncio
async def test_import_keeps_project_credentials_and_checkpoints_without_global_model(archive_db):
    client, session_factory = archive_db
    configs = Base.metadata.tables["audiobook_configs"]
    jobs = Base.metadata.tables["audiobook_jobs"]
    models = Base.metadata.tables["llm_configs"]
    encrypted = encrypt_api_key("local-tts-test-key")
    async with session_factory.begin() as db:
        await db.execute(configs.update().where(configs.c.id == IDS["config"]).values(api_key_encrypted=encrypted))
        await db.execute(jobs.update().where(jobs.c.id == IDS["job"]).values(status="processing", progress=49))

    content = await export(client, IDS["project"])
    with ZipFile(io.BytesIO(content)) as archive:
        data = archive.read("manifest.json")
        assert b"local-tts-test-key" not in data
        assert b"global-only-key" not in data
    async with session_factory.begin() as db:
        await db.execute(models.delete().where(models.c.id == IDS["llm"]))

    response = await import_file(client, content)
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["warnings"]
    project = result["project"]["id"]
    async with session_factory() as db:
        config = (await db.execute(configs.select().where(configs.c.project_id == project))).mappings().one()
        job = (await db.execute(jobs.select().where(jobs.c.project_id == project))).mappings().one()
        assert decrypt_api_key(config["api_key_encrypted"]) == "local-tts-test-key"
        assert job["script_llm_config_id"] is None and job["config_id"] == config["id"]
        assert job["progress"] == 49 and job["segment_tasks"][0]["status"] == "completed"
        assert job["status"] == "snapshot_processing"
        assert await db.scalar(select(func.count()).select_from(models)) == 0
