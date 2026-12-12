from __future__ import annotations

import io
import json
import posixpath
import re
import shutil
import zipfile
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.parse import unquote
from xml.etree import ElementTree

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.chapter import Chapter
from app.models.outline import Outline, OutlineNode
from app.models.project import Project


MAX_IMPORT_BYTES = 50 * 1024 * 1024
MAX_EPUB_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
MAX_EPUB_ENTRIES = 5000
MAX_EPUB_DOCUMENT_BYTES = 20 * 1024 * 1024
PROJECT_COVER_ROOT = Path("data/uploads/projects")

SUPPORTED_FORMATS = {".txt": "txt", ".epub": "epub"}
IMAGE_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}

_CHINESE_NUMBER = (
    r"0-9０-９零〇一二两三四五六七八九十百千万亿"
    r"壹贰叁肆伍陆柒捌玖拾佰仟两"
)
_CHAPTER_HEADING_RE = re.compile(
    rf"^(?:"
    rf"第\s*[{_CHINESE_NUMBER}]{{1,16}}\s*[章回节篇]"
    rf"(?:\s*[:：、.．\-—]?\s*[^\n]{{0,90}})?"
    rf"|(?:chapter|part)\s+(?:\d+|[ivxlcdm]+|[a-z]+)"
    rf"(?:\s*[:：.\-—]?\s*[^\n]{{0,90}})?"
    rf"|(?:序章|楔子|引子|前言|序言|后记|尾声|终章|大结局)"
    rf"(?:\s*[:：、.．\-—]?\s*[^\n]{{0,90}})?"
    rf"|番外(?:\s*[一二三四五六七八九十\d]+)?"
    rf"(?:\s*[:：、.．\-—]?\s*[^\n]{{0,90}})?"
    rf")$",
    re.IGNORECASE,
)
_WORD_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*")


class NovelImportError(ValueError):
    """An uploaded file cannot be safely converted into a novel project."""


@dataclass(slots=True)
class ImportedChapter:
    title: str
    content: str


@dataclass(slots=True)
class ParsedNovel:
    title: str
    format: str
    chapters: list[ImportedChapter]
    author: str | None = None
    description: str | None = None
    cover_content: bytes | None = None
    cover_extension: str | None = None
    warnings: list[str] = field(default_factory=list)


@dataclass(slots=True)
class NovelImportResult:
    project: Project
    chapter_count: int
    total_word_count: int
    format: str
    author: str | None
    warnings: list[str]


