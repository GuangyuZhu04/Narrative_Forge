"""Device-local ASGI runtime. No desktop server or network listener is required."""

import asyncio
import hmac
import os
from pathlib import Path
import socket
import threading
import traceback
from http.cookies import SimpleCookie

_thread: threading.Thread | None = None
_server = None
_port = 0
_error = ""
COOKIE_NAME = "novel_android_session"


class DeviceSessionMiddleware:
    """A per-process native capability protects every loopback resource.

    Bind-to-loopback alone is insufficient: other apps can connect to this port.
    The token lives in native memory and an HttpOnly WebView cookie, never URLs.
    """

    def __init__(self, app, token: str, origin: str):
        self.app, self.token, self.origin = app, token, origin

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"}:
            return await self.app(scope, receive, send)
        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        cookies = SimpleCookie()
        try:
            cookies.load(headers.get(b"cookie", b"").decode("latin-1"))
            supplied = cookies[COOKIE_NAME].value if COOKIE_NAME in cookies else ""
        except Exception:
            supplied = ""
        origin = headers.get(b"origin", b"").decode("latin-1")
        host = headers.get(b"host", b"").decode("latin-1")
        allowed = (
            hmac.compare_digest(supplied.encode("utf-8"), self.token.encode("utf-8"))
            and (not origin or origin == self.origin)
            and host == self.origin.removeprefix("http://")
        )
        if not allowed:
            if scope["type"] == "websocket":
                return await send({"type": "websocket.close", "code": 1008})
            await send({"type": "http.response.start", "status": 403,
                        "headers": [(b"content-type", b"application/json"),
                                    (b"cache-control", b"no-store")]})
            return await send({"type": "http.response.body", "body": b'{"detail":"Device session required"}'})

        async def secured_send(message):
            if message["type"] == "http.response.start":
                message["headers"] = list(message.get("headers", [])) + [
                    (b"x-content-type-options", b"nosniff"),
                    (b"x-frame-options", b"DENY"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"content-security-policy", b"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob: data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"),
                ]
                if scope.get("path", "").startswith("/api"):
                    message["headers"].append((b"cache-control", b"no-store"))
            await send(message)

        return await self.app(scope, receive, secured_send)


def start(private_directory: str, web_directory: str, secret: str, session_token: str) -> int:
    """Called once by the process-wide Java runtime holder, off the UI thread."""
    global _thread, _port, _server, _error
    if _thread and _thread.is_alive():
        return _port
    private = Path(private_directory).resolve()
    private.mkdir(parents=True, exist_ok=True)
    (private / "data" / "uploads").mkdir(parents=True, exist_ok=True)
    os.chdir(private)
    os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///" + (private / "data" / "novel_agent.db").as_posix()
    os.environ["SECRET_KEY"] = secret
    os.environ["DEBUG"] = "false"
    os.environ["CORS_ORIGINS"] = "[]"
    os.environ["NOVEL_ANDROID"] = "1"

    # Reserve the port, then pass the same socket to uvicorn: no bind race.
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    listener.setblocking(False)
    _port = listener.getsockname()[1]

    def run():
        global _server, _error
        app = None
        route_count = 0
        try:
            import uvicorn
            from fastapi import HTTPException, Request
            from fastapi.responses import FileResponse, Response
            from fastapi.staticfiles import StaticFiles
            from app.main import app

            route_count = len(app.routes)
            @app.get("/api/mobile/health", include_in_schema=False)
            async def health():
                return {"status": "ready", "storage": "device", "ffmpeg": False}

            wallpaper_path = private / "data" / "appearance" / "wallpaper"

            def image_type(data: bytes) -> str | None:
                if data.startswith(b"\xff\xd8\xff"):
                    return "image/jpeg"
                if data.startswith(b"\x89PNG\r\n\x1a\n"):
                    return "image/png"
                if data.startswith((b"GIF87a", b"GIF89a")):
                    return "image/gif"
                if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
                    return "image/webp"
                return None

            @app.get("/api/mobile/wallpaper", include_in_schema=False)
            async def get_wallpaper():
                if not wallpaper_path.is_file():
                    return Response(status_code=204)
                with wallpaper_path.open("rb") as source:
                    mime = image_type(source.read(16))
                return FileResponse(wallpaper_path, media_type=mime or "application/octet-stream")

            @app.put("/api/mobile/wallpaper", include_in_schema=False)
            async def put_wallpaper(request: Request):
                mime = request.headers.get("content-type", "").split(";", 1)[0].strip()
                if mime not in {"image/jpeg", "image/png", "image/webp", "image/gif"}:
                    raise HTTPException(415, "请选择 JPEG、PNG、WebP 或 GIF 图片")
                content = bytearray()
                async for chunk in request.stream():
                    if len(content) + len(chunk) > 5 * 1024 * 1024:
                        raise HTTPException(413, "壁纸不能超过 5 MB")
                    content.extend(chunk)
                if image_type(bytes(content[:16])) != mime:
                    raise HTTPException(415, "图片格式与文件内容不一致")
                wallpaper_path.parent.mkdir(parents=True, exist_ok=True)
                temporary = wallpaper_path.with_suffix(".pending")
                temporary.write_bytes(content)
                temporary.replace(wallpaper_path)
                return Response(status_code=204)

            @app.delete("/api/mobile/wallpaper", include_in_schema=False)
            async def delete_wallpaper():
                wallpaper_path.unlink(missing_ok=True)
                return Response(status_code=204)

            app.mount("/", StaticFiles(directory=web_directory, html=True), name="mobile-ui")
            wrapped = DeviceSessionMiddleware(app, session_token, f"http://127.0.0.1:{_port}")
            config = uvicorn.Config(wrapped, host="127.0.0.1", port=_port,
                                    loop="asyncio", http="h11", ws="none",
                                    log_level="warning", access_log=False)
            _server = uvicorn.Server(config)
            asyncio.run(_server.serve(sockets=[listener]))
        except BaseException:
            _error = traceback.format_exc()
        finally:
            # This process-wide server owns the device routes until serve() exits.
            # On restart the cached API must not retain the old static mount or handlers.
            if app is not None:
                del app.router.routes[route_count:]
            listener.close()
            _server = None

    _error = ""
    _thread = threading.Thread(target=run, name="novel-device-runtime", daemon=True)
    _thread.start()
    return _port


def get_error() -> str:
    return _error


def stop():
    if _server is not None:
        _server.should_exit = True
