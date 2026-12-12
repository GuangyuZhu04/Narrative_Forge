from __future__ import annotations

import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import webbrowser
from pathlib import Path
from typing import TextIO

import uvicorn
from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles


class DesktopStaticFiles(StaticFiles):
    """Serve bundled assets and allow direct navigation to React workspace routes."""

    async def get_response(self, path: str, scope):
        try:
            return await super().get_response(path, scope)
        except HTTPException as exc:
            route_path = path.replace("\\", "/")
            is_page = route_path in {"settings", "projects"} or route_path.startswith("projects/")
            if exc.status_code != 404 or scope["method"] not in {"GET", "HEAD"} or not is_page:
                raise
            return await super().get_response("index.html", scope)


def app_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


def bundle_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", app_dir())).resolve()
    return app_dir()


def is_macos_app() -> bool:
    return bool(getattr(sys, "frozen", False) and sys.platform == "darwin")


def runtime_dir(root: Path) -> Path:
    """Keep mutable files outside a macOS application bundle and disk image."""
    override = os.environ.get("NARRATIVE_FORGE_HOME")
    if override:
        return Path(override).expanduser().resolve()
    if is_macos_app():
        return Path.home() / "Library" / "Application Support" / "NarrativeForge"
    return root


def configure_macos_path() -> None:
    """Finder does not load shell profiles containing Homebrew's executable path."""
    if not is_macos_app():
        return
    paths = [entry for entry in os.environ.get("PATH", "").split(os.pathsep) if entry]
    for entry in ("/opt/homebrew/bin", "/usr/local/bin"):
        if entry not in paths:
            paths.append(entry)
    os.environ["PATH"] = os.pathsep.join(paths)


def configure_runtime_streams(root: Path) -> TextIO | None:
    """Persist macOS app logs even when its windowed streams point to /dev/null."""
    log_file = None
    redirect_all = is_macos_app()
    if redirect_all or sys.stdout is None or sys.stderr is None:
        log_dir = root / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = (log_dir / "desktop.log").open("a", encoding="utf-8", buffering=1)
        if redirect_all or sys.stdout is None:
            sys.stdout = log_file
        if redirect_all or sys.stderr is None:
            sys.stderr = log_file
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    return log_file


def frontend_dist_dir(root: Path) -> Path | None:
    candidates = []
    if getattr(sys, "frozen", False):
        candidates.append(bundle_dir() / "frontend_dist")
    candidates.append(root / "frontend" / "dist")

    for candidate in candidates:
        if (candidate / "index.html").exists():
            return candidate
    return None


def reserve_desktop_socket(requested_port: int | None = None, *, start: int = 8765) -> socket.socket:
    if requested_port is not None and not 0 <= requested_port <= 65535:
        raise ValueError("NARRATIVE_FORGE_PORT 必须介于 0 和 65535 之间")
    ports = (requested_port,) if requested_port is not None else (*range(start, min(start + 100, 65536)), 0)
    for port in ports:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            # Windows SO_REUSEADDR can bind over an existing listener. Keep this
            # exclusive socket until the server exits, including through DB startup.
            if sys.platform == "win32":
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            sock.bind(("127.0.0.1", port))
            return sock
        except OSError as exc:
            sock.close()
            if requested_port is not None or port == 0:
                raise OSError(f"无法使用本地端口 {port}。{exc}") from exc


def open_browser_when_ready(server: uvicorn.Server, url: str) -> threading.Thread:
    def _open() -> None:
        while not server.should_exit:
            if server.started:
                webbrowser.open(url)
                return
            time.sleep(0.1)

    thread = threading.Thread(target=_open, daemon=True, name="desktop-browser")
    thread.start()
    return thread


def main() -> None:
    root = app_dir()
    writable_root = runtime_dir(root)
    writable_root.mkdir(parents=True, exist_ok=True)
    configure_runtime_streams(writable_root)
    configure_macos_path()
    os.chdir(writable_root)
    data_dir = writable_root / "data"
    uploads_dir = data_dir / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)

    frontend_dir = frontend_dist_dir(root)
    if frontend_dir:
        os.environ["NARRATIVE_FORGE_FRONTEND_DIST"] = str(frontend_dir)

    os.environ["DATABASE_URL"] = os.environ.get(
        "NARRATIVE_FORGE_DATABASE_URL",
        f"sqlite+aiosqlite:///{(data_dir / 'novel_agent.db').as_posix()}",
    )
    os.environ["SECRET_KEY"] = os.environ.get(
        "NARRATIVE_FORGE_SECRET_KEY",
        "change-me-in-production",
    )
    os.environ["DEBUG"] = os.environ.get("NARRATIVE_FORGE_DEBUG", "False")

    requested_port = os.environ.get("NARRATIVE_FORGE_PORT")
    with reserve_desktop_socket(int(requested_port) if requested_port else None) as listener:
        serve_desktop(listener, frontend_dir)


def serve_desktop(listener: socket.socket, frontend_dir: Path | None) -> None:
    port = listener.getsockname()[1]
    os.environ["CORS_ORIGINS"] = os.environ.get(
        "NARRATIVE_FORGE_CORS_ORIGINS",
        f'["http://127.0.0.1:{port}"]',
    )
    url = f"http://127.0.0.1:{port}"

    print(f"文脉工坊正在启动：{url}", flush=True)
    if is_macos_app():
        print("使用文脉工坊菜单中的退出或 Command+Q 退出程序。")
    else:
        print("关闭此窗口即可退出程序。")
    # Import after runtime environment setup; mount after all API routes.
    from app.main import app

    if frontend_dir:
        app.mount("/", DesktopStaticFiles(directory=str(frontend_dir), html=True), name="frontend")
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="info",
        timeout_graceful_shutdown=5 if is_macos_app() else None,
    )
    server = uvicorn.Server(config)
    if os.environ.get("NARRATIVE_FORGE_NO_BROWSER") != "1":
        open_browser_when_ready(server, url)
    if is_macos_app():
        from macos_desktop import run_macos_desktop

        run_macos_desktop(server, url, listener)
    else:
        try:
            server.run(sockets=[listener])
            if not server.started:
                raise RuntimeError("本地服务未能完成启动，请检查数据库和启动日志。")
        finally:
            server.should_exit = True


def report_startup_error(exc: BaseException) -> None:
    traceback.print_exc()
    if sys.platform == "win32" and getattr(sys, "frozen", False):
        detail = str(exc)
        for folder in (runtime_dir(app_dir()) / "logs", Path(tempfile.gettempdir()) / "NarrativeForge"):
            try:
                folder.mkdir(parents=True, exist_ok=True)
                log_path = folder / "startup-error.log"
                with log_path.open("a", encoding="utf-8") as log:
                    print(time.strftime("%Y-%m-%d %H:%M:%S"), file=log)
                    traceback.print_exception(exc, file=log)
                detail += f"\n\n日志：{log_path}"
                break
            except OSError:
                continue
        if os.environ.get("NARRATIVE_FORGE_NO_BROWSER") != "1":
            import ctypes

            ctypes.windll.user32.MessageBoxW(None, detail, "文脉工坊启动失败", 0x10)
    if is_macos_app():
        detail = f"文脉工坊启动失败：{exc}"
        escaped = detail.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
        try:
            subprocess.run(
                [
                    "/usr/bin/osascript",
                    "-e",
                    f'display alert "文脉工坊启动失败" message "{escaped}" as critical',
                ],
                check=False,
            )
        except OSError:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        report_startup_error(exc)
        raise SystemExit(1) from exc
