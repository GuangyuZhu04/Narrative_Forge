"""Run the bundled runtime against isolated preview data (never the desktop database)."""
import json
from pathlib import Path
import secrets
import sys
import time
import urllib.request

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "runtime"))
import mobile_server

private = root / ".tools" / "preview-data"
private.mkdir(parents=True, exist_ok=True)
token = secrets.token_urlsafe(32)
port = mobile_server.start(str(private), str(root / "dist"), "preview-only-device-secret", token)
origin = f"http://127.0.0.1:{port}"
cookie = f"{mobile_server.COOKIE_NAME}={token}"
for _ in range(120):
    if mobile_server.get_error():
        raise RuntimeError(mobile_server.get_error())
    try:
        request = urllib.request.Request(origin + "/api/mobile/health", headers={"Cookie": cookie})
        with urllib.request.urlopen(request, timeout=1) as response:
            if response.status == 200:
                break
    except (OSError, TimeoutError):
        time.sleep(0.25)
else:
    raise RuntimeError("Preview runtime failed to start")
(root / ".tools" / "preview.json").write_text(json.dumps({"origin": origin, "cookie": cookie}), encoding="utf-8")
print(f"Isolated Android preview ready: {origin}", flush=True)
try:
    while True:
        time.sleep(1)
except KeyboardInterrupt:
    mobile_server.stop()
