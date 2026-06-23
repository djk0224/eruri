#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 <chrome-extension-id>" >&2
  exit 1
fi

EXTENSION_ID="$1"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_PATH="$(command -v node)"
HELPER_PATH="$ROOT_DIR/native/eruri-native-helper.js"
WRAPPER_PATH="$ROOT_DIR/native/eruri-native-helper"
MANIFEST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST_PATH="$MANIFEST_DIR/com.eruri.downloader.json"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg is required. Install it first, for example: brew install ffmpeg" >&2
  exit 1
fi
FFMPEG_PATH="$(command -v ffmpeg)"

chmod +x "$HELPER_PATH"
cat > "$WRAPPER_PATH" <<EOF
#!/usr/bin/env bash
export ERURI_FFMPEG_PATH="$FFMPEG_PATH"
exec "$NODE_PATH" "$HELPER_PATH"
EOF
chmod +x "$WRAPPER_PATH"
mkdir -p "$MANIFEST_DIR"
sed \
  -e "s#__WRAPPER_PATH__#$WRAPPER_PATH#g" \
  -e "s#__EXTENSION_ID__#$EXTENSION_ID#g" \
  "$ROOT_DIR/native/com.eruri.downloader.json" > "$MANIFEST_PATH"

echo "Installed native host manifest:"
echo "$MANIFEST_PATH"
echo
echo "NOTE: This is a development-only installer that registers the repo-local Node.js helper."
echo "For clean installs, use ./native/install-helper-mac.sh instead."
