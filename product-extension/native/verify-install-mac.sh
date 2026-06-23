#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"
case "$ARCH" in
  arm64) HELPER_ARCH="macos-arm64" ;;
  x86_64) HELPER_ARCH="macos-x64" ;;
  *) echo "Unsupported macOS architecture: $ARCH" >&2; exit 1 ;;
esac

HELPER_DIST="$ROOT_DIR/dist/helper/$HELPER_ARCH/eruri-downloader-helper"
FFMPEG_DIST="$ROOT_DIR/dist/helper/$HELPER_ARCH/ffmpeg"
MANIFEST_PATH="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.eruri.downloader.json"
APP_SUPPORT="$HOME/Library/Application Support/EruriDownloader"
HELPER_INSTALLED="$APP_SUPPORT/eruri-downloader-helper"
FFMPEG_INSTALLED="$APP_SUPPORT/ffmpeg"

fail=0

check() {
  if "$@"; then
    echo "[OK] $1"
  else
    echo "[FAIL] $1"
    fail=1
  fi
}

echo "== Product layout ($ROOT_DIR) =="
[ -f "$ROOT_DIR/manifest.json" ] && echo "[OK] manifest.json exists" || { echo "[FAIL] manifest.json missing"; fail=1; }
[ -x "$HELPER_DIST" ] && echo "[OK] dist helper: $HELPER_DIST" || { echo "[FAIL] dist helper missing: $HELPER_DIST"; fail=1; }
[ -x "$FFMPEG_DIST" ] && echo "[OK] dist ffmpeg: $FFMPEG_DIST" || echo "[WARN] dist ffmpeg missing: $FFMPEG_DIST"

echo
echo "== Native host install =="
if [ -f "$MANIFEST_PATH" ]; then
  MANIFEST_HELPER="$(python3 - <<'PY'
import json, os
path = os.path.expanduser("~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.eruri.downloader.json")
with open(path, encoding="utf-8") as f:
    print(json.load(f).get("path", ""))
PY
)"
  echo "Manifest: $MANIFEST_PATH"
  echo "Registered path: $MANIFEST_HELPER"

  if [ -x "$MANIFEST_HELPER" ]; then
    echo "[OK] registered helper is executable"
  else
    echo "[FAIL] registered helper missing or not executable"
    fail=1
  fi

  if [[ "$MANIFEST_HELPER" == "$APP_SUPPORT/"* ]]; then
    echo "[OK] production install path (Application Support/EruriDownloader)"
  elif [[ "$MANIFEST_HELPER" == "$ROOT_DIR/"* ]]; then
    echo "[WARN] development install path (repo native/) — use install-helper-mac.sh for clean install"
  else
    echo "[WARN] unexpected helper path: $MANIFEST_HELPER"
  fi

  if [[ "$MANIFEST_HELPER" == *.sh ]]; then
    echo "[OK] manifest uses launcher script"
  fi

  if [ -x "$FFMPEG_INSTALLED" ]; then
    echo "[OK] bundled ffmpeg installed: $FFMPEG_INSTALLED"
  elif command -v ffmpeg >/dev/null 2>&1; then
    echo "[WARN] bundled ffmpeg missing, PATH ffmpeg available: $(command -v ffmpeg)"
  else
    echo "[FAIL] ffmpeg not found next to helper or on PATH"
    fail=1
  fi
else
  echo "[FAIL] native manifest not installed: $MANIFEST_PATH"
  echo "Run: ./native/install-helper-mac.sh <chrome-extension-id>"
  fail=1
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "Verify passed."
else
  echo "Verify failed."
  exit 1
fi
