#!/usr/bin/env bash
# Builds the Windows release zip: the Chrome extension, the Go helper (.exe) and the
# PowerShell installers. ffmpeg is not bundled: Scoop installs it as a dependency,
# and install.bat falls back to winget (Gyan.FFmpeg) when it is missing.
#
# Output: packaging/windows/out/eruri-downloader-windows.zip
# The zip root is the extension folder (manifest.json at the top).
set -euo pipefail

PACKAGING_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$PACKAGING_DIR/../.." && pwd)"
OUT_DIR="$PACKAGING_DIR/out"
ZIP_NAME="eruri-downloader-windows.zip"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cd "$ROOT_DIR"

# Only tracked files, so a dirty working tree cannot leak into a release.
files="$(git ls-files -- manifest.json 'src/*' 'icons/*' install.bat INSTALL-WINDOWS.md \
  native/install-helper-windows.ps1 native/verify-install-windows.ps1 native/uninstall-helper-windows.ps1)"
while IFS= read -r file; do
  mkdir -p "$STAGE/$(dirname "$file")"
  cp "$file" "$STAGE/$file"
done <<<"$files"

echo "== Build Windows helper =="
mkdir -p "$STAGE/dist/helper/windows-x64"
(
  cd helper-go
  GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" \
    -o "$STAGE/dist/helper/windows-x64/eruri-downloader-helper.exe" .
)

mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR/$ZIP_NAME"
(cd "$STAGE" && zip -qr -X "$OUT_DIR/$ZIP_NAME" .)

echo "== Verify zip contents =="
listing="$(unzip -Z1 "$OUT_DIR/$ZIP_NAME")"
for required in manifest.json src/background.js src/popup/popup.html icons/icon128.png install.bat \
  native/install-helper-windows.ps1 native/verify-install-windows.ps1 native/uninstall-helper-windows.ps1 \
  dist/helper/windows-x64/eruri-downloader-helper.exe; do
  if ! grep -qxF "$required" <<<"$listing"; then
    echo "Windows zip is missing $required" >&2
    exit 1
  fi
done
if grep -q '\.\(sh\|go\)$\|^tests/\|^helper-go/' <<<"$listing"; then
  echo "Windows zip contains development files:" >&2
  grep '\.\(sh\|go\)$\|^tests/\|^helper-go/' <<<"$listing" >&2
  exit 1
fi

echo "Created $OUT_DIR/$ZIP_NAME ($(wc -c <"$OUT_DIR/$ZIP_NAME") bytes)"
