# Eruri Downloader — Homebrew tap

클린 macOS에서 **Go helper + ffmpeg(Homebrew) + Chrome 확장 파일**을 한 번에 설치합니다.

## 설치

```bash
brew tap djk0224/eruri-downloader
brew trust djk0224/eruri-downloader   # Homebrew 5+ 에서 요청 시
brew install eruri-downloader
```

설치 후:

1. `chrome://extensions` → 개발자 모드 → **Load unpacked**
   - `$(brew --prefix eruri-downloader)/share/eruri-downloader/extension`
2. `eruri-downloader-native-install` (최초 1회, Extension ID 입력 불필요)
3. Chrome 완전 종료 → 재실행 → `eruri-downloader-verify`

확장 ID는 `manifest.json`의 `key`로 고정되어 있습니다(`lkgeajkjfaagnfgpebhbfecnjeohdela`).
Chrome 외에 Chrome Beta/Canary, Chromium, Brave, Edge가 설치되어 있으면 함께 등록합니다.

업데이트:

```bash
brew update && brew upgrade eruri-downloader
```

업데이트 후 `chrome://extensions`에서 확장을 새로고침하세요.

## 로컬 개발용 설치

저장소를 클론한 뒤 `product-extension`에서:

```bash
./packaging/homebrew-tap/install.sh
```

현재 체크아웃으로 tarball을 만들고, 임시 로컬 tap으로 설치한 뒤 `brew test`까지 실행합니다(CI와 같은 경로).

## 유지보수자: 배포

1. `product-extension/manifest.json`의 `version`을 올리고 main에 push
2. `product-extension`에서:

   ```bash
   ./packaging/publish-github-release.sh
   ```

   작업 트리·main 동기화·태그 중복을 확인한 뒤 `v<version>` 태그를 push합니다.
3. 태그 push로 `.github/workflows/release.yml`이 실행됩니다.
   - 검사: gofmt/vet/크로스 빌드, JS 문법, 확장 ID 일치, 태그와 manifest 버전 일치
   - macOS에서 Formula 실제 설치 + `brew test`
   - Windows에서 Scoop으로 Windows zip 실제 설치·helper 통신·삭제 확인
   - GitHub Release 생성: 소스 tarball + `eruri-downloader-windows.zip` (이미 있으면 실패 — 같은 버전 재업로드 금지)
   - 업로드된 tarball의 sha256으로 tap `Formula/eruri-downloader.rb` 갱신·push
   - 업로드된 zip의 sha256으로 Scoop 버킷 `bucket/eruri-downloader.json` 갱신·push

tap push에는 저장소 secret **`HOMEBREW_TAP_TOKEN`** 이 필요합니다
(`homebrew-eruri-downloader` 저장소에 Contents 읽기/쓰기 권한이 있는 fine-grained token).

## 의존성

| 패키지 | 역할 |
|--------|------|
| `ffmpeg` (brew) | HLS → MP4, 자막 mux |
| `go` (build) | helper 바이너리 빌드 |

## Windows

Windows는 Scoop 버킷(이 저장소의 `bucket/`)이나 릴리스의 `eruri-downloader-windows.zip`으로 설치합니다. [`INSTALL-WINDOWS.md`](../../INSTALL-WINDOWS.md)를 보세요.
