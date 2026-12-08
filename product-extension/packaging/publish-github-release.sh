#!/usr/bin/env bash
# Starts a release. Publishing itself happens in .github/workflows/release.yml:
# pushing the v<version> tag runs the checks, the macOS formula test and the Windows
# Scoop install test, creates the GitHub Release (source tarball + Windows zip) and
# updates the Homebrew tap and the Scoop bucket.
#
#   ./packaging/publish-github-release.sh                 # tag and push
set -euo pipefail

PACKAGING_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$PACKAGING_DIR/.." && pwd)"
REPO_ROOT="$(cd "$ROOT_DIR/.." && pwd)"

# shellcheck source=github-config.sh
source "$PACKAGING_DIR/github-config.sh"

TAG="$(release_tag)"
REPO="${GITHUB_OWNER}/${GITHUB_REPO}"

if [ -n "${1:-}" ]; then
  echo "Unknown option: $1" >&2
  exit 1
fi

cd "$REPO_ROOT"

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree has uncommitted changes. Commit them first." >&2
  exit 1
fi

if [ "$(git rev-parse --abbrev-ref HEAD)" != "main" ]; then
  echo "Release from main (current: $(git rev-parse --abbrev-ref HEAD))." >&2
  exit 1
fi

git fetch --quiet origin main --tags
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "Local main differs from origin/main. Push or pull first." >&2
  exit 1
fi

# A version is published once. Re-uploading changed files under an existing tag
# breaks the checksum for anyone who already has the old tarball.
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "Tag $TAG already exists. Bump \"version\" in product-extension/manifest.json." >&2
  exit 1
fi

run_python "$ROOT_DIR/scripts/check-extension-id.py"

git tag -a "$TAG" -m "Eruri Lecture Downloader $(product_version)"
git push origin "$TAG"

echo
echo "Pushed $TAG. CI now tests Homebrew and Scoop installs, creates the release"
echo "(with the Windows zip) and updates the Homebrew tap and the Scoop bucket:"
echo "  https://github.com/${REPO}/actions"
