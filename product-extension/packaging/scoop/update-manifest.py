#!/usr/bin/env python3
"""Points the Scoop manifest (bucket/eruri-downloader.json) at a Windows zip.

Release:  update-manifest.py 0.3.1 eruri-downloader-windows.zip
CI test:  update-manifest.py 0.3.1 zip --url http://127.0.0.1:8000/x.zip --out test.json

The hash is always taken from the zip that is actually published, so it matches
what Scoop downloads.
"""
import argparse
import hashlib
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[3]
MANIFEST = ROOT / "bucket" / "eruri-downloader.json"
RELEASE_URL = "https://github.com/djk0224/eruri/releases/download/v{version}/eruri-downloader-windows.zip"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("version")
    parser.add_argument("zip")
    parser.add_argument("--url", help="download URL (default: the GitHub release asset)")
    parser.add_argument("--out", help="write here instead of bucket/eruri-downloader.json")
    args = parser.parse_args()

    if not re.fullmatch(r"\d+\.\d+\.\d+", args.version):
        parser.error(f"version must look like 1.2.3, got {args.version!r}")

    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    manifest["version"] = args.version
    manifest["url"] = args.url or RELEASE_URL.format(version=args.version)
    manifest["hash"] = hashlib.sha256(pathlib.Path(args.zip).read_bytes()).hexdigest()

    out = pathlib.Path(args.out) if args.out else MANIFEST
    out.write_text(json.dumps(manifest, indent=4, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{out}: {manifest['version']} {manifest['url']} sha256={manifest['hash']}")


if __name__ == "__main__":
    main()
