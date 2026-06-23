#!/usr/bin/env bash
set -euo pipefail

TAP_DIR="$(cd "$(dirname "$0")" && pwd)"
TAP_NAME="${ERURI_BREW_TAP:-local/eruri-downloader}"

echo "== Building source tarball =="
"$TAP_DIR/create-source-tarball.sh"

SHA256="$(shasum -a 256 "$TAP_DIR/sources/eruri-downloader-0.1.0.tar.gz" | awk '{print $1}')"
FORMULA="$TAP_DIR/Formula/eruri-downloader.rb"
if ! grep -q "$SHA256" "$FORMULA"; then
  echo "Updating sha256 in Formula/eruri-downloader.rb"
  sed -i '' "s/sha256 \".*\"/sha256 \"$SHA256\"/" "$FORMULA"
fi

if [ ! -d "$TAP_DIR/.git" ]; then
  git -C "$TAP_DIR" init -q
fi

git -C "$TAP_DIR" add -A
if ! git -C "$TAP_DIR" diff --cached --quiet; then
  git -C "$TAP_DIR" commit -q -m "Update eruri-downloader 0.1.0 source"
fi

echo
echo "== Tapping $TAP_NAME =="
brew untap "$TAP_NAME" 2>/dev/null || true
brew tap "$TAP_NAME" "$TAP_DIR"
brew trust "$TAP_NAME" 2>/dev/null || true

echo
echo "== Installing eruri-downloader =="
HOMEBREW_NO_AUTO_UPDATE=1 brew install eruri-downloader

echo
PREFIX="$(brew --prefix eruri-downloader)"
echo "Installed to: $PREFIX"
echo
echo "Next steps:"
echo "  1. Chrome → chrome://extensions → Load unpacked → $PREFIX/share/eruri-downloader/extension"
echo "  2. eruri-downloader-native-install <chrome-extension-id>"
echo "  3. Quit Chrome completely, reopen, reload extension"
echo "  4. eruri-downloader-verify"
