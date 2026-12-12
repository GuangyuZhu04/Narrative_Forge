# -*- mode: python ; coding: utf-8 -*-

import os
import platform
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

if sys.platform != "darwin":
    raise SystemExit("Build the macOS app on macOS using scripts/build-macos-app.sh.")

ROOT = Path(SPECPATH).resolve()
FRONTEND_DIST = ROOT / "frontend" / "dist"
APP_ICON = ROOT / "assets" / "macos" / "NarrativeForge.icns"
ARCH = platform.machine()
IDENTITY = os.environ.get("NARRATIVE_FORGE_CODESIGN_IDENTITY") or None

if ARCH not in {"arm64", "x86_64"}:
    raise SystemExit(f"Unsupported Python architecture: {ARCH}")
if not (FRONTEND_DIST / "index.html").is_file():
    raise SystemExit("Missing frontend/dist/index.html. Run scripts/build-macos-app.sh first.")
if not APP_ICON.is_file():
    raise SystemExit("Missing assets/macos/NarrativeForge.icns. Run scripts/build-macos-icon.sh first.")

a = Analysis(
    [str(ROOT / "backend" / "desktop_launcher.py")],
    pathex=[str(ROOT / "backend")],
    binaries=[],
    datas=[(str(FRONTEND_DIST), "frontend_dist")],
    hiddenimports=collect_submodules("app")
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

# An onedir, windowed bundle avoids extracting executables on every launch.
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="NarrativeForge",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    argv_emulation=False,
    target_arch=ARCH,
    codesign_identity=IDENTITY,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="NarrativeForge",
)
app = BUNDLE(
    coll,
    name="NarrativeForge.app",
    icon=str(APP_ICON),
    bundle_identifier="com.narrativeforge.desktop",
    version="0.1.0",
    info_plist={
        "CFBundleDisplayName": "文脉工坊",
        "CFBundleShortVersionString": "0.1.0",
        "NSHighResolutionCapable": True,
        "NSHumanReadableCopyright": "Narrative Forge contributors",
    },
)
