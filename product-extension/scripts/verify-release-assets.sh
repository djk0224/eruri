#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist/helper"

require_file() {
  if [[ ! -f "$1" ]]; then
    echo "Missing: $1" >&2
    return 1
  fi
}

echo "Checking bundled release assets under $DIST_DIR"

missing=0
while IFS= read -r path; do
  if ! require_file "$path"; then
    missing=1
  else
    echo "[OK] $path"
  fi
done <<EOF
$DIST_DIR/macos-arm64/eruri-downloader-helper
$DIST_DIR/macos-arm64/ffmpeg
$DIST_DIR/macos-x64/eruri-downloader-helper
$DIST_DIR/macos-x64/ffmpeg
$DIST_DIR/windows-x64/eruri-downloader-helper.exe
$DIST_DIR/windows-x64/ffmpeg.exe
EOF

if (( missing )); then
  echo >&2
  echo "Bundled ffmpeg is required for release packaging." >&2
  echo "helper-go/build.sh only builds the Go helper; it does not bundle ffmpeg." >&2
  echo "Copy static ffmpeg binaries into dist/helper/<platform>/, then rerun:" >&2
  echo "  ./scripts/bundle-ffmpeg.sh --help" >&2
  exit 1
fi

echo "All bundled helper/ffmpeg assets are present."
