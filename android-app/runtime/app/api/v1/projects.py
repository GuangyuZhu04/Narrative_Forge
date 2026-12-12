from email.parser import BytesParser
from email.policy import default as default_email_policy
from pathlib import Path
import shutil
from io import BytesIO
from tempfile import TemporaryFile
from uuid import uuid4

from fastapi import APIRouter, Depends, Query
from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.api.deps import get_db
from app.models.project import Project
from app.models.audiobook import AudiobookJob
from app.services.audiobook_service import AUDIOBOOK_ROOT, audiobook_service
from app.services.project_service import project_service
from app.services.project_archive import ArchiveError, MAX_ARCHIVE_BYTES, import_archive
from app.services.novel_import_service import (
    MAX_IMPORT_BYTES,
    NovelImportError,
    novel_import_service,
)
from app.schemas.project import (
    NovelImportResponse,
    ProjectCreate,
    ProjectUpdate,
    ProjectResponse,
    PaginatedResponse,
)
from app.core.exceptions import ProjectNotFoundException

router = APIRouter()

UPLOAD_ROOT = Path("data/uploads")
PROJECT_COVER_ROOT = UPLOAD_ROOT / "projects"
IMAGE_CONTENT_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
MAX_PROJECT_COVER_BYTES = 10 * 1024 * 1024
MAX_MULTIPART_OVERHEAD_BYTES = 2 * 1024 * 1024


def _upload_url_to_path(upload_url: str | None) -> Path | None:
    if not upload_url or not upload_url.startswith("/uploads/"):
        return None
    relative_path = upload_url.removeprefix("/uploads/").lstrip("/")
    path = UPLOAD_ROOT / relative_path
    try:
        path.resolve().relative_to(UPLOAD_ROOT.resolve())
    except ValueError:
        return None
    return path


def _parse_multipart_novel(
    body: bytes,
    content_type: str,
) -> tuple[str | None, bytes | None, str | None]:
    if "\r" in content_type or "\n" in content_type:
        return None, None, None
    message = BytesParser(policy=default_email_policy).parsebytes(
        (
            f"Content-Type: {content_type}\r\n"
            "MIME-Version: 1.0\r\n\r\n"
        ).encode("ascii", "ignore")
        + body
    )
    if not message.is_multipart():
        return None, None, None

    filename = None
    file_content = None
    project_name = None
    for part in message.iter_parts():
        field_name = part.get_param("name", header="content-disposition")
        if field_name == "file" and file_content is None:
            filename = part.get_filename()
            file_content = part.get_payload(decode=True) or b""
        elif field_name == "project_name" and project_name is None:
            payload = part.get_payload(decode=True) or b""
            charset = part.get_content_charset() or "utf-8"
            try:
                project_name = payload.decode(charset).strip()
            except (LookupError, UnicodeDecodeError):
                project_name = payload.decode("utf-8", "replace").strip()
    return filename, file_content, project_name


