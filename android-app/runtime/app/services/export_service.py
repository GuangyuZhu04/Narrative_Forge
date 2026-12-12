import io
import re
import zipfile
from abc import ABC, abstractmethod
from xml.etree import ElementTree as ET

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.models.chapter import Chapter
from app.models.character import Character

PLATFORM_EXPORT_CONFIG = {
    "fanqie": {
        "platform_name": "番茄小说",
        "target_url": "https://fanqienovel.com/main/writer/book-manage",
    },
    "qidian": {
        "platform_name": "起点作家专区",
        "target_url": "https://write.qq.com/",
    },
}


class BaseExporter(ABC):
    @abstractmethod
    async def export(
        self, db: AsyncSession, project_id: str, options: dict | None = None
    ) -> bytes: ...


class TxtExporter(BaseExporter):
    async def export(
        self, db: AsyncSession, project_id: str, options: dict | None = None
    ) -> bytes:
        project = await db.get(Project, project_id)
        chapters = (
            await db.execute(
                select(Chapter)
                .where(Chapter.project_id == project_id)
                .order_by(Chapter.sort_order)
            )
        ).scalars().all()
        buf = io.StringIO()
        buf.write(f"{project.name}\n{'=' * 40}\n\n")
        if options and options.get("include_outline"):
            buf.write("[大纲]\n\n")
        if options and options.get("include_characters"):
            characters = (
                await db.execute(
                    select(Character).where(
                        Character.project_id == project_id
                    ).order_by(
                        Character.sort_order, Character.created_at, Character.id
                    )
                )
            ).scalars().all()
            buf.write("[人物档案]\n")
            for c in characters:
                buf.write(f"  {c.name}\n")
                if c.biography:
                    buf.write(f"    人物小传：{c.biography}\n")
            buf.write("\n")
        for ch in chapters:
            buf.write(
                f"第{ch.sort_order + 1}章 {ch.title}\n{'-' * 30}\n\n{ch.content or ''}\n\n"
            )
        return buf.getvalue().encode("utf-8")


class MarkdownExporter(BaseExporter):
    async def export(
        self, db: AsyncSession, project_id: str, options: dict | None = None
    ) -> bytes:
        project = await db.get(Project, project_id)
        chapters = (
            await db.execute(
                select(Chapter)
                .where(Chapter.project_id == project_id)
                .order_by(Chapter.sort_order)
            )
        ).scalars().all()
        buf = io.StringIO()
        buf.write(f"# {project.name}\n\n> {project.description or ''}\n\n")
        if options and options.get("include_characters"):
            characters = (
                await db.execute(
                    select(Character).where(
                        Character.project_id == project_id
                    ).order_by(
                        Character.sort_order, Character.created_at, Character.id
                    )
                )
            ).scalars().all()
            buf.write("## 人物档案\n\n")
            for c in characters:
                buf.write(f"- **{c.name}**\n")
                if c.biography:
                    buf.write(f"  - 人物小传：{c.biography}\n")
            buf.write("\n")
        for ch in chapters:
            buf.write(
                f"## 第{ch.sort_order + 1}章 {ch.title}\n\n{ch.content or ''}\n\n"
            )
        return buf.getvalue().encode("utf-8")


