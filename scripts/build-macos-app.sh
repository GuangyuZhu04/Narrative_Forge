#!/bin/bash
set -euo pipefail

usage() {
    cat <<'EOF'
Usage: bash scripts/build-macos-app.sh [--skip-install] [--no-dmg]

Build NarrativeForge.app, a ZIP, a DMG and SHA256SUMS on macOS.
  --skip-install  Reuse the existing build venv and frontend dependencies.
  --no-dmg        Skip the disk image; still produce the app and ZIP.
  --help          Show this help.

Environment:
  PYTHON                           Python 3.11+ executable (first build: python3).
  NARRATIVE_FORGE_CODESIGN_IDENTITY Optional Developer ID Application identity.
  NARRATIVE_FORGE_NOTARY_PROFILE    Optional notarytool keychain profile.
                                   Requires a signing identity.
EOF
}

SKIP_INSTALL=0
BUILD_DMG=1
for argument in "$@"; do
    case "$argument" in
        --skip-install) SKIP_INSTALL=1 ;;
        --no-dmg) BUILD_DMG=0 ;;
        --help|-h) usage; exit 0 ;;
        *) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 1 ;;
    esac
done

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)" == "Darwin" ]] || fail "macOS builds must run on macOS."
command -v npm >/dev/null || fail "Install Node.js 22.12+ or 24 LTS (with npm)."
command -v node >/dev/null || fail "Install Node.js 22.12+ or 24 LTS."
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || (major === 22 && minor < 12)) process.exit(1)' \
    || fail "Vite 8 requires Node.js 22.12+; Node.js 24 LTS is recommended."

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="$ROOT/.venv-macos-build"
BUILD_PYTHON="$VENV/bin/python"
NOTARY_PROFILE="${NARRATIVE_FORGE_NOTARY_PROFILE:-}"
SIGNING_IDENTITY="${NARRATIVE_FORGE_CODESIGN_IDENTITY:-}"
if [[ -n "$NOTARY_PROFILE" ]]; then
    [[ -n "$SIGNING_IDENTITY" ]] || fail "Notarization requires NARRATIVE_FORGE_CODESIGN_IDENTITY."
    xcrun --find notarytool >/dev/null || fail "Install Xcode command line tools for notarization."
fi
if [[ "$BUILD_DMG" == 1 ]]; then
    command -v hdiutil >/dev/null || fail "hdiutil is required to create a DMG."
fi

check_python() {
    command -v "$1" >/dev/null || fail "Install Python 3.11+, or set PYTHON to its executable."
    "$1" -c 'import sys; assert sys.version_info >= (3, 11), "Python 3.11+ is required"'
}
python_identity() {
    "$1" -c 'import os, platform, sys; print(platform.machine(), *sys.version_info[:2], os.path.realpath(sys._base_executable))'
}
check_existing_python() {
    REQUESTED_PYTHON="$(python_identity "$1")"
    EXISTING_PYTHON="$(python_identity "$BUILD_PYTHON")"
    [[ "$REQUESTED_PYTHON" == "$EXISTING_PYTHON" ]] \
        || fail "Build venv uses $EXISTING_PYTHON; requested $REQUESTED_PYTHON. Remove $VENV before changing Python or architecture."
}

if [[ "$SKIP_INSTALL" == 0 ]]; then
    PYTHON_COMMAND="${PYTHON:-python3}"
    if [[ -z "${PYTHON:-}" && -x "$BUILD_PYTHON" ]]; then
        PYTHON_COMMAND="$BUILD_PYTHON"
    fi
    check_python "$PYTHON_COMMAND"
    if [[ ! -x "$BUILD_PYTHON" ]]; then
        "$PYTHON_COMMAND" -m venv "$VENV"
    else
        check_existing_python "$PYTHON_COMMAND"
    fi
    printf '==> Installing build dependencies in %s\n' "$VENV"
    "$BUILD_PYTHON" -m pip install --upgrade pip setuptools wheel
    "$BUILD_PYTHON" -m pip install -e "$ROOT/backend" -r "$ROOT/scripts/requirements-macos-build.txt"
    printf '==> Installing frontend dependencies\n'
    (cd "$ROOT/frontend" && npm ci)
else
    [[ -x "$BUILD_PYTHON" ]] || fail "Build venv missing; run once without --skip-install."
    if [[ -n "${PYTHON:-}" ]]; then
        check_python "$PYTHON"
        check_existing_python "$PYTHON"
    fi
    [[ -x "$ROOT/frontend/node_modules/.bin/tsc" && -x "$ROOT/frontend/node_modules/.bin/vite" ]] \
        || fail "Frontend dependencies missing; run once without --skip-install."