class _HTMLTextExtractor(HTMLParser):
    _BLOCK_TAGS = {
        "address",
        "article",
        "aside",
        "blockquote",
        "div",
        "dl",
        "dt",
        "dd",
        "figcaption",
        "figure",
        "footer",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "header",
        "hr",
        "li",
        "main",
        "ol",
        "p",
        "pre",
        "section",
        "table",
        "tr",
        "ul",
    }
    _IGNORED_TAGS = {"head", "script", "style", "svg", "math"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._ignored_depth = 0
        self._heading_depth = 0
        self._current_heading: list[str] = []
        self.headings: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        tag = tag.lower().split(":")[-1]
        if tag in self._IGNORED_TAGS:
            self._ignored_depth += 1
            return
        if self._ignored_depth:
            return
        if tag in self._BLOCK_TAGS or tag == "br":
            self._parts.append("\n")
        if tag in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            self._heading_depth += 1
            if self._heading_depth == 1:
                self._current_heading = []

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower().split(":")[-1]
        if tag in self._IGNORED_TAGS:
            self._ignored_depth = max(0, self._ignored_depth - 1)
            return
        if self._ignored_depth:
            return
        if tag in {"h1", "h2", "h3", "h4", "h5", "h6"} and self._heading_depth:
            self._heading_depth -= 1
            if self._heading_depth == 0:
                heading = _clean_inline_text("".join(self._current_heading))
                if heading:
                    self.headings.append(heading)
        if tag in self._BLOCK_TAGS:
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._ignored_depth or not data:
            return
        self._parts.append(data)
        if self._heading_depth:
            self._current_heading.append(data)

    def text(self) -> str:
        return _normalize_extracted_html("".join(self._parts))


def _clean_inline_text(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def _normalize_extracted_html(value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in value.split("\n")]
    normalized: list[str] = []
    blank = False
    for line in lines:
        if line:
            normalized.append(line)
            blank = False
        elif normalized and not blank:
            normalized.append("")
            blank = True
    return "\n".join(normalized).strip()


def _normalize_plain_text(value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    return value.strip("\ufeff\n\r \t")


def _is_readable_text(value: str) -> bool:
    if not value:
        return False
    controls = sum(
        1 for char in value if ord(char) < 32 and char not in {"\n", "\r", "\t", "\f"}
    )
    replacements = value.count("\ufffd")
    return (controls + replacements) / max(1, len(value)) < 0.01


def _decode_text(data: bytes) -> str:
    if not data:
        raise NovelImportError("小说文件内容为空")

    encodings: list[str] = []
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings.append("utf-16")
    elif data.startswith(b"\xef\xbb\xbf"):
        encodings.append("utf-8-sig")
    elif data.count(b"\x00") > max(2, len(data) // 20):
        encodings.extend(["utf-16-le", "utf-16-be"])
    encodings.extend(["utf-8-sig", "utf-8", "gb18030", "big5"])

    tried: set[str] = set()
    for encoding in encodings:
        if encoding in tried:
            continue
        tried.add(encoding)
        try:
            decoded = data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
        normalized = _normalize_plain_text(decoded)
        if _is_readable_text(normalized):
            return normalized
    raise NovelImportError("无法识别 TXT 文件编码，请转换为 UTF-8 后重试")


def _decode_html(data: bytes) -> str:
    head = data[:1024]
    match = re.search(br"(?:encoding|charset)\s*=\s*['\"]?([A-Za-z0-9._-]+)", head, re.I)
    encodings = [match.group(1).decode("ascii", "ignore")] if match else []
    encodings.extend(["utf-8-sig", "utf-16", "gb18030", "big5"])
    for encoding in encodings:
        if not encoding:
            continue
        try:
            decoded = data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
        if _is_readable_text(decoded):
            return decoded
    raise NovelImportError("EPUB 中包含无法识别编码的正文文件")


def _is_chapter_heading(line: str) -> bool:
    title = _clean_inline_text(line)
    return bool(title and len(title) <= 120 and _CHAPTER_HEADING_RE.fullmatch(title))


def _split_chapters(
    text: str,
    fallback_title: str,
    *,
    preamble_title: str = "前言",
) -> tuple[list[ImportedChapter], bool]:
    lines = text.splitlines()
    heading_indexes = [index for index, line in enumerate(lines) if _is_chapter_heading(line)]
    if not heading_indexes:
        content = text.strip()
        return ([ImportedChapter(_safe_chapter_title(fallback_title), content)] if content else []), False

    chapters: list[ImportedChapter] = []
    preamble = "\n".join(lines[: heading_indexes[0]]).strip()
    if preamble:
        chapters.append(ImportedChapter(preamble_title, preamble))

    for position, start in enumerate(heading_indexes):
        end = heading_indexes[position + 1] if position + 1 < len(heading_indexes) else len(lines)
        title = _safe_chapter_title(lines[start])
        content = "\n".join(lines[start + 1 : end]).strip()
        chapters.append(ImportedChapter(title, content))
    return chapters, True


def _safe_chapter_title(title: str) -> str:
    cleaned = _clean_inline_text(title).strip("\ufeff") or "未命名章节"
    return cleaned[:300]


def _safe_project_title(title: str, fallback: str) -> str:
    cleaned = _clean_inline_text(title).strip("\ufeff") or _clean_inline_text(fallback)
    return (cleaned or "导入的小说")[:200]


def _filename_parts(filename: str) -> tuple[str, str]:
    safe_name = unquote(filename or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not safe_name or safe_name in {".", ".."}:
        raise NovelImportError("缺少有效的小说文件名")
    suffix = Path(safe_name).suffix.lower()
    if suffix not in SUPPORTED_FORMATS:
        raise NovelImportError("仅支持 TXT、EPUB 格式的小说文件")
    stem = Path(safe_name).stem.strip()
    return safe_name[:255], stem or "导入的小说"


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _first_element_text(root: ElementTree.Element, name: str) -> str | None:
    for element in root.iter():
        if _local_name(element.tag) == name:
            text = _clean_inline_text("".join(element.itertext()))
            if text:
                return text
    return None


def _safe_archive_path(base_path: str, href: str) -> str:
    decoded = unquote((href or "").split("#", 1)[0]).replace("\\", "/")
    joined = posixpath.normpath(posixpath.join(posixpath.dirname(base_path), decoded))
    if not decoded or joined.startswith("../") or joined.startswith("/") or joined == "..":
        raise NovelImportError("EPUB 包含不安全的内部文件路径")
    return str(PurePosixPath(joined))


def _read_epub_entry(archive: zipfile.ZipFile, name: str) -> bytes:
    try:
        info = archive.getinfo(name)
    except KeyError as exc:
        raise NovelImportError(f"EPUB 缺少内部文件：{name}") from exc
    if info.flag_bits & 0x1:
        raise NovelImportError("不支持加密的 EPUB 文件")
    if info.file_size > MAX_EPUB_DOCUMENT_BYTES:
        raise NovelImportError("EPUB 中的单个正文文件过大")
    try:
        return archive.read(info)
    except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
        raise NovelImportError(f"EPUB 内部文件无法读取：{name}") from exc


def _clean_epub_description(value: str | None) -> str | None:
    if not value:
        return None
    if "<" in value and ">" in value:
        parser = _HTMLTextExtractor()
        try:
            parser.feed(value)
            value = parser.text()
        except Exception:
            value = re.sub(r"<[^>]+>", " ", value)
    cleaned = _clean_inline_text(value)
    return cleaned or None


def _remove_repeated_heading(text: str, heading: str | None) -> str:
    if not heading:
        return text.strip()
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if not line.strip():
            continue
        if _clean_inline_text(line).casefold() == _clean_inline_text(heading).casefold():
            return "\n".join(lines[index + 1 :]).strip()
        break
    return text.strip()


def _parse_txt(filename: str, data: bytes, fallback_title: str) -> ParsedNovel:
    text = _decode_text(data)
    chapters, _ = _split_chapters(text, fallback_title)
    if not chapters:
        raise NovelImportError("TXT 文件中没有可导入的正文")
    return ParsedNovel(
        title=_safe_project_title(fallback_title, "导入的小说"),
        format="txt",
        chapters=chapters,
    )


def _parse_epub(filename: str, data: bytes, fallback_title: str) -> ParsedNovel:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except (zipfile.BadZipFile, OSError) as exc:
        raise NovelImportError("EPUB 文件已损坏或不是有效的 EPUB") from exc

    with archive:
        entries = archive.infolist()
        if len(entries) > MAX_EPUB_ENTRIES:
            raise NovelImportError("EPUB 内部文件数量过多")
        if sum(item.file_size for item in entries) > MAX_EPUB_UNCOMPRESSED_BYTES:
            raise NovelImportError("EPUB 解压后的内容过大")
        if any(item.flag_bits & 0x1 for item in entries):
            raise NovelImportError("不支持加密的 EPUB 文件")

        try:
            container_root = ElementTree.fromstring(
                _read_epub_entry(archive, "META-INF/container.xml")
            )
        except ElementTree.ParseError as exc:
            raise NovelImportError("EPUB 的 container.xml 无法解析") from exc

        opf_path = None
        for element in container_root.iter():
            if _local_name(element.tag) == "rootfile" and element.attrib.get("full-path"):
                opf_path = element.attrib["full-path"].replace("\\", "/")
                break
        if not opf_path:
            raise NovelImportError("EPUB 中未找到内容清单")
        opf_path = posixpath.normpath(opf_path)
        if opf_path.startswith("../") or opf_path.startswith("/"):
            raise NovelImportError("EPUB 包含不安全的内容清单路径")

        try:
            package_root = ElementTree.fromstring(_read_epub_entry(archive, opf_path))
        except ElementTree.ParseError as exc:
            raise NovelImportError("EPUB 的内容清单无法解析") from exc

        title = _first_element_text(package_root, "title") or fallback_title
        author = _first_element_text(package_root, "creator")
        description = _clean_epub_description(_first_element_text(package_root, "description"))

        manifest: dict[str, dict[str, str]] = {}
        cover_id = None
        for element in package_root.iter():
            name = _local_name(element.tag)
            if name == "item" and element.attrib.get("id") and element.attrib.get("href"):
                manifest[element.attrib["id"]] = {
                    "href": element.attrib["href"],
                    "media_type": element.attrib.get("media-type", "").lower(),
                    "properties": element.attrib.get("properties", "").lower(),
                }
            elif name == "meta" and element.attrib.get("name", "").lower() == "cover":
                cover_id = element.attrib.get("content")

        spine_ids: list[str] = []
        for element in package_root.iter():
            if _local_name(element.tag) != "itemref":
                continue
            if element.attrib.get("linear", "yes").lower() == "no":
                continue
            idref = element.attrib.get("idref")
            if idref:
                spine_ids.append(idref)
        if not spine_ids:
            spine_ids = [
                item_id
                for item_id, item in manifest.items()
                if item["media_type"] in {"application/xhtml+xml", "text/html"}
            ]

        warnings: list[str] = []
        chapters: list[ImportedChapter] = []
        for item_id in spine_ids:
            item = manifest.get(item_id)
            if not item:
                warnings.append(f"内容清单引用了不存在的项目：{item_id}")
                continue
            if "nav" in item["properties"].split():
                continue
            if item["media_type"] not in {"application/xhtml+xml", "text/html", ""}:
                continue
            document_path = _safe_archive_path(opf_path, item["href"])
            try:
                document = _decode_html(_read_epub_entry(archive, document_path))
            except NovelImportError as exc:
                warnings.append(str(exc))
                continue
            extractor = _HTMLTextExtractor()
            try:
                extractor.feed(document)
                extractor.close()
            except Exception:
                warnings.append(f"已跳过无法解析的正文文件：{document_path}")
                continue
            text = extractor.text()
            if not text:
                continue
            heading = next((value for value in extractor.headings if value), None)
            fallback = heading or Path(unquote(item["href"])).stem or f"第{len(chapters) + 1}章"
            document_chapters, found_headings = _split_chapters(
                text,
                fallback,
                preamble_title=_safe_chapter_title(fallback),
            )
            if not found_headings and document_chapters:
                document_chapters[0].content = _remove_repeated_heading(
                    document_chapters[0].content, heading
                )
            chapters.extend(document_chapters)

        if not chapters:
            raise NovelImportError("EPUB 中没有找到可导入的正文")

        cover_content = None
        cover_extension = None
        cover_item = manifest.get(cover_id or "")
        if not cover_item:
            cover_item = next(
                (
                    item
                    for item in manifest.values()
                    if "cover-image" in item["properties"].split()
                    and item["media_type"] in IMAGE_EXTENSIONS
                ),
                None,
            )
        if cover_item and cover_item["media_type"] in IMAGE_EXTENSIONS:
            try:
                candidate = _read_epub_entry(
                    archive, _safe_archive_path(opf_path, cover_item["href"])
                )
                if len(candidate) <= 10 * 1024 * 1024:
                    cover_content = candidate
                    cover_extension = IMAGE_EXTENSIONS[cover_item["media_type"]]
                else:
                    warnings.append("EPUB 封面超过 10MB，已跳过封面")
            except NovelImportError:
                warnings.append("EPUB 封面无法读取，已跳过封面")

        return ParsedNovel(
            title=_safe_project_title(title, fallback_title),
            format="epub",
            chapters=chapters,
            author=author,
            description=description,
            cover_content=cover_content,
            cover_extension=cover_extension,
            warnings=warnings,
        )


def count_words(text: str) -> int:
    return len(_WORD_RE.findall(text or ""))


class NovelImportService:
    def parse(self, filename: str, data: bytes) -> ParsedNovel:
        safe_filename, fallback_title = _filename_parts(filename)
        if not data:
            raise NovelImportError("小说文件内容为空")
        if len(data) > MAX_IMPORT_BYTES:
            raise NovelImportError("小说文件大小不能超过 50MB")
        format_name = SUPPORTED_FORMATS[Path(safe_filename).suffix.lower()]
        if format_name == "txt":
            return _parse_txt(safe_filename, data, fallback_title)
        return _parse_epub(safe_filename, data, fallback_title)

    async def import_project(
        self,
        db: AsyncSession,
        filename: str,
        data: bytes,
        project_name: str | None = None,
    ) -> NovelImportResult:
        safe_filename, _ = _filename_parts(filename)
        parsed = self.parse(safe_filename, data)
        title = _safe_project_title(project_name or parsed.title, parsed.title)
        total_word_count = sum(count_words(chapter.content) for chapter in parsed.chapters)
        import_settings = {
            "import": {
                "source_filename": safe_filename,
                "format": parsed.format,
                "author": parsed.author,
                "chapter_count": len(parsed.chapters),
            }
        }
        description_parts = []
        if parsed.author:
            description_parts.append(f"作者：{parsed.author}")
        if parsed.description:
            description_parts.append(parsed.description)

        project = Project(
            name=title,
            description="\n\n".join(description_parts) or None,
            status="draft",
            word_count_target=total_word_count or None,
            settings=json.dumps(import_settings, ensure_ascii=False),
        )
        cover_dir: Path | None = None
        try:
            db.add(project)
            await db.flush()

            outline = Outline(
                project_id=project.id,
                title=f"{title} · 导入大纲",
                description=f"根据 {safe_filename} 自动生成的章节结构",
            )
            db.add(outline)
            await db.flush()

            outline_nodes: list[OutlineNode] = []
            for index, imported in enumerate(parsed.chapters):
                node = OutlineNode(
                    outline_id=outline.id,
                    parent_id=None,
                    node_type="CHAPTER",
                    title=imported.title,
                    summary=None,
                    sort_order=index,
                    metadata_={"imported": True},
                    llm_generated=False,
                )
                db.add(node)
                outline_nodes.append(node)
            await db.flush()

            for index, imported in enumerate(parsed.chapters):
                db.add(
                    Chapter(
                        project_id=project.id,
                        outline_node_id=outline_nodes[index].id,
                        title=imported.title,
                        content=imported.content,
                        summary=None,
                        sort_order=index,
                        status="completed",
                        word_count=count_words(imported.content),
                    )
                )

            if parsed.cover_content and parsed.cover_extension:
                cover_dir = PROJECT_COVER_ROOT / project.id
                cover_dir.mkdir(parents=True, exist_ok=True)
                cover_path = cover_dir / f"cover_imported{parsed.cover_extension}"
                cover_path.write_bytes(parsed.cover_content)
                project.cover_url = f"/uploads/projects/{project.id}/{cover_path.name}"

            await db.commit()
            await db.refresh(project)
        except Exception:
            await db.rollback()
            if cover_dir and cover_dir.exists():
                shutil.rmtree(cover_dir, ignore_errors=True)
            raise

        return NovelImportResult(
            project=project,
            chapter_count=len(parsed.chapters),
            total_word_count=total_word_count,
            format=parsed.format,
            author=parsed.author,
            warnings=parsed.warnings,
        )


novel_import_service = NovelImportService()