class DocxExporter(BaseExporter):
    """Write a Word document using only Android's bundled Python standard library."""

    WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
    OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"

    @classmethod
    def _word(cls, name: str) -> str:
        return f"{{{cls.WORD_NS}}}{name}"

    @staticmethod
    def _xml_text(value: str) -> str:
        # XML 1.0 excludes NUL, most control characters and unpaired surrogates.
        # Preserve Chinese, supplementary characters, tabs and line breaks.
        return "".join(
            char
            for char in value
            if char in "\t\n\r"
            or "\u0020" <= char <= "\ud7ff"
            or "\ue000" <= char <= "\ufffd"
            or "\U00010000" <= char <= "\U0010ffff"
        )

    @classmethod
    def _paragraph(cls, body: ET.Element, text: str, style: str = "Normal") -> None:
        paragraph = ET.SubElement(body, cls._word("p"))
        props = ET.SubElement(paragraph, cls._word("pPr"))
        ET.SubElement(props, cls._word("pStyle"), {cls._word("val"): style})
        if style != "Normal":
            ET.SubElement(props, cls._word("keepNext"))
        run = ET.SubElement(paragraph, cls._word("r"))
        node = ET.SubElement(
            run,
            cls._word("t"),
            {"{http://www.w3.org/XML/1998/namespace}space": "preserve"},
        )
        node.text = cls._xml_text(text)

    @classmethod
    def _styles(cls) -> ET.Element:
        styles = ET.Element(cls._word("styles"))
        for style_id, name, size in (
            ("Normal", "Normal", "24"),
            ("Title", "Title", "40"),
            ("Heading1", "heading 1", "32"),
        ):
            attributes = {cls._word("type"): "paragraph", cls._word("styleId"): style_id}
            if style_id == "Normal":
                attributes[cls._word("default")] = "1"
            style = ET.SubElement(styles, cls._word("style"), attributes)
            ET.SubElement(style, cls._word("name"), {cls._word("val"): name})
            if style_id != "Normal":
                ET.SubElement(style, cls._word("basedOn"), {cls._word("val"): "Normal"})
                ET.SubElement(style, cls._word("next"), {cls._word("val"): "Normal"})
            paragraph = ET.SubElement(style, cls._word("pPr"))
            ET.SubElement(paragraph, cls._word("spacing"), {
                cls._word("after"): "160", cls._word("line"): "360",
                cls._word("lineRule"): "auto",
            })
            if style_id == "Heading1":
                ET.SubElement(paragraph, cls._word("outlineLvl"), {cls._word("val"): "0"})
            run = ET.SubElement(style, cls._word("rPr"))
            ET.SubElement(run, cls._word("rFonts"), {
                cls._word("ascii"): "Calibri", cls._word("hAnsi"): "Calibri",
                cls._word("eastAsia"): "SimSun",
            })
            if style_id != "Normal":
                ET.SubElement(run, cls._word("b"))
            ET.SubElement(run, cls._word("sz"), {cls._word("val"): size})
            ET.SubElement(run, cls._word("lang"), {
                cls._word("val"): "zh-CN", cls._word("eastAsia"): "zh-CN",
            })
        return styles

    async def export(
        self, db: AsyncSession, project_id: str, options: dict | None = None
    ) -> bytes:
        project = await db.get(Project, project_id)
        chapters = (
            await db.execute(
                select(Chapter)
                .where(Chapter.project_id == project_id)
                .order_by(Chapter.sort_order)
            )
        ).scalars().all()
        document = ET.Element(self._word("document"))
        body = ET.SubElement(document, self._word("body"))
        self._paragraph(body, project.name, "Title")
        for ch in chapters:
            self._paragraph(body, f"第{ch.sort_order + 1}章 {ch.title}", "Heading1")
            for para in (ch.content or "").split("\n"):
                if para.strip():
                    self._paragraph(body, para)
        section = ET.SubElement(body, self._word("sectPr"))
        ET.SubElement(section, self._word("pgSz"), {
            self._word("w"): "11906", self._word("h"): "16838",
        })
        ET.SubElement(section, self._word("pgMar"), {
            self._word(edge): "1440" for edge in ("top", "right", "bottom", "left")
        })

        content_types = ET.Element(f"{{{self.CONTENT_NS}}}Types")
        for extension, content_type in (
            ("rels", "application/vnd.openxmlformats-package.relationships+xml"),
            ("xml", "application/xml"),
        ):
            ET.SubElement(content_types, f"{{{self.CONTENT_NS}}}Default", {
                "Extension": extension, "ContentType": content_type,
            })
        for part, kind in (("document", "document.main"), ("styles", "styles")):
            ET.SubElement(content_types, f"{{{self.CONTENT_NS}}}Override", {
                "PartName": f"/word/{part}.xml",
                "ContentType": f"application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml",
            })
        package_rels = ET.Element(f"{{{self.REL_NS}}}Relationships")
        ET.SubElement(package_rels, f"{{{self.REL_NS}}}Relationship", {
            "Id": "rId1", "Type": f"{self.OFFICE_REL_NS}/officeDocument",
            "Target": "word/document.xml",
        })
        document_rels = ET.Element(f"{{{self.REL_NS}}}Relationships")
        ET.SubElement(document_rels, f"{{{self.REL_NS}}}Relationship", {
            "Id": "rId1", "Type": f"{self.OFFICE_REL_NS}/styles", "Target": "styles.xml",
        })
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, root in (
                ("[Content_Types].xml", content_types),
                ("_rels/.rels", package_rels),
                ("word/document.xml", document),
                ("word/styles.xml", self._styles()),
                ("word/_rels/document.xml.rels", document_rels),
            ):
                archive.writestr(name, ET.tostring(root, encoding="utf-8", xml_declaration=True))
        return buf.getvalue()


