#!/usr/bin/env bash
# Installs the formula from the tarball built by create-source-tarball.sh through a
# throwaway local tap, then runs `brew test`. Used by CI and for local checks on a Mac.
set -euo pipefail

TAP_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../github-config.sh
source "$TAP_DIR/../github-config.sh"

ARCHIVE="$TAP_DIR/sources/$(release_tarball_name)"
TEST_TAP="${ERURI_TEST_TAP:-local/eruri-test}"

if [ ! -f "$ARCHIVE" ]; then
  echo "Missing archive: $ARCHIVE" >&2
  echo "Run: $TAP_DIR/create-source-tarball.sh" >&2
  exit 1
fi

SHA256="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"

brew untap "$TEST_TAP" >/dev/null 2>&1 || true
brew tap-new --no-git "$TEST_TAP" >/dev/null
brew trust "$TEST_TAP" >/dev/null 2>&1 || true

FORMULA="$(brew --repository "$TEST_TAP")/Formula/eruri-downloader.rb"
sed \
  -e "s|^  url \".*\"|  url \"file://$ARCHIVE\"|" \
  -e "s|^  sha256 \".*\"|  sha256 \"$SHA256\"|" \
  "$TAP_DIR/Formula/eruri-downloader.rb" > "$FORMULA"

export HOMEBREW_NO_AUTO_UPDATE=1
if brew list --formula eruri-downloader >/dev/null 2>&1; then
  brew uninstall --formula eruri-downloader
fi
brew install --build-from-source "$TEST_TAP/eruri-downloader"
brew test "$TEST_TAP/eruri-downloader"

PREFIX="$(brew --prefix "$TEST_TAP/eruri-downloader")"
echo
echo "Formula installed and tested: $PREFIX"
echo "Extension folder: $PREFIX/share/eruri-downloader/extension"
