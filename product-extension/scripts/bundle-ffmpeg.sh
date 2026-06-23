#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist/helper"

usage() {
  cat <<EOF
Usage:
  $0 --help
  $0 --check
  $0 --copy-macos-arm64 [ffmpeg-path]
  $0 --copy-macos-x64 [ffmpeg-path]

Release packaging requires ffmpeg next to each helper binary:

  dist/helper/macos-arm64/ffmpeg
  dist/helper/macos-x64/ffmpeg
  dist/helper/windows-x64/ffmpeg.exe

Windows ffmpeg is not copied automatically from macOS. Download a static build and place:

  dist/helper/windows-x64/ffmpeg.exe

Suggested source:
  https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip
  -> extract bin/ffmpeg.exe into dist/helper/windows-x64/ffmpeg.exe
EOF
}

copy_ffmpeg() {
  local target="$1"
  local source="${2:-$(command -v ffmpeg)}"
  if [[ ! -x "$source" ]]; then
    echo "ffmpeg not found: $source" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$target")"
  cp "$source" "$target"
  chmod +x "$target"
  echo "Copied $source -> $target"
}

case "${1:-}" in
  --help|-h|"")
    usage
    ;;
  --check)
    "$ROOT_DIR/scripts/verify-release-assets.sh"
    ;;
  --copy-macos-arm64)
    copy_ffmpeg "$DIST_DIR/macos-arm64/ffmpeg" "${2:-}"
    ;;
  --copy-macos-x64)
    copy_ffmpeg "$DIST_DIR/macos-x64/ffmpeg" "${2:-}"
    ;;
  *)
    echo "Unknown option: $1" >&2
    usage
    exit 1
    ;;
esac
