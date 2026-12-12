"""Preview any of the three UIs using isolated Android runtime data."""
import json
from pathlib import Path
import secrets
import sys
import time
import urllib.request

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'runtime'))
import mobile_server

build = sys.argv[1] if len(sys.argv) > 1 else 'android'
if build != 'android':
    # The Android UI uses hash routes; desktop BrowserRouter needs the same
    # page fallback as desktop_launcher, without changing the mobile runtime.
    import fastapi.staticfiles
    from starlette.exceptions import HTTPException
    from starlette.staticfiles import StaticFiles

    class DesktopPreviewFiles(StaticFiles):
        async def get_response(self, path, scope):
            try:
                return await super().get_response(path, scope)
            except HTTPException as error:
                page = path.replace('\\', '/')
                if error.status_code == 404 and (page == 'settings' or page.startswith('projects/')):
                    return await super().get_response('index.html', scope)
                raise

    fastapi.staticfiles.StaticFiles = DesktopPreviewFiles
frontends = {
    'android': root / 'dist',
    'root': root.parent / 'frontend/dist',
    'opensource': root.parent / 'open_source_release/narrative-forge/frontend/dist',
}
private = root / '.tools' / f'reading-preview-{build}'
private.mkdir(parents=True, exist_ok=True)
token = secrets.token_urlsafe(32)
port = mobile_server.start(str(private), str(frontends[build]), 'isolated-reading-test-secret', token)
origin = f'http://127.0.0.1:{port}'
cookie = f'{mobile_server.COOKIE_NAME}={token}'
for _ in range(120):
    if mobile_server.get_error():
        raise RuntimeError(mobile_server.get_error())
    try:
        request = urllib.request.Request(origin + '/api/mobile/health', headers={'Cookie': cookie})
        with urllib.request.urlopen(request, timeout=1) as response:
            if response.status == 200:
                break
    except (OSError, TimeoutError):
        time.sleep(.25)
else:
    raise RuntimeError('Isolated reading preview failed to start')
if build != 'android':
    request = urllib.request.Request(origin + '/projects/preview/novel', headers={'Cookie': cookie})
    with urllib.request.urlopen(request, timeout=3) as response:
        assert b'<div id="root">' in response.read(), 'Desktop page fallback is missing'
(root / '.tools' / f'reading-preview-{build}.json').write_text(json.dumps({'origin': origin, 'cookie': cookie}), encoding='utf-8')
print(f'Isolated {build} reading preview ready: {origin}', flush=True)
try:
    while True:
        time.sleep(1)
except KeyboardInterrupt:
    mobile_server.stop()