fi

"$BUILD_PYTHON" -c 'import sys, PyInstaller, AppKit, uvicorn, docx; assert sys.version_info >= (3, 11)'
ARCH="$("$BUILD_PYTHON" -c 'import platform; print(platform.machine())')"
case "$ARCH" in
    arm64|x86_64) ;;
    *) fail "Unsupported Python architecture: $ARCH" ;;
esac
DIST="$ROOT/dist/macos/$ARCH"
WORK="$ROOT/build/macos/$ARCH"
APP="$DIST/NarrativeForge.app"
ARCHIVE_NAME="NarrativeForge-macOS-$ARCH"
ZIP="$DIST/$ARCHIVE_NAME.zip"
DMG="$DIST/$ARCHIVE_NAME.dmg"
mkdir -p "$DIST" "$WORK"

printf '==> Building frontend\n'
(cd "$ROOT/frontend" && npm run build)
[[ -f "$ROOT/frontend/dist/index.html" ]] || fail "Frontend index.html was not created."
printf '==> Building macOS icon\n'
bash "$ROOT/scripts/build-macos-icon.sh"
printf '==> Building macOS %s app\n' "$ARCH"
"$BUILD_PYTHON" -m PyInstaller --clean --noconfirm \
    --distpath "$DIST" --workpath "$WORK" "$ROOT/NarrativeForge-macOS.spec"
[[ -x "$APP/Contents/MacOS/NarrativeForge" ]] || fail "PyInstaller did not create the app executable."

clear_bundle_metadata() {
    # Finder metadata is not part of the app and makes strict signing checks fail.
    /usr/bin/xattr -dr com.apple.FinderInfo "$1"
    /usr/bin/xattr -dr com.apple.ResourceFork "$1"
}
clear_bundle_metadata "$APP"

if [[ -n "$SIGNING_IDENTITY" ]]; then
    printf '==> Signing and verifying app\n'
    codesign --force --options runtime --timestamp --sign "$SIGNING_IDENTITY" "$APP"
fi
codesign --verify --deep --strict "$APP"

make_zip() {
    # Preserve modes and symlinks without copying Finder or resource-fork metadata.
    rm -f "$ZIP"
    ditto -c -k --norsrc --noextattr --noqtn --keepParent "$APP" "$ZIP"
}
make_zip
if [[ -n "$NOTARY_PROFILE" ]]; then
    printf '==> Notarizing app\n'
    xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
    xcrun stapler staple "$APP"
    xcrun stapler validate "$APP"
    make_zip
fi

if [[ "$BUILD_DMG" == 1 ]]; then
    printf '==> Creating DMG\n'
    STAGING="$(mktemp -d "${TMPDIR:-/tmp}/narrative-forge-dmg.XXXXXX")"
    trap 'rm -rf "$STAGING"' EXIT
    ditto --norsrc --noextattr --noqtn "$APP" "$STAGING/NarrativeForge.app"
    clear_bundle_metadata "$STAGING/NarrativeForge.app"
    codesign --verify --deep --strict "$STAGING/NarrativeForge.app"
    ln -s /Applications "$STAGING/Applications"
    cp "$ROOT/MACOS_APP.md" "$STAGING/使用说明.md"
    hdiutil create -volname "NarrativeForge" -srcfolder "$STAGING" \
        -ov -format UDZO "$DMG"
    if [[ -n "$SIGNING_IDENTITY" ]]; then
        codesign --timestamp --sign "$SIGNING_IDENTITY" "$DMG"
    fi
    if [[ -n "$NOTARY_PROFILE" ]]; then
        xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
        xcrun stapler staple "$DMG"
        xcrun stapler validate "$DMG"
    fi
    rm -rf "$STAGING"
    trap - EXIT
else
    # A previous full build must not leave an outdated DMG beside the new ZIP.
    rm -f "$DMG"
fi

(cd "$DIST" && {
    shasum -a 256 "$ARCHIVE_NAME.zip"
    if [[ "$BUILD_DMG" == 1 ]]; then shasum -a 256 "$ARCHIVE_NAME.dmg"; fi
} > SHA256SUMS)
printf '\nDone: %s\n' "$APP"
printf 'Distribution: %s\n' "$ZIP"
if [[ "$BUILD_DMG" == 1 ]]; then printf 'Disk image: %s\n' "$DMG"; fi
printf 'Checksums: %s/SHA256SUMS\n' "$DIST"
