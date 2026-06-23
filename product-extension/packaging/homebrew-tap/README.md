# Eruri Downloader — Homebrew tap

클린 macOS에서 **Go helper + ffmpeg(Homebrew) + Chrome 확장 파일**을 한 번에 설치합니다.

## GitHub 설치 (권장)

```bash
brew tap djk0224/eruri-downloader https://github.com/djk0224/homebrew-eruri-downloader
brew trust djk0224/eruri-downloader   # Homebrew 5+ 에서 요청 시
brew install eruri-downloader
```

설치 후:

1. `chrome://extensions` → 개발자 모드 → **Load unpacked**
   - `$(brew --prefix eruri-downloader)/share/eruri-downloader/extension`
2. `eruri-downloader-native-install <chrome-extension-id>`
3. Chrome 완전 종료 → 재실행 → `eruri-downloader-verify`

## 로컬 개발용 설치

저장소를 클론한 뒤:

```bash
./packaging/homebrew-tap/install.sh
```

## 유지보수자: GitHub 배포

`product-extension` 기준:

```bash
./packaging/publish-github-release.sh
```

이 스크립트는 다음을 수행합니다.

1. `eruri` / `homebrew-eruri-downloader` GitHub repo 확인·생성
2. Homebrew 소스 tarball 빌드
3. `v<manifest.version>` GitHub Release 업로드
4. tap repo의 `Formula/eruri-downloader.rb` 갱신·push (SSH: `git@github.com:djk0224/homebrew-eruri-downloader.git`)

태그로 CI 배포:

```bash
git tag v0.1.0
git push origin v0.1.0
```

`.github/workflows/release.yml` 이 release asset을 올립니다. tap 자동 갱신은 로컬 `publish-github-release.sh` 또는 `publish-homebrew-tap.sh` 를 사용하세요.

## 의존성

| 패키지 | 역할 |
|--------|------|
| `ffmpeg` (brew) | HLS → MP4, 자막 mux |
| `go` (build) | helper 바이너리 빌드 |

## Windows

`native/install-helper-windows.ps1` + `package-release.sh` zip을 사용하세요.
