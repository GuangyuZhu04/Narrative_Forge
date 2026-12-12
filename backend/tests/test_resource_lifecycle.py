import asyncio
import sys
from types import SimpleNamespace

import pytest

from app.services.audiobook_service import AudiobookService
from app.services.novel_agent_chat_service import NovelAgentChatService


@pytest.mark.asyncio
async def test_chat_lock_survives_waiters_and_is_released_after_final_request():
    service = NovelAgentChatService()
    session = SimpleNamespace(id="shared", request_payload={})
    entered = asyncio.Event()
    release = asyncio.Event()
    visits = []

    async def refresh(_session):
        visits.append(_session.id)
        entered.set()
        await release.wait()

    db = SimpleNamespace(refresh=refresh)
    first = asyncio.create_task(service.sync_session_artifacts(db, "project", session))
    await entered.wait()
    second = asyncio.create_task(service.sync_session_artifacts(db, "project", session))
    await asyncio.sleep(0)
    assert visits == ["shared"]
    release.set()
    await asyncio.gather(first, second)
    assert visits == ["shared", "shared"]
    for i in range(500):
        await service.sync_session_artifacts(db, "project", SimpleNamespace(id=str(i), request_payload={}))
    assert not service._session_locks


@pytest.mark.asyncio
async def test_shutdown_joins_jobs_before_database_disposal(monkeypatch):
    service = AudiobookService()
    running = asyncio.Event()
    released = []

    async def job(job_id):
        running.set()
        try:
            await asyncio.Future()
        finally:
            await asyncio.sleep(0)
            released.append(job_id)

    monkeypatch.setattr(service, "run_job", job)
    service.start_job("demo")
    await running.wait()
    await service.shutdown()
    assert released == ["demo"]
    assert not service._tasks


@pytest.mark.asyncio
async def test_cancelling_audio_conversion_reaps_child_process(monkeypatch):
    spawn = asyncio.create_subprocess_exec
    started = asyncio.Event()
    child = None

    async def start_child(*_args, **kwargs):
        nonlocal child
        child = await spawn(sys.executable, "-c", "import time; time.sleep(30)", **kwargs)
        started.set()
        return child

    monkeypatch.setattr(asyncio, "create_subprocess_exec", start_child)
    conversion = asyncio.create_task(AudiobookService._run_ffmpeg("ffmpeg"))
    try:
        await asyncio.wait_for(started.wait(), timeout=5)
        conversion.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(conversion, timeout=5)
        assert child.returncode is not None
    finally:
        if child is not None and child.returncode is None:
            child.kill()
            await child.wait()
