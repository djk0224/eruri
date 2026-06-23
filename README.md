# Eruri Lecture Collector MVP

Phase 1 Chrome extension scaffold for diagnosing lecture pages on `eruri.kangwon.ac.kr`.

## Features

- Scans the current page for lecture links, media elements, iframe sources, script-embedded URLs, and Korean transcript-like DOM blocks.
- Watches completed network requests for video, subtitle, and transcript-like URLs.
- Downloads detected direct media/subtitle URLs through Chrome downloads.
- Exports the latest diagnostic result as JSON.
- Exports Korean transcript candidates as Markdown when they are present in the page DOM.

## Load In Chrome

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Choose **Load unpacked**.
4. Select this repository folder: `/Users/kwackdongju/github/eruri`.
5. Log in to `https://eruri.kangwon.ac.kr/`.
6. Open a course or lecture page, then use the extension popup.

## Phase 1 Limitations

- This version does not yet know Eruri-specific course, week, or lecture selectors.
- Direct `.mp4`, subtitle, and transcript-like resources can be downloaded from the popup.
- HLS `.m3u8` URLs are detected and exported, but not merged into an `.mp4` yet.
- Native Messaging helper and `ffmpeg` integration should be added in Phase 2 after real page diagnostics confirm the media delivery shape.

## Recommended Diagnostic Flow

1. Open a lecture page.
2. Start playback briefly so the browser requests video/subtitle resources.
3. Click **현재 페이지 진단** in the extension popup.
4. Click **JSON 내보내기**.
5. Use the exported `diagnostic-export.json` to implement Eruri-specific extractors.

## Native HLS Downloads

The extension uses a Native Messaging helper to merge HLS `.m3u8` lectures into `.mp4` with `ffmpeg`.

1. Install `ffmpeg`.
2. Load the extension in Chrome and copy its extension ID from `chrome://extensions`.
3. Run:

```bash
./native/install-native-host.sh <chrome-extension-id>
```

Downloaded videos are written under `~/Downloads/eruri-collector/강의명/주차/동영상`.
