from copy import deepcopy
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pytest

from app.services.project_archive_assets import export_assets, restore_assets


def test_cancelled_job_retains_records_when_audio_was_removed(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    tables = {
        "projects": [{"cover_url": None}],
        "characters": [{"avatar_url": "https://example.org/avatar.png"}],
        "audiobook_jobs": [{
            "id": "job", "status": "cancelled",
            "output_files": [{"filename": "01.mp3"}], "segment_tasks": [],
        }],
    }
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        missing = export_assets(archive, tables, "original")
    assert missing == ["assets/audiobooks/job/01.mp3"]
    restored = deepcopy(tables)
    with ZipFile(buffer) as archive:
        assert not archive.namelist()
        ids = {"original": "copy", "job": "newjob"}
        with restore_assets(archive, restored, ids, "original", missing):
            assert restored == tables
        with pytest.raises(ValueError, match="附件与清单不一致"):
            with restore_assets(archive, deepcopy(tables), ids, "original"):
                pytest.fail("An unrecorded missing file must abort restoration.")


def test_restore_cleans_new_files_if_database_commit_fails(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    tables = {
        "projects": [{"cover_url": "/uploads/projects/original/book.png"}],
        "characters": [],
        "audiobook_jobs": [],
    }
    projects = Path("data/uploads/projects")
    cover = projects / "original" / "book.png"
    cover.parent.mkdir(parents=True)
    cover.write_bytes(b"original image")
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        export_assets(archive, tables, "original")
    with ZipFile(buffer) as archive, pytest.raises(RuntimeError, match="commit failed"):
        restored = deepcopy(tables)
        with restore_assets(archive, restored, {"original": "copy"}, "original"):
            assert restored["projects"][0]["cover_url"] == "/uploads/projects/copy/book.png"
            assert (projects / "copy" / cover.name).read_bytes() == cover.read_bytes()
            raise RuntimeError("commit failed")
    assert not (projects / "copy").exists()
    assert cover.read_bytes() == b"original image"


def test_relative_cover_is_restored_under_its_new_project(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    tables = {
        "projects": [{"cover_url": "./uploads/projects/source/book.png?v=2"}],
        "characters": [], "audiobook_jobs": [],
    }
    cover = Path("data/uploads/projects/source/book.png")
    cover.parent.mkdir(parents=True)
    cover.write_bytes(b"image")
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        assert export_assets(archive, tables, "source") == []
    with ZipFile(buffer) as archive, restore_assets(archive, tables, {"source": "copy"}, "source"):
        assert tables["projects"][0]["cover_url"] == "/uploads/projects/copy/book.png?v=2"
        assert Path("data/uploads/projects/copy/book.png").read_bytes() == cover.read_bytes()


def test_archive_rejects_audio_names_that_collide_on_windows():
    tables = {
        "projects": [{"cover_url": None}],
        "characters": [],
        "audiobook_jobs": [{
            "id": "job", "output_files": [{"filename": "Book.mp3"}, {"filename": "book.mp3"}],
            "segment_tasks": [],
        }],
    }
    with ZipFile(BytesIO(), "w") as archive, pytest.raises(ValueError, match="重名"):
        export_assets(archive, tables, "source")
