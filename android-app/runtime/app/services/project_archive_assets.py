"""Copy project-owned uploads and audiobook files between storage and a project archive."""

import posixpath
import re
import shutil
import stat
import unicodedata
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile

from app.services.audiobook_service import AUDIOBOOK_ROOT


UPLOAD_ROOT = Path("data/uploads")
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
WINDOWS_DEVICE = re.compile(r"^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)[0-9¹²³]) *(\.|$)", re.I)


def _component(value: str) -> str:
    # Archives can move between Windows, macOS and Android. Validate even when
    # the current host would treat a Windows drive, device or separator as text.
    if (
        not isinstance(value, str)
        or not value
        or value.endswith((".", " "))
        or re.search(r'[<>:"/\\|?*\x00-\x1f]', value)
        or WINDOWS_DEVICE.match(value)
    ):
        raise ValueError("项目附件包含无效的文件名")
    return value


@dataclass(frozen=True)
class _Asset:
    member: str
    root: Path
    project_id: str
    relative: Path

    @property
    def directory(self) -> Path:
        return self.root / self.project_id

    @property
    def path(self) -> Path:
        return self.directory / self.relative


def _uploaded_image(url: str, group: str, project_id: str) -> tuple[str, str] | None:
    if not url:
        return None
    parts = urlsplit(url)
    if parts.scheme or parts.netloc:
        return None
    path = parts.path.removeprefix("./").removeprefix("/")
    decoded = unquote(path).replace("\\", "/")
    normalized = posixpath.normpath("/" + decoded).lstrip("/")
    if not any(p.casefold().startswith("uploads/") for p in (path, normalized)):
        return None
    prefix = f"uploads/{group}/{project_id}/"
    if not path.startswith(prefix):
        raise ValueError("图片路径不属于此项目")
    raw_name = path[len(prefix):]
    filename = _component(unquote(raw_name))
    if Path(filename).suffix.lower() not in IMAGE_EXTENSIONS:
        raise ValueError("项目包中的图片类型无效")
    # Preserve query parameters and fragments that may be part of a custom image URL.
    return filename, parts._replace(path=raw_name).geturl()


def _assets(tables: dict, project_id: str, id_map: dict[str, str]) -> Iterator[_Asset]:
    _component(project_id)
    target_id = _component(id_map.get(project_id, project_id))
    for table, field, group in (
        ("projects", "cover_url", "projects"),
        ("characters", "avatar_url", "characters"),
    ):
        for row in tables[table]:
            image = _uploaded_image(row[field], group, project_id)
            if image is None:
                continue
            filename, suffix = image
            if id_map:
                row[field] = f"/uploads/{group}/{target_id}/{suffix}"
            yield _Asset(
                f"assets/uploads/{group}/{filename}", UPLOAD_ROOT / group,
                target_id, Path(filename),
            )

    for job in tables["audiobook_jobs"]:
        job_id = _component(job["id"])
        target_job = _component(id_map.get(job_id, job_id))
        for record in _records(job, "output_files"):
            filename = _component(record.get("filename"))
            if Path(filename).suffix.lower() != ".mp3":
                raise ValueError("项目包中的有声书成品类型无效")
            yield _Asset(
                f"assets/audiobooks/{job_id}/{filename}", AUDIOBOOK_ROOT, target_id,
                Path(target_job, filename),
            )
        for record in _records(job, "segment_tasks"):
            filename = record.get("audio_filename")
            if not filename:
                continue
            filename = _component(filename)
            if Path(filename).suffix.lower() not in {".wav", ".mp3", ".flac", ".bin"}:
                raise ValueError("项目包中的音频分段类型无效")
            chapter = _component(record.get("chapter_id"))
            target_chapter = _component(id_map.get(chapter, chapter))
            yield _Asset(
                f"assets/audiobooks/{job_id}/.segments/{chapter}/{filename}",
                AUDIOBOOK_ROOT, target_id, Path(target_job, ".segments", target_chapter, filename),
            )


def _records(job: dict, field: str) -> list[dict]:
    records = job[field] or []
    if not isinstance(records, list) or not all(isinstance(item, dict) for item in records):
        raise ValueError("项目包中的有声书文件记录无效")
    return records


def _asset_index(tables: dict, project_id: str, id_map: dict[str, str]) -> dict[str, _Asset]:
    index = {}
    destinations = {}
    for asset in _assets(tables, project_id, id_map):
        # Windows and typical macOS volumes collapse names that Linux can distinguish.
        key = unicodedata.normalize("NFC", asset.path.as_posix()).casefold()
        if destinations.setdefault(key, asset.member) != asset.member:
            raise ValueError("不同项目附件的文件名在目标系统上重名")
        index[asset.member] = asset
    return index


def export_assets(archive: ZipFile, tables: dict, project_id: str) -> list[str]:
    """Return missing source files so an already-dangling reference can round-trip."""
    missing = []
    for asset in _asset_index(tables, project_id, {}).values():
        expected = asset.root.resolve() / asset.project_id / asset.relative
        if asset.path.resolve() != expected:
            raise ValueError("项目附件路径包含链接")
        try:
            if not stat.S_ISREG(asset.path.stat().st_mode):
                raise ValueError("项目附件必须是普通文件")
            archive.write(asset.path, asset.member)
        except FileNotFoundError:
            # For example, cancel_job deletes audio files and retains the job's records.
            missing.append(asset.member)
    return missing


@contextmanager
def restore_assets(
    archive: ZipFile, tables: dict, id_map: dict[str, str], source_project_id: str,
    missing_assets: list[str] | None = None,
) -> Iterator[None]:
    """Install only referenced files. A failed import removes its new asset directories."""
    if id_map[source_project_id] == source_project_id:
        raise ValueError("导入副本需要新的项目 ID")
    assets = _asset_index(tables, source_project_id, id_map)
    members = {name for name in archive.namelist() if name.startswith("assets/")}
    if missing_assets is None:
        missing_assets = []
    if not isinstance(missing_assets, list) or not all(
        isinstance(name, str) for name in missing_assets
    ):
        raise ValueError("项目包中的缺失附件清单无效")
    missing = set(missing_assets)
    if (
        len(missing) != len(missing_assets)
        or missing & members
        or (missing | members) != assets.keys()
    ):
        raise ValueError("项目包中的附件与清单不一致")

    created: set[Path] = set()
    with ExitStack() as rollback:
        for member in sorted(members):
            asset = assets[member]
            if asset.directory not in created:
                asset.root.mkdir(parents=True, exist_ok=True)
                asset.directory.mkdir()  # Never merge files into an existing project directory.
                created.add(asset.directory)
                rollback.callback(shutil.rmtree, asset.directory)
            asset.path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, asset.path.open("xb") as target:
                shutil.copyfileobj(source, target)
        yield
        rollback.pop_all()
