#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

echo "== Build Go helper binaries =="
"$ROOT_DIR/helper-go/build.sh"

echo
echo "== Verify bundled ffmpeg assets =="
"$ROOT_DIR/scripts/verify-release-assets.sh"

echo
echo "== Verify production install scripts =="
for script in \
  "install.bat" \
  "INSTALL-WINDOWS.md" \
  "icons/icon32.png" \
  "icons/icon48.png" \
  "icons/icon128.png" \
  "native/install-helper-mac.sh" \
  "native/install-helper-windows.ps1" \
  "native/verify-install-mac.sh" \
  "native/verify-install-windows.ps1"; do
  if [[ ! -f "$ROOT_DIR/$script" ]]; then
    echo "Missing install script: $script" >&2
    exit 1
  fi
  echo "[OK] $script"
done

ZIP_NAME="eruri-lecture-downloader-product.zip"
ZIP_PATH="$(cd "$ROOT_DIR/.." && pwd)/$ZIP_NAME"

echo
echo "== Create release zip =="
rm -f "$ZIP_PATH"
(
  cd "$ROOT_DIR"
  zip -r "$ZIP_PATH" . \
    -x "helper-go/*" \
    -x "scripts/*" \
    -x "tests/*" \
    -x "package.json" \
    -x "package-release.sh" \
    -x "native/eruri-native-helper.js" \
    -x "native/eruri-native-helper" \
    -x "native/install-native-host.sh" \
    -x "native/install-windows.ps1" \
    -x "native/com.eruri.downloader.json" \
    -x "**/.DS_Store" \
    -x ".DS_Store"
)

echo "Created: $ZIP_PATH"
echo
echo "== Verify zip contents =="
ZIP_LISTING="$(unzip -l "$ZIP_PATH")"
echo "$ZIP_LISTING" | grep -E 'dist/helper/.*/(ffmpeg|eruri-downloader-helper)' >/dev/null || {
  echo "Release zip is missing helper/ffmpeg assets." >&2
  exit 1
}

echo "$ZIP_LISTING" | grep -F 'dist/helper/windows-x64/ffmpeg.exe' >/dev/null || {
  echo "Release zip is missing windows ffmpeg.exe." >&2
  exit 1
}

echo "$ZIP_LISTING" | grep -F 'native/install-helper-windows.ps1' >/dev/null || {
  echo "Release zip is missing production Windows installer." >&2
  exit 1
}

echo "$ZIP_LISTING" | grep -F 'install.bat' >/dev/null || {
  echo "Release zip is missing install.bat." >&2
  exit 1
}

echo "$ZIP_LISTING" | grep -F 'INSTALL-WINDOWS.md' >/dev/null || {
  echo "Release zip is missing INSTALL-WINDOWS.md." >&2
  exit 1
}

echo "[OK] Release zip contains helper + ffmpeg + production installers"
echo
echo "Ship $ZIP_NAME to users."
echo "Windows: unzip, load extension folder in Chrome, run install.bat"
echo "macOS: use Homebrew tap or native/install-helper-mac.sh"