EXPORTER_MAP = {
    "txt": TxtExporter,
    "markdown": MarkdownExporter,
    "docx": DocxExporter,
}


class ExportService:
    async def export_project(
        self,
        db: AsyncSession,
        project_id: str,
        format: str,
        options: dict | None = None,
    ) -> tuple[bytes, str, str]:
        exporter_cls = EXPORTER_MAP.get(format, TxtExporter)
        exporter = exporter_cls()
        content = await exporter.export(db, project_id, options)
        project = await db.get(Project, project_id)

        content_type_map = {
            "txt": "text/plain; charset=utf-8",
            "markdown": "text/markdown; charset=utf-8",
            "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "pdf": "application/pdf",
        }
        ext_map = {"txt": ".txt", "markdown": ".md", "docx": ".docx", "pdf": ".pdf"}

        filename = f"{project.name}{ext_map.get(format, '.txt')}"
        content_type = content_type_map.get(format, "text/plain; charset=utf-8")
        return content, filename, content_type

    async def export_platform(
        self,
        db: AsyncSession,
        project_id: str,
        platform: str,
        options: dict | None = None,
    ) -> dict:
        platform_key = platform.lower()
        config = PLATFORM_EXPORT_CONFIG[platform_key]
        project = await db.get(Project, project_id)
        chapters = (
            await db.execute(
                select(Chapter)
                .where(Chapter.project_id == project_id)
                .order_by(Chapter.sort_order, Chapter.created_at, Chapter.id)
            )
        ).scalars().all()

        chapter_items = []
        empty_content_count = 0
        draft_count = 0
        for chapter in chapters:
            content = self._normalize_text(chapter.content or "")
            if not content:
                empty_content_count += 1
            if chapter.status == "draft":
                draft_count += 1

            word_count = chapter.word_count or self._count_visible_chars(content)
            chapter_items.append(
                {
                    "title": self._chapter_title(chapter),
                    "content": content,
                    "word_count": word_count,
                    "sort_order": chapter.sort_order,
                    "status": chapter.status,
                }
            )

        warnings = []
        if not chapter_items:
            warnings.append("当前项目没有可导出的章节")
        if empty_content_count:
            warnings.append(f"{empty_content_count} 个章节暂无正文")
        if draft_count:
            warnings.append(f"{draft_count} 个章节仍为草稿状态")

        clipboard_text = self._build_platform_clipboard_text(
            project,
            chapter_items,
            options or {},
        )
        return {
            "platform": platform_key,
            "platform_name": config["platform_name"],
            "target_url": config["target_url"],
            "project_name": project.name,
            "chapter_count": len(chapter_items),
            "total_word_count": sum(item["word_count"] for item in chapter_items),
            "clipboard_text": clipboard_text,
            "chapters": chapter_items,
            "warnings": warnings,
        }

    def _build_platform_clipboard_text(
        self,
        project: Project,
        chapters: list[dict],
        options: dict,
    ) -> str:
        include_project_header = options.get("include_project_header", True)
        parts = []
        if include_project_header:
            parts.append(f"《{project.name}》")
            description = self._normalize_text(project.description or "")
            if description:
                parts.append(description)

        for chapter in chapters:
            title = chapter["title"]
            content = chapter["content"]
            parts.append(f"{title}\n\n{content}".strip())

        return "\n\n".join(part for part in parts if part)

    @staticmethod
    def _chapter_title(chapter: Chapter) -> str:
        title = (chapter.title or "").strip()
        return title or f"第{chapter.sort_order + 1}章"

    @staticmethod
    def _normalize_text(text: str) -> str:
        normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
        return "\n".join(line.rstrip() for line in normalized.split("\n"))

    @staticmethod
    def _count_visible_chars(text: str) -> int:
        return len(re.findall(r"\S", text or ""))


export_service = ExportService()
