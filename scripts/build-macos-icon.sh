#!/bin/bash
set -euo pipefail

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    printf 'Usage: bash scripts/build-macos-icon.sh\n\nConvert assets/macos/NarrativeForge.png into assets/macos/NarrativeForge.icns.\n'
    exit 0
fi
[[ "$#" == 0 ]] || fail "This script accepts no arguments; use --help for usage."
[[ "$(uname -s)" == "Darwin" ]] || fail "macOS icon generation must run on macOS."
command -v sips >/dev/null || fail "sips is required to resize the icon."
command -v iconutil >/dev/null || fail "iconutil is required to create the ICNS icon."

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="$ROOT/assets/macos/NarrativeForge.png"
OUTPUT="$ROOT/assets/macos/NarrativeForge.icns"
[[ -f "$SOURCE" ]] || fail "Missing icon source: $SOURCE. Save a square PNG of at least 1024x1024 there before building."

PROPERTIES="$(sips -g format -g pixelWidth -g pixelHeight -g hasAlpha "$SOURCE")"
FORMAT="$(printf '%s\n' "$PROPERTIES" | awk '/^[[:space:]]*format:/ { print $2 }')"
WIDTH="$(printf '%s\n' "$PROPERTIES" | awk '/^[[:space:]]*pixelWidth:/ { print $2 }')"
HEIGHT="$(printf '%s\n' "$PROPERTIES" | awk '/^[[:space:]]*pixelHeight:/ { print $2 }')"
HAS_ALPHA="$(printf '%s\n' "$PROPERTIES" | awk '/^[[:space:]]*hasAlpha:/ { print $2 }')"
[[ "$FORMAT" == "png" && "$WIDTH" =~ ^[0-9]+$ && "$WIDTH" == "$HEIGHT" && "$WIDTH" -ge 1024 ]] \
    || fail "Icon source must be a square PNG of at least 1024x1024: $SOURCE."
[[ "$HAS_ALPHA" == yes ]] || fail "Icon source must have an alpha channel to preserve transparent edges: $SOURCE."

STAGING="$(mktemp -d "${TMPDIR:-/tmp}/narrative-forge-icon.XXXXXX")"
trap 'rm -rf "$STAGING"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
ICONSET="$STAGING/NarrativeForge.iconset"
mkdir -p "$ICONSET"

# Each logical size includes a Retina representation; sips preserves PNG alpha.
while read -r name size; do
    sips -s format png -z "$size" "$size" "$SOURCE" --out "$ICONSET/$name" >/dev/null
    RESIZED_ALPHA="$(sips -g hasAlpha "$ICONSET/$name" | awk '/^[[:space:]]*hasAlpha:/ { print $2 }')"
    [[ "$RESIZED_ALPHA" == yes ]] || fail "Resizing lost the alpha channel in $name."
done <<'EOF'
icon_16x16.png 16
icon_16x16@2x.png 32
icon_32x32.png 32
icon_32x32@2x.png 64
icon_128x128.png 128
icon_128x128@2x.png 256
icon_256x256.png 256
icon_256x256@2x.png 512
icon_512x512.png 512
icon_512x512@2x.png 1024
EOF

iconutil -c icns "$ICONSET" -o "$STAGING/NarrativeForge.icns"
[[ -s "$STAGING/NarrativeForge.icns" ]] || fail "iconutil did not create the ICNS icon."
mv "$STAGING/NarrativeForge.icns" "$OUTPUT"
printf 'Icon: %s\n' "$OUTPUT"
