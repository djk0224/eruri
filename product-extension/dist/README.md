Build output for the release package.

Each platform folder must contain **both** files:

- `helper/macos-arm64/eruri-downloader-helper`
- `helper/macos-arm64/ffmpeg`
- `helper/macos-x64/eruri-downloader-helper`
- `helper/macos-x64/ffmpeg`
- `helper/windows-x64/eruri-downloader-helper.exe`
- `helper/windows-x64/ffmpeg.exe`

`helper-go/build.sh` only builds the Go helper binaries. It does **not** bundle ffmpeg.

Maintainers:

```bash
./helper-go/build.sh
./scripts/bundle-ffmpeg.sh --copy-macos-arm64   # on Apple Silicon
./scripts/bundle-ffmpeg.sh --copy-macos-x64     # optional on Intel mac
# copy windows ffmpeg.exe manually into dist/helper/windows-x64/
./scripts/verify-release-assets.sh
./package-release.sh
```

End users should receive `eruri-lecture-downloader-product.zip` created by `package-release.sh`.
