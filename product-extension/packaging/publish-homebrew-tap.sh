#!/usr/bin/env bash
set -euo pipefail

PACKAGING_DIR="$(cd "$(dirname "$0")" && pwd)"
TAP_DIR="$PACKAGING_DIR/homebrew-tap"
WORK_DIR="$(mktemp -d)"

# shellcheck source=github-config.sh
source "$PACKAGING_DIR/github-config.sh"

cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required." >&2
  exit 1
fi

if ! gh repo view "${GITHUB_OWNER}/${GITHUB_TAP_REPO}" >/dev/null 2>&1; then
  gh repo create "${GITHUB_OWNER}/${GITHUB_TAP_REPO}" --public --description "Homebrew tap for Eruri Lecture Downloader"
fi

# CI passes an https remote with a token; locally the SSH remote is used.
TAP_REMOTE="${TAP_REMOTE:-git@github.com:${GITHUB_OWNER}/${GITHUB_TAP_REPO}.git}"

git clone --depth 1 "$TAP_REMOTE" "$WORK_DIR/tap" 2>/dev/null || {
  mkdir -p "$WORK_DIR/tap"
  git -C "$WORK_DIR/tap" init -q
  git -C "$WORK_DIR/tap" remote add origin "$TAP_REMOTE"
}

mkdir -p "$WORK_DIR/tap/Formula"
cp "$TAP_DIR/Formula/eruri-downloader.rb" "$WORK_DIR/tap/Formula/eruri-downloader.rb"
cp "$TAP_DIR/README.md" "$WORK_DIR/tap/README.md"

git -C "$WORK_DIR/tap" add Formula README.md
if git -C "$WORK_DIR/tap" diff --cached --quiet; then
  echo "Homebrew tap already up to date."
  exit 0
fi

VERSION="$(product_version)"
git -C "$WORK_DIR/tap" -c user.name="${GIT_AUTHOR_NAME:-github-actions[bot]}" \
  -c user.email="${GIT_AUTHOR_EMAIL:-41898282+github-actions[bot]@users.noreply.github.com}" \
  commit -m "eruri-downloader ${VERSION}"
git -C "$WORK_DIR/tap" branch -M main
git -C "$WORK_DIR/tap" push -u origin main

echo "Published tap: https://github.com/${GITHUB_OWNER}/${GITHUB_TAP_REPO}"
