#!/usr/bin/env bash
set -euo pipefail

TAP_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../github-config.sh
source "$TAP_DIR/../github-config.sh"

VERSION="$(product_version)"
OUT_DIR="$TAP_DIR/sources"
ARCHIVE="$OUT_DIR/$(release_tarball_name)"
PRODUCT_ROOT="$(cd "$TAP_DIR/../.." && pwd)"
STAGE="$(mktemp -d)"

cleanup() {
  rm -rf "$STAGE"
}
trap cleanup EXIT

mkdir -p "$OUT_DIR"
rm -f "$ARCHIVE"

STAGE_ROOT="$STAGE/eruri-downloader-${VERSION}"
mkdir -p "$STAGE_ROOT"

tar -C "$PRODUCT_ROOT" \
  -cf - \
  manifest.json \
  icons \
  src \
  helper-go \
  packaging/homebrew-tap/bin \
  | tar -C "$STAGE_ROOT" -xf -

tar -czf "$ARCHIVE" -C "$STAGE" "eruri-downloader-${VERSION}"

SHA256="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
echo "Created: $ARCHIVE"
echo "version: $VERSION"
echo "sha256: $SHA256"
echo
echo "Run update-formula-release.sh to sync Formula/eruri-downloader.rb"
