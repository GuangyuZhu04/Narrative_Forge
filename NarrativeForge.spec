# -*- mode: python ; coding: utf-8 -*-

import argparse
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).resolve()
FRONTEND_DIST = ROOT / "frontend" / "dist"
options = argparse.ArgumentParser()
options.add_argument("--fast-start", action="store_true")
fast_start = options.parse_args().fast_start
APP_HIDDEN_IMPORTS = collect_submodules("app")

if not (FRONTEND_DIST / "index.html").exists():
    raise SystemExit(
        "Missing frontend/dist/index.html. Run scripts/build-windows-exe.ps1 first."
    )

a = Analysis(
    [str(ROOT / "backend" / "desktop_launcher.py")],
    pathex=[str(ROOT / "backend")],
    binaries=[],
    datas=[
        (str(FRONTEND_DIST), "frontend_dist"),
        (str(ROOT / "backend" / ".env.example"), "."),
    ],
    hiddenimports=APP_HIDDEN_IMPORTS
    + [
        "aiosqlite",
        "uvicorn.logging",
        "uvicorn.loops.auto",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets.auto",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

embedded = [] if fast_start else [a.binaries, a.datas]
exe = EXE(
    pyz,
    a.scripts,
    *embedded,
    [],
    exclude_binaries=fast_start,
    name="NarrativeForge",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

if fast_start:
    coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=True, name="NarrativeForge")
