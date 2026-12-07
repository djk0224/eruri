#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [chrome-extension-id]" >&2
  exit 1
fi

# Fixed by the "key" in manifest.json; pass a value only for a custom build.
EXTENSION_ID="${1:-lkgeajkjfaagnfgpebhbfecnjeohdela}"
if ! [[ "$EXTENSION_ID" =~ ^[a-p]{32}$ ]]; then
  echo "Invalid extension ID: $EXTENSION_ID (expected 32 letters a-p)" >&2
  exit 1
fi
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"
case "$ARCH" in
  arm64) HELPER_ARCH="macos-arm64" ;;
  x86_64) HELPER_ARCH="macos-x64" ;;
  *) echo "Unsupported macOS architecture: $ARCH" >&2; exit 1 ;;
esac

HELPER_SOURCE="$ROOT_DIR/dist/helper/$HELPER_ARCH/eruri-downloader-helper"
FFMPEG_SOURCE="$ROOT_DIR/dist/helper/$HELPER_ARCH/ffmpeg"
if [ ! -x "$HELPER_SOURCE" ]; then
  echo "Helper binary not found: $HELPER_SOURCE" >&2
  echo "Use the release zip from package-release.sh, not helper-go/build.sh alone." >&2
  exit 1
fi

if [ ! -x "$FFMPEG_SOURCE" ]; then
  if command -v ffmpeg >/dev/null 2>&1; then
    echo "Bundled ffmpeg missing in release package: $FFMPEG_SOURCE" >&2
    echo "This package is incomplete. Re-download the release zip or run scripts/bundle-ffmpeg.sh before packaging." >&2
    exit 1
  fi
  echo "Bundled ffmpeg not found and ffmpeg is not on PATH." >&2
  exit 1
fi

APP_SUPPORT="$HOME/Library/Application Support/EruriDownloader"
HELPER_TARGET="$APP_SUPPORT/eruri-downloader-helper"
FFMPEG_TARGET="$APP_SUPPORT/ffmpeg"
LAUNCHER_TARGET="$APP_SUPPORT/eruri-downloader-helper.sh"
MANIFEST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST_PATH="$MANIFEST_DIR/com.eruri.downloader.json"

mkdir -p "$APP_SUPPORT" "$MANIFEST_DIR"
cp "$HELPER_SOURCE" "$HELPER_TARGET"
cp "$FFMPEG_SOURCE" "$FFMPEG_TARGET"
chmod +x "$HELPER_TARGET" "$FFMPEG_TARGET"

cat > "$LAUNCHER_TARGET" <<EOF
#!/usr/bin/env bash
export ERURI_FFMPEG_PATH="$FFMPEG_TARGET"
exec "$HELPER_TARGET"
EOF
chmod +x "$LAUNCHER_TARGET"

cat > "$MANIFEST_PATH" <<EOF
{
  "name": "com.eruri.downloader",
  "description": "Eruri Downloader native helper",
  "path": "$LAUNCHER_TARGET",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXTENSION_ID/"
  ]
}
EOF

if [ ! -x "$HELPER_TARGET" ] || [ ! -x "$FFMPEG_TARGET" ] || [ ! -x "$LAUNCHER_TARGET" ]; then
  echo "Install verification failed under $APP_SUPPORT" >&2
  exit 1
fi

echo "Installed native helper launcher:"
echo "$LAUNCHER_TARGET"
echo "Installed native helper binary:"
echo "$HELPER_TARGET"
echo "Installed bundled ffmpeg:"
echo "$FFMPEG_TARGET"
echo "Installed native host manifest:"
echo "$MANIFEST_PATH"
echo
echo "Next: restart Chrome completely, reload the extension, then run:"
echo "  ./native/verify-install-mac.sh"
