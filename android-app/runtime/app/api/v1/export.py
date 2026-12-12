from urllib.parse import quote
from tempfile import TemporaryFile

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db, verify_project_access
from app.models.project import Project
from app.services.export_service import export_service
from app.services.project_archive import export_archive
from app.schemas.export import (
    ExportRequest,
    PlatformExportRequest,
    PlatformExportResponse,
)
from app.core.exceptions import ProjectNotFoundException

router = APIRouter()


@router.post("")
async def export_project(
    project_id: str,
    data: ExportRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(verify_project_access),
):
    if data.format == "nwa":
        file = TemporaryFile()
        try:
            await export_archive(db, project_id, (data.options or {}).get("client_state", {}), file)
            filename = quote(f"{project.name}.nwa", safe="")
            return StreamingResponse(
                iter(lambda: file.read(1024 * 1024), b""),
                media_type="application/octet-stream",
                headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
                background=BackgroundTask(file.close),
            )
        except ValueError as exc:
            file.close()
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except BaseException:
            file.close()
            raise
    content, filename, content_type = await export_service.export_project(
        db, project_id, data.format, data.options
    )
    if not content:
        raise ProjectNotFoundException()

    encoded_filename = quote(filename)
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}",
        "Content-Type": content_type,
    }
    return Response(content=content, headers=headers)


@router.post("/platform", response_model=PlatformExportResponse)
async def export_to_platform(
    project_id: str,
    data: PlatformExportRequest,
    db: AsyncSession = Depends(get_db),
    project: Project = Depends(verify_project_access),
):
    return await export_service.export_platform(
        db, project_id, data.platform, data.options
    )
