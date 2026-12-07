#!/usr/bin/env python3
"""Check that installers hard-code the extension ID derived from manifest.json "key".

Chrome derives an extension's ID from the public key: the first 32 hex digits of
sha256(key) with 0-f mapped to a-p. The native host manifests must allow exactly
that ID, so every installer's default has to match it.
"""
import base64
import hashlib
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
if sys.platform == "win32" and not str(ROOT).startswith("\\\\?\\"):
    ROOT = pathlib.Path("\\\\?\\" + str(ROOT))  # allow paths over 260 characters
FILES = [
    "packaging/homebrew-tap/bin/eruri-downloader-native-install",
    "packaging/homebrew-tap/bin/eruri-downloader-verify",
    "native/install-helper-mac.sh",
    "native/install-helper-windows.ps1",
    "native/verify-install-windows.ps1",
]


def extension_id(manifest_path: pathlib.Path) -> str:
    key = json.loads(manifest_path.read_text(encoding="utf-8"))["key"]
    digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
    return digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def main() -> int:
    expected = extension_id(ROOT / "manifest.json")
    print(f"manifest key -> extension ID {expected}")
    ok = True
    for rel in FILES:
        text = (ROOT / rel).read_text(encoding="utf-8")
        found = set(re.findall(r"\b[a-p]{32}\b", text))
        if found == {expected}:
            print(f"[OK]   {rel}")
        else:
            print(f"[FAIL] {rel}: found {sorted(found) or 'no ID'}")
            ok = False
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
