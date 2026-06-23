#!/usr/bin/env bash
set -euo pipefail

TAP_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../github-config.sh
source "$TAP_DIR/../github-config.sh"

VERSION="$(product_version)"
ARCHIVE="$TAP_DIR/sources/$(release_tarball_name)"
FORMULA="$TAP_DIR/Formula/eruri-downloader.rb"
URL="$(release_tarball_url)"

if [ ! -f "$ARCHIVE" ]; then
  echo "Missing archive: $ARCHIVE" >&2
  echo "Run: $TAP_DIR/create-source-tarball.sh" >&2
  exit 1
fi

SHA256="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
HOMEPAGE="https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}"

export VERSION URL SHA256 HOMEPAGE FORMULA
python3 <<'PY'
from pathlib import Path
import os
import re

formula = Path(os.environ["FORMULA"])
text = formula.read_text(encoding="utf-8")
version = os.environ["VERSION"]
url = os.environ["URL"]
sha256 = os.environ["SHA256"]
homepage = os.environ["HOMEPAGE"]

text = re.sub(r'^\s*version\s+".*"$', f'  version "{version}"', text, count=1, flags=re.M)
text = re.sub(r'^\s*url\s+".*"$', f'  url "{url}"', text, count=1, flags=re.M)
text = re.sub(r'^\s*sha256\s+".*"$', f'  sha256 "{sha256}"', text, count=1, flags=re.M)
text = re.sub(r'^\s*homepage\s+".*"$', f'  homepage "{homepage}"', text, count=1, flags=re.M)
formula.write_text(text, encoding="utf-8")
PY

echo "Updated $FORMULA"
echo "  version: $VERSION"
echo "  url:     $URL"
echo "  sha256:  $SHA256"
