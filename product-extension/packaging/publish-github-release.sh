#!/usr/bin/env bash
# Starts a release. Publishing itself happens in .github/workflows/release.yml:
# pushing the v<version> tag runs the checks, the macOS formula test, creates the
# GitHub Release and updates the Homebrew tap.
#
#   ./packaging/publish-github-release.sh                 # tag and push
#   ./packaging/publish-github-release.sh --windows-zip   # after CI: attach the Windows zip
set -euo pipefail

PACKAGING_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$PACKAGING_DIR/.." && pwd)"
REPO_ROOT="$(cd "$ROOT_DIR/.." && pwd)"

# shellcheck source=github-config.sh
source "$PACKAGING_DIR/github-config.sh"

TAG="$(release_tag)"
REPO="${GITHUB_OWNER}/${GITHUB_REPO}"

if [ "${1:-}" = "--windows-zip" ]; then
  # The zip bundles ffmpeg binaries that are not in git (see scripts/bundle-ffmpeg.sh),
  # so it is built on a maintainer machine and attached to the release CI created.
  if ! gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
    echo "Release $TAG does not exist yet. Push the tag and wait for CI first." >&2
    exit 1
  fi
  "$ROOT_DIR/package-release.sh"
  gh release upload "$TAG" --repo "$REPO" "$REPO_ROOT/eruri-lecture-downloader-product.zip"
  echo "Attached Windows zip to $TAG."
  exit 0
fi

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

python3 "$ROOT_DIR/scripts/check-extension-id.py"

git tag -a "$TAG" -m "Eruri Lecture Downloader $(product_version)"
git push origin "$TAG"

echo
echo "Pushed $TAG. CI now tests the formula, creates the release and updates the tap:"
echo "  https://github.com/${REPO}/actions"
echo "When it finishes, attach the Windows zip with:"
echo "  ./packaging/publish-github-release.sh --windows-zip"
