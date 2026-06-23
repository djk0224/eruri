#!/usr/bin/env bash
set -euo pipefail

PACKAGING_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$PACKAGING_DIR/.." && pwd)"
REPO_ROOT="$(cd "$ROOT_DIR/.." && pwd)"

# shellcheck source=../github-config.sh
source "$PACKAGING_DIR/github-config.sh"

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required." >&2
  exit 1
fi

TAG="$(release_tag)"
VERSION="$(product_version)"
ARCHIVE="$PACKAGING_DIR/homebrew-tap/sources/$(release_tarball_name)"
ZIP_PATH="$REPO_ROOT/eruri-lecture-downloader-product.zip"
TAP_DIR="$PACKAGING_DIR/homebrew-tap"

echo "== GitHub owner: $GITHUB_OWNER =="
echo "== Version: $VERSION (tag $TAG) =="

echo
echo "== Ensure GitHub repositories exist =="
if ! gh repo view "${GITHUB_OWNER}/${GITHUB_REPO}" >/dev/null 2>&1; then
  gh repo create "${GITHUB_OWNER}/${GITHUB_REPO}" --public --description "Eruri Lecture Downloader"
fi
if ! gh repo view "${GITHUB_OWNER}/${GITHUB_TAP_REPO}" >/dev/null 2>&1; then
  gh repo create "${GITHUB_OWNER}/${GITHUB_TAP_REPO}" --public --description "Homebrew tap for Eruri Lecture Downloader"
fi

echo
echo "== Sync main repository to GitHub =="
if [ ! -d "$REPO_ROOT/.git" ]; then
  git -C "$REPO_ROOT" init -q
  git -C "$REPO_ROOT" branch -M main
  git -C "$REPO_ROOT" remote add origin "git@github.com:${GITHUB_OWNER}/${GITHUB_REPO}.git" 2>/dev/null || true
fi

git -C "$REPO_ROOT" add -A
if ! git -C "$REPO_ROOT" diff --cached --quiet; then
  AUTHOR_NAME="${GIT_AUTHOR_NAME:-$(gh api user -q .login 2>/dev/null || echo "djk0224")}"
  AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$(gh api user -q .email 2>/dev/null || true)}"
  if [ -z "$AUTHOR_EMAIL" ]; then
    AUTHOR_EMAIL="${AUTHOR_NAME}@users.noreply.github.com"
  fi
  git -C "$REPO_ROOT" -c "user.name=$AUTHOR_NAME" \
    -c "user.email=$AUTHOR_EMAIL" \
    commit -m "Prepare release ${TAG}"
fi

git -C "$REPO_ROOT" push -u origin main
if ! git -C "$REPO_ROOT" rev-parse "$TAG" >/dev/null 2>&1; then
  git -C "$REPO_ROOT" tag "$TAG"
fi
git -C "$REPO_ROOT" push origin "$TAG"

echo
echo "== Build Homebrew source tarball =="
"$TAP_DIR/create-source-tarball.sh"
"$TAP_DIR/update-formula-release.sh"

echo
echo "== Build product zip (optional) =="
RELEASE_ASSETS=("$ARCHIVE")
if "$ROOT_DIR/package-release.sh"; then
  RELEASE_ASSETS+=("$ZIP_PATH")
else
  echo "package-release.sh failed; continuing with Homebrew tarball only." >&2
fi

echo
echo "== Create or update GitHub release $TAG =="
if gh release view "$TAG" --repo "${GITHUB_OWNER}/${GITHUB_REPO}" >/dev/null 2>&1; then
  gh release upload "$TAG" --repo "${GITHUB_OWNER}/${GITHUB_REPO}" --clobber "${RELEASE_ASSETS[@]}"
else
  gh release create "$TAG" \
    --repo "${GITHUB_OWNER}/${GITHUB_REPO}" \
    --title "Eruri Lecture Downloader $VERSION" \
    --notes "$(cat <<EOF
## Windows

1. Download \`eruri-lecture-downloader-product.zip\`
2. Unzip, load the folder in Chrome (Load unpacked)
3. Run \`install.bat\` and paste your Extension ID

See \`INSTALL-WINDOWS.md\` inside the zip.

## macOS (Homebrew)

\`\`\`bash
brew tap ${GITHUB_TAP} https://github.com/${GITHUB_OWNER}/${GITHUB_TAP_REPO}
brew trust ${GITHUB_TAP}
brew install eruri-downloader
\`\`\`

Load extension from \`$(brew --prefix eruri-downloader)/share/eruri-downloader/extension\`, then run \`eruri-downloader-native-install <extension-id>\`.
EOF
)" \
    "${RELEASE_ASSETS[@]}"
fi

echo
echo "== Publish Homebrew tap =="
"$PACKAGING_DIR/publish-homebrew-tap.sh"

echo
echo "Done."
echo "Users can install with:"
echo "  brew tap ${GITHUB_TAP} https://github.com/${GITHUB_OWNER}/${GITHUB_TAP_REPO}"
echo "  brew trust ${GITHUB_TAP}"
echo "  brew install eruri-downloader"
