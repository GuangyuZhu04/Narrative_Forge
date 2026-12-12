from pathlib import Path
import socket
import sys
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import desktop_launcher  # noqa: E402
from desktop_launcher import DesktopStaticFiles  # noqa: E402


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_auto_port_skips_busy_listener_and_keeps_its_reservation():
    with socket.socket() as occupied:
        # Reproduce the Windows listener that the old SO_REUSEADDR probe accepted.
        occupied.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        first = occupied.getsockname()[1]
        with desktop_launcher.reserve_desktop_socket(start=first) as listener:
            assert listener.getsockname()[1] != first
            with desktop_launcher.reserve_desktop_socket(start=first) as other:
                assert other.getsockname() != listener.getsockname()
            listener.listen()
            with socket.create_connection(listener.getsockname(), timeout=2):
                connection, _ = listener.accept()
                connection.close()
        with pytest.raises(OSError, match=str(first)):
            desktop_launcher.reserve_desktop_socket(first)


def test_explicit_ephemeral_port_reports_actual_port():
    with desktop_launcher.reserve_desktop_socket(0) as listener:
        host, port = listener.getsockname()
        assert host == "127.0.0.1"
        assert port > 0


def test_macos_bundle_uses_application_support_and_separate_bundled_assets(monkeypatch, tmp_path):
    executable_root = tmp_path / "NarrativeForge.app" / "Contents" / "MacOS"
    resources = tmp_path / "NarrativeForge.app" / "Contents" / "Resources"
    frontend = resources / "frontend_dist"
    frontend.mkdir(parents=True)
    (frontend / "index.html").write_text("bundled ui", encoding="utf-8")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(sys, "executable", str(executable_root / "NarrativeForge"))
    monkeypatch.setattr(sys, "_MEIPASS", str(resources), raising=False)
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "用户目录")
    monkeypatch.delenv("NARRATIVE_FORGE_HOME", raising=False)

    assert desktop_launcher.app_dir() == executable_root
    assert desktop_launcher.runtime_dir(executable_root) == (
        tmp_path / "用户目录" / "Library" / "Application Support" / "NarrativeForge"
    )
    assert desktop_launcher.frontend_dist_dir(executable_root) == frontend


@pytest.mark.parametrize("platform,frozen", [("win32", True), ("darwin", False)])
def test_windows_and_development_keep_existing_runtime_directory(monkeypatch, tmp_path, platform, frozen):
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(sys, "frozen", frozen, raising=False)
    monkeypatch.delenv("NARRATIVE_FORGE_HOME", raising=False)
    assert desktop_launcher.runtime_dir(tmp_path) == tmp_path


def test_explicit_runtime_home_supports_spaces_and_user_expansion(monkeypatch, tmp_path):
    monkeypatch.setenv("NARRATIVE_FORGE_HOME", str(tmp_path / "我的小说 数据"))
    assert desktop_launcher.runtime_dir(tmp_path / "app") == tmp_path / "我的小说 数据"
    monkeypatch.setenv("NARRATIVE_FORGE_HOME", "~/我的小说 数据")
    assert desktop_launcher.runtime_dir(tmp_path / "app") == Path.home() / "我的小说 数据"


def test_macos_finder_path_includes_both_homebrew_locations_once(monkeypatch):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(desktop_launcher.os, "pathsep", ":")
    monkeypatch.setenv("PATH", "/usr/bin:/bin:/usr/local/bin")
    desktop_launcher.configure_macos_path()
    desktop_launcher.configure_macos_path()
    assert desktop_launcher.os.environ["PATH"] == "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"


def test_windowed_logging_provides_streams_for_print_and_uvicorn(monkeypatch, tmp_path):
    with monkeypatch.context() as patch:
        patch.setattr(sys, "stdout", None)
        patch.setattr(sys, "stderr", None)
        log_file = desktop_launcher.configure_runtime_streams(tmp_path)
        assert sys.stdout is log_file
        assert sys.stderr is log_file
        print("启动日志")
        sys.stderr.write("错误日志\n")
    log_file.close()
    assert (tmp_path / "logs" / "desktop.log").read_text(encoding="utf-8") == "启动日志\n错误日志\n"


def test_macos_bundle_logs_when_windowed_streams_point_to_devnull(monkeypatch, tmp_path):
    with open(desktop_launcher.os.devnull, "w", encoding="utf-8") as null_stream:
        with monkeypatch.context() as patch:
            patch.setattr(sys, "frozen", True, raising=False)
            patch.setattr(sys, "platform", "darwin")
            patch.setattr(sys, "stdout", null_stream)
            patch.setattr(sys, "stderr", null_stream)
            log_file = desktop_launcher.configure_runtime_streams(tmp_path)
            assert sys.stdout is log_file
            assert sys.stderr is log_file
            print("macOS 启动日志")
            sys.stderr.write("macOS 错误日志\n")
        log_file.close()
    assert (tmp_path / "logs" / "desktop.log").read_text(encoding="utf-8") == (
        "macOS 启动日志\nmacOS 错误日志\n"
    )


def test_browser_opens_only_after_server_startup(monkeypatch):
    server = SimpleNamespace(started=False, should_exit=False)
    waiting = threading.Event()
    proceed = threading.Event()
    opened = []

    def wait_for_test(_seconds):
        waiting.set()
        assert proceed.wait(2)

    monkeypatch.setattr(desktop_launcher.time, "sleep", wait_for_test)
    monkeypatch.setattr(desktop_launcher.webbrowser, "open", opened.append)
    worker = desktop_launcher.open_browser_when_ready(server, "http://127.0.0.1:8765")
    try:
        assert waiting.wait(2)
        assert opened == []
        server.started = True
        proceed.set()
        worker.join(2)
        assert not worker.is_alive()
        assert opened == ["http://127.0.0.1:8765"]
    finally:
        server.should_exit = True
        proceed.set()
        worker.join(2)


def test_browser_does_not_open_when_server_stops_before_startup(monkeypatch):
    server = SimpleNamespace(started=False, should_exit=True)
    opened = []
    monkeypatch.setattr(desktop_launcher.webbrowser, "open", opened.append)
    worker = desktop_launcher.open_browser_when_ready(server, "http://127.0.0.1:8765")
    worker.join(2)
    assert not worker.is_alive()
    assert opened == []


@pytest.mark.anyio
async def test_desktop_serves_bundled_ui_and_deep_links_without_swallowing_api(tmp_path):
    (tmp_path / "index.html").write_text('<div id="root">Desktop</div>', encoding="utf-8")
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "app.js").write_text("console.log('desktop')", encoding="utf-8")
    app = FastAPI()

    @app.get("/api/v1/health")
    async def health():
        return {"ok": True}

    app.mount("/", DesktopStaticFiles(directory=tmp_path, html=True))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for route in ("/", "/settings", "/projects/demo/novel", "/projects/demo/chapters/chapter-1"):
            response = await client.get(route)
            assert response.status_code == 200, route
            assert response.headers["content-type"].startswith("text/html")
            assert '<div id="root">' in response.text
        script = await client.get("/assets/app.js")
        assert script.status_code == 200
        assert script.text == "console.log('desktop')"
        assert (await client.get("/api/v1/health")).json() == {"ok": True}
        for route in ("/api/v1/missing", "/uploads/missing.png", "/assets/missing.js"):
            assert (await client.get(route)).status_code == 404
        assert (await client.post("/settings")).status_code == 405
