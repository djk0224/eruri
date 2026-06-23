#!/usr/bin/env bash
# Shared GitHub release settings for Eruri packaging scripts.
set -euo pipefail

GITHUB_OWNER="${GITHUB_OWNER:-}"
GITHUB_REPO="${GITHUB_REPO:-eruri}"
GITHUB_TAP_REPO="${GITHUB_TAP_REPO:-homebrew-eruri-downloader}"
GITHUB_TAP="${GITHUB_TAP:-${GITHUB_OWNER}/eruri-downloader}"

if [ -z "$GITHUB_OWNER" ] && command -v gh >/dev/null 2>&1; then
  GITHUB_OWNER="$(gh api user -q .login 2>/dev/null || true)"
fi

if [ -z "$GITHUB_OWNER" ]; then
  echo "Set GITHUB_OWNER or log in with: gh auth login" >&2
  exit 1
fi

PACKAGING_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PRODUCT_ROOT="$(cd "$PACKAGING_DIR/.." && pwd)"
MANIFEST_PATH="$PRODUCT_ROOT/manifest.json"

product_version() {
  python3 - "$MANIFEST_PATH" <<'PY'
import json, pathlib, sys
manifest = pathlib.Path(sys.argv[1])
print(json.loads(manifest.read_text(encoding="utf-8"))["version"])
PY
}

release_tag() {
  echo "v$(product_version)"
}

release_tarball_name() {
  echo "eruri-downloader-$(product_version).tar.gz"
}

release_tarball_url() {
  local version
  version="$(product_version)"
  echo "https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/v${version}/$(release_tarball_name)"
}
