#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
HELPER_DIR="$ROOT_DIR/helper-go"
DIST_DIR="$ROOT_DIR/dist/helper"

mkdir -p "$DIST_DIR/macos-arm64" "$DIST_DIR/macos-x64" "$DIST_DIR/windows-x64"

(
  cd "$HELPER_DIR"
  GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "$DIST_DIR/macos-arm64/eruri-downloader-helper" .
  GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "$DIST_DIR/macos-x64/eruri-downloader-helper" .
  GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "$DIST_DIR/windows-x64/eruri-downloader-helper.exe" .
)

echo "Built helper binaries under $DIST_DIR"
