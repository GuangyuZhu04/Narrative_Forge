import io
import json
import zipfile

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.db.session import get_db
from app.main import app
from app.models.base import Base
from app.services.novel_import_service import NovelImportError, novel_import_service


def build_epub() -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr("mimetype", "application/epub+zip")
        archive.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
            <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
              <rootfiles>
                <rootfile full-path="OEBPS/content.opf"
                  media-type="application/oebps-package+xml" />
              </rootfiles>
            </container>""",
        )
        archive.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="UTF-8"?>
            <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
              <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
                <dc:title>雾港来信</dc:title>
                <dc:creator>测试作者</dc:creator>
                <dc:description>一段关于归乡的故事。</dc:description>
              </metadata>
              <manifest>
                <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"
                  properties="nav" />
                <item id="chapter-1" href="text/chapter-1.xhtml"
                  media-type="application/xhtml+xml" />
                <item id="chapter-2" href="text/chapter-2.xhtml"
                  media-type="application/xhtml+xml" />
                <item id="cover" href="images/cover.png" media-type="image/png"
                  properties="cover-image" />
              </manifest>
              <spine>
                <itemref idref="nav" />
                <itemref idref="chapter-1" />
                <itemref idref="chapter-2" />
              </spine>
            </package>""",
        )
        archive.writestr(
            "OEBPS/nav.xhtml",
            "<html><body><nav><p>目录</p></nav></body></html>",
        )
        archive.writestr(
            "OEBPS/text/chapter-1.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><body>
              <h1>第一章 雨夜</h1><p>林舟在雨里收到一封信。</p>
            </body></html>""",
        )
        archive.writestr(
            "OEBPS/text/chapter-2.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><body>
              <h1>第二章 归港</h1><p>旧船终于靠岸。</p>
            </body></html>""",
        )
        archive.writestr("OEBPS/images/cover.png", b"\x89PNG\r\n\x1a\ncover")
    return output.getvalue()


@pytest_asyncio.fixture
async def client(tmp_path):
    database_path = tmp_path / "novel-import.db"
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{database_path.as_posix()}",
        connect_args={"check_same_thread": False},
    )
    session_factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False
    )

    async def override_get_db():
        async with session_factory() as session:
            yield session

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as test_client:
        yield test_client
    app.dependency_overrides.pop(get_db, None)
    await engine.dispose()


def test_txt_parser_supports_gb18030_and_common_chapter_titles():
    source = "第一章 风起\r\n江面起了雾。\r\n\r\n第二章 夜航\r\n船驶入夜色。"

    parsed = novel_import_service.parse("雾港.txt", source.encode("gb18030"))

    assert parsed.title == "雾港"
    assert [chapter.title for chapter in parsed.chapters] == ["第一章 风起", "第二章 夜航"]
    assert parsed.chapters[0].content == "江面起了雾。"
    assert parsed.chapters[1].content == "船驶入夜色。"


def test_txt_without_headings_is_imported_as_one_chapter():
    parsed = novel_import_service.parse("短篇.txt", "只有一段完整正文。".encode())

    assert len(parsed.chapters) == 1
    assert parsed.chapters[0].title == "短篇"
    assert parsed.chapters[0].content == "只有一段完整正文。"


def test_epub_parser_uses_metadata_spine_and_cover():
    parsed = novel_import_service.parse("fallback.epub", build_epub())

    assert parsed.title == "雾港来信"
    assert parsed.author == "测试作者"
    assert parsed.description == "一段关于归乡的故事。"
    assert [chapter.title for chapter in parsed.chapters] == ["第一章 雨夜", "第二章 归港"]
    assert parsed.chapters[0].content == "林舟在雨里收到一封信。"
    assert parsed.cover_extension == ".png"
    assert parsed.cover_content and parsed.cover_content.startswith(b"\x89PNG")


def test_invalid_epub_is_rejected():
    with pytest.raises(NovelImportError, match="EPUB 文件已损坏"):
        novel_import_service.parse("broken.epub", b"not-a-zip")


@pytest.mark.anyio
async def test_import_endpoint_creates_project_outline_and_linked_chapters(client: AsyncClient):
    source = "第一章 初见\n她推开旧书店的门。\n\n第二章 密信\n信封上没有署名。"
    response = await client.post(
        "/api/v1/projects/import",
        params={"filename": "source.txt", "project_name": "自定义书名"},
        content=source.encode("utf-8"),
        headers={"Content-Type": "text/plain"},
    )

    assert response.status_code == 201
    payload = response.json()
    assert payload["project"]["name"] == "自定义书名"
    assert payload["chapter_count"] == 2
    assert payload["total_word_count"] > 0
    assert payload["format"] == "txt"

    project_id = payload["project"]["id"]
    settings = json.loads(payload["project"]["settings"])
    assert settings["import"]["source_filename"] == "source.txt"

    chapters_response = await client.get(f"/api/v1/projects/{project_id}/chapters")
    chapters = chapters_response.json()["data"]
    assert [chapter["title"] for chapter in chapters] == ["第一章 初见", "第二章 密信"]
    assert all(chapter["status"] == "completed" for chapter in chapters)

    outlines_response = await client.get(f"/api/v1/projects/{project_id}/outlines")
    outline = outlines_response.json()["data"][0]
    tree_response = await client.get(
        f"/api/v1/projects/{project_id}/outlines/{outline['id']}/tree"
    )
    nodes = tree_response.json()["tree"]
    assert [node["title"] for node in nodes] == ["第一章 初见", "第二章 密信"]
    assert [chapter["outline_node_id"] for chapter in chapters] == [
        node["id"] for node in nodes
    ]


@pytest.mark.anyio
async def test_import_endpoint_accepts_standard_multipart_upload(client: AsyncClient):
    response = await client.post(
        "/api/v1/projects/import",
        files={"file": ("multipart.txt", "第一章\n正文内容。".encode(), "text/plain")},
        data={"project_name": "表单书名"},
    )

    assert response.status_code == 201
    assert response.json()["project"]["name"] == "表单书名"
    assert response.json()["chapter_count"] == 1


@pytest.mark.anyio
async def test_import_endpoint_rejects_unsupported_files_without_creating_project(
    client: AsyncClient,
):
    response = await client.post(
        "/api/v1/projects/import",
        params={"filename": "story.pdf"},
        content=b"not a novel",
    )

    assert response.status_code == 400
    assert "仅支持 TXT、EPUB" in response.json()["detail"]
    projects_response = await client.get("/api/v1/projects")
    assert projects_response.json()["total"] == 0