@router.get("", response_model=PaginatedResponse)
async def list_projects(
    status: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    projects, total = await project_service.get_list(
        db, status=status, page=page, page_size=page_size
    )
    return PaginatedResponse(
        data=[ProjectResponse.model_validate(p).model_dump() for p in projects],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("/import", response_model=NovelImportResponse, response_model_exclude_unset=True, status_code=201)
async def import_novel(
    request: Request,
    filename: str | None = Query(None, max_length=255),
    project_name: str | None = Query(None, max_length=200),
    db: AsyncSession = Depends(get_db),
):
    content_type = request.headers.get("content-type", "")
    is_multipart = content_type.lower().startswith("multipart/form-data")
    source_filename = filename or request.headers.get("x-filename")
    if not is_multipart and source_filename and source_filename.lower().endswith(".nwa"):
        # Audio projects can exceed the memory and size budget for a manuscript.
        length = request.headers.get("content-length", "")
        if length.isdecimal() and int(length) > MAX_ARCHIVE_BYTES:
            raise HTTPException(status_code=413, detail="项目包超过 8 GiB")
        with TemporaryFile() as file:
            async for chunk in request.stream():
                if file.tell() + len(chunk) > MAX_ARCHIVE_BYTES:
                    raise HTTPException(status_code=413, detail="项目包超过 8 GiB")
                await run_in_threadpool(file.write, chunk)
            try:
                return await import_archive(db, file, project_name)
            except ArchiveError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
    request_limit = MAX_IMPORT_BYTES + (MAX_MULTIPART_OVERHEAD_BYTES if is_multipart else 0)

    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > request_limit:
                raise HTTPException(status_code=413, detail="小说文件大小不能超过 50MB")
        except ValueError:
            pass

    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > request_limit:
            raise HTTPException(status_code=413, detail="小说文件大小不能超过 50MB")
        chunks.append(chunk)

    content = b"".join(chunks)
    if is_multipart:
        multipart_filename, multipart_content, multipart_project_name = (
            _parse_multipart_novel(content, content_type)
        )
        source_filename = source_filename or multipart_filename
        if multipart_content is not None:
            content = multipart_content
        if project_name is None:
            project_name = multipart_project_name
    if not source_filename:
        raise HTTPException(status_code=400, detail="请选择要导入的 TXT、EPUB 或 NWA 文件")
    if len(content) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="小说文件大小不能超过 50MB")

    try:
        if source_filename.lower().endswith(".nwa"):
            return await import_archive(db, BytesIO(content), project_name)
        result = await novel_import_service.import_project(
            db,
            source_filename,
            content,
            project_name=project_name,
        )
    except (NovelImportError, ArchiveError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return NovelImportResponse(
        project=ProjectResponse.model_validate(result.project),
        chapter_count=result.chapter_count,
        total_word_count=result.total_word_count,
        format=result.format,
        author=result.author,
        warnings=result.warnings,
    )


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(
    project_id: str, db: AsyncSession = Depends(get_db)
):
    project = await project_service.get_by_id(db, project_id)
    if not project:
        raise ProjectNotFoundException()
    return project


@router.post("", response_model=ProjectResponse, status_code=201)
async def create_project(
    data: ProjectCreate, db: AsyncSession = Depends(get_db)
):
    project = await project_service.create(db, data)
    return project


@router.put("/{project_id}", response_model=ProjectResponse)
async def update_project(
    project_id: str,
    data: ProjectUpdate,
    db: AsyncSession = Depends(get_db),
):
    project = await project_service.update(db, project_id, data)
    if not project:
        raise ProjectNotFoundException()
    return project


@router.put("/{project_id}/cover", response_model=ProjectResponse)
async def upload_project_cover(
    project_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    project = await project_service.get_by_id(db, project_id)
    if not project:
        raise ProjectNotFoundException()

    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    extension = IMAGE_CONTENT_TYPES.get(content_type)
    if not extension:
        raise HTTPException(status_code=400, detail="仅支持 JPG、PNG、WEBP 或 GIF 图片")

    content = await request.body()
    if not content:
        raise HTTPException(status_code=400, detail="封面内容不能为空")
    if len(content) > MAX_PROJECT_COVER_BYTES:
        raise HTTPException(status_code=400, detail="封面大小不能超过 10MB")

    upload_dir = PROJECT_COVER_ROOT / project_id
    upload_dir.mkdir(parents=True, exist_ok=True)
    image_path = upload_dir / f"cover_{uuid4().hex}{extension}"
    image_path.write_bytes(content)

    old_cover_path = _upload_url_to_path(project.cover_url)
    project.cover_url = f"/uploads/projects/{project_id}/{image_path.name}"
    await db.commit()
    await db.refresh(project)

    if old_cover_path and old_cover_path.exists() and old_cover_path != image_path:
        old_cover_path.unlink()
    return project


@router.delete("/{project_id}/cover", response_model=ProjectResponse)
async def delete_project_cover(
    project_id: str,
    db: AsyncSession = Depends(get_db),
):
    project = await project_service.get_by_id(db, project_id)
    if not project:
        raise ProjectNotFoundException()

    cover_path = _upload_url_to_path(project.cover_url)
    if cover_path and cover_path.exists():
        cover_path.unlink()

    project.cover_url = None
    await db.commit()
    await db.refresh(project)
    return project


@router.delete("/{project_id}", status_code=204)
async def delete_project(
    project_id: str, db: AsyncSession = Depends(get_db)
):
    project: Project | None = await project_service.get_by_id(db, project_id)
    cover_path = _upload_url_to_path(project.cover_url if project else None)
    audiobook_job_ids = list(
        (
            await db.execute(
                select(AudiobookJob.id).where(AudiobookJob.project_id == project_id)
            )
        ).scalars().all()
    )
    deleted = await project_service.delete(db, project_id)
    if not deleted:
        raise ProjectNotFoundException()
    if cover_path and cover_path.exists():
        cover_path.unlink()
    for job_id in audiobook_job_ids:
        audiobook_service.cancel_task(job_id)
    shutil.rmtree(AUDIOBOOK_ROOT / project_id, ignore_errors=True)
