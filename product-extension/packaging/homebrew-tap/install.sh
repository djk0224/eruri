#!/usr/bin/env bash
# Local development install: builds a tarball from this checkout and installs it
# through a throwaway local tap (the same path CI tests). Replaces any installed
# eruri-downloader.
set -euo pipefail

TAP_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "== Building source tarball =="
"$TAP_DIR/create-source-tarball.sh"

echo
echo "== Installing and testing eruri-downloader from the local tarball =="
"$TAP_DIR/test-formula-local.sh"

echo
echo "Next steps:"
echo "  1. Chrome → chrome://extensions → Load unpacked → \$(brew --prefix eruri-downloader)/share/eruri-downloader/extension"
echo "  2. eruri-downloader-native-install"
echo "  3. Quit Chrome completely, reopen, reload extension"
echo "  4. eruri-downloader-verify"
