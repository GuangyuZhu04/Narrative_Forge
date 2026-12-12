"""Exercise the actual packaged runtime on a host Python 3.11 interpreter.

Run in a fresh process: python android-app/runtime/tests/runtime_smoke.py
The same entry point is called by Java on device. No provider credentials needed.
"""
import json
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile
import time
import urllib.error
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import mobile_server


def run():
    with tempfile.TemporaryDirectory(prefix="novel-android-smoke-") as temporary:
        root = Path(temporary)
        web = root / "web"
        web.mkdir()
        (web / "index.html").write_text("<!doctype html><title>Mobile workspace</title>", encoding="utf-8")
        token, secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        port = mobile_server.start(str(root / "workspace"), str(web), secret, token)
        origin = f"http://127.0.0.1:{port}"

        def request(path, body=None, authenticated=True, extra_headers=None, method=None, raw=None):
            headers = {"Content-Type": "application/json"}
            if authenticated:
                headers["Cookie"] = f"{mobile_server.COOKIE_NAME}={token}"
            headers.update(extra_headers or {})
            query = urllib.request.Request(origin + path,
                data=raw if raw is not None else (json.dumps(body).encode() if body is not None else None),
                headers=headers, method=method)
            try:
                response = urllib.request.urlopen(query, timeout=10)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                payload = response.read()
                try:
                    payload = json.loads(payload)
                except (ValueError, UnicodeDecodeError):
                    pass
                return response.status, payload, response.headers

        def wait_ready():
            for _ in range(150):
                error = mobile_server.get_error()
                assert not error, error
                try:
                    if request("/api/mobile/health")[0] == 200:
                        return
                except (urllib.error.URLError, TimeoutError, ConnectionResetError):
                    pass
                time.sleep(0.1)
            raise AssertionError("Runtime startup timed out")

        try:
            wait_ready()
            assert request("/api/mobile/health", authenticated=False)[0] == 403
            assert request("/api/v1/projects", extra_headers={"Origin": "https://attacker.invalid"})[0] == 403
            assert request("/", extra_headers={"Host": "attacker.invalid"})[0] == 403
            status, page, headers = request("/")
            assert status == 200 and b"Mobile workspace" in page
            assert headers["X-Frame-Options"] == "DENY"
            assert "frame-src 'none'" in headers["Content-Security-Policy"]
            assert request("/api/mobile/wallpaper")[0] == 204
            png = b"\x89PNG\r\n\x1a\n" + b"test-image-payload"
            assert request("/api/mobile/wallpaper", raw=png, method="PUT",
                           extra_headers={"Content-Type": "image/png"})[0] == 204
            status, stored, image_headers = request("/api/mobile/wallpaper")
            assert status == 200 and stored == png and image_headers["Content-Type"] == "image/png"
            assert request("/api/mobile/wallpaper", raw=b"<svg></svg>", method="PUT",
                           extra_headers={"Content-Type": "image/png"})[0] == 415
            assert request("/api/mobile/wallpaper", raw=png + bytes(5 * 1024 * 1024), method="PUT",
                           extra_headers={"Content-Type": "image/png"})[0] == 413
            assert request("/api/mobile/wallpaper")[1] == png
            assert request("/api/mobile/wallpaper", method="DELETE")[0] == 204

            status, project, _ = request("/api/v1/projects", {"name": "设备上的小说", "genre": "科幻"})
            assert status == 201, project
            project_id = project["id"]
            status, projects, _ = request("/api/v1/projects")
            assert status == 200 and projects["data"][0]["name"] == "设备上的小说"
            status, config, _ = request(f"/api/v1/projects/{project_id}/audiobook/config")
            assert status == 200 and config["use_ffmpeg"] is False
            status, config, _ = request(f"/api/v1/projects/{project_id}/audiobook/config", {
                "provider": "openai_compatible", "base_url": "https://example.invalid/v1",
                "use_ffmpeg": True,
            }, method="PUT")
            assert status == 200 and config["use_ffmpeg"] is False, config

            key = "sk-smoke-test-not-a-real-key"
            status, llm, _ = request("/api/v1/llm-configs", {
                "provider": "openai_compatible", "base_url": "https://example.invalid/v1",
                "model_name": "smoke-model", "api_key": key,
            })
            assert status == 201, llm
            database = root / "workspace" / "data" / "novel_agent.db"
            with closing(sqlite3.connect(database)) as db:
                assert db.execute("SELECT name FROM projects").fetchone()[0] == "设备上的小说"
                encrypted = db.execute("SELECT api_key_encrypted FROM llm_configs").fetchone()[0]
                assert key not in encrypted
            from app.core.security import decrypt_api_key
            assert decrypt_api_key(encrypted) == key
            mobile_server.stop()
            mobile_server._thread.join(timeout=10)
            assert not mobile_server._thread.is_alive()
            new_web = root / "updated-web"
            new_web.mkdir()
            (new_web / "index.html").write_text("Updated workspace", encoding="utf-8")
            token = secrets.token_urlsafe(32)
            port = mobile_server.start(str(root / "workspace"), str(new_web), secret, token)
            origin = f"http://127.0.0.1:{port}"
            wait_ready()
            assert request("/")[1] == b"Updated workspace"
            assert request("/api/v1/projects")[1]["data"][0]["id"] == project_id
            print("PASS: device boot, private SQLite CRUD, encrypted provider key, session/Origin/Host protection, UI headers, wallpaper persistence/type/size limits, FFmpeg disabled")
        finally:
            mobile_server.stop()
            if mobile_server._thread:
                mobile_server._thread.join(timeout=10)
            # Windows cannot remove the active cwd. Android owns its private cwd.
            import os
            os.chdir(Path(__file__).resolve().parents[3])


if __name__ == "__main__":
    run()
