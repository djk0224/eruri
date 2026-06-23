# Eruri Lecture Downloader

강원대 Eruri(`eruri.kangwon.ac.kr`) 강의 영상, 한국어 자막, 스크립트, 학습자료를 주차별로 내려받는 Chrome 확장 프로그램입니다.

## 기능

- 강의 홈 페이지에서 주차별 다운로드 리스트 생성
- 영상·학습자료 개별 선택 다운로드
- HLS(`.m3u8`) 강의를 한국어 soft subtitle이 포함된 `.mp4`로 변환
- `.ko.vtt`, 스크립트 Markdown, 자막 Markdown, 메타데이터, 학습자료를 강의/주차 폴더에 저장

## Chrome에 설치

1. Chrome에서 `chrome://extensions` 를 엽니다.
2. **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다** 를 클릭합니다.
4. `manifest.json` 이 있는 **`product-extension` 폴더**를 선택합니다.
5. `https://eruri.kangwon.ac.kr/` 에 로그인합니다.
6. 강의 **홈(주차 목록) 페이지**를 연 뒤 **다운로드 리스트 생성** 을 클릭합니다.

배포 zip을 푼 경우, **zip을 푼 폴더**(`manifest.json`이 있는 루트)를 Load unpacked 하면 됩니다. repo 전체를 클론한 경우에는 **`product-extension` 폴더**를 선택하세요.

## 클린 설치 경로

### macOS (Homebrew, 권장)

```bash
brew tap djk0224/eruri-downloader https://github.com/djk0224/homebrew-eruri-downloader
brew trust djk0224/eruri-downloader   # Homebrew 5+ 에서 요청 시
brew install eruri-downloader
```

설치 후 Chrome에서 `$(brew --prefix eruri-downloader)/share/eruri-downloader/extension` 을 Load unpacked 하고, `eruri-downloader-native-install <extension-id>` 로 native host를 등록합니다. 자세한 절차는 [`packaging/homebrew-tap/README.md`](packaging/homebrew-tap/README.md) 를 참고하세요.

로컬 저장소에서 tap을 직접 쓰려면 `./packaging/homebrew-tap/install.sh` 를 실행합니다.

### GitHub 배포 (유지보수자)

```bash
./packaging/publish-github-release.sh
```

또는 `git tag v0.1.0 && git push origin v0.1.0` 으로 CI release를 트리거합니다.

### Windows (GitHub Release zip, 권장)

1. [GitHub Releases](https://github.com/djk0224/eruri/releases/latest)에서 `eruri-lecture-downloader-product.zip` 다운로드
2. 압축 해제 → `chrome://extensions` 에서 **압축을 푼 폴더** Load unpacked
3. **`install.bat`** 실행 → Extension ID 입력

자세한 절차·문제 해결: [`INSTALL-WINDOWS.md`](INSTALL-WINDOWS.md)

### 수동 / zip 배포 경로 (개발·macOS zip)

```text
Chrome 확장 루트:     product-extension/
Helper 소스(빌드):    product-extension/dist/helper/<platform>/
Helper 설치 위치:     ~/Library/Application Support/EruriDownloader/     (macOS)
                      %LOCALAPPDATA%\EruriDownloader\                    (Windows)
Native manifest:      macOS  → ~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.eruri.downloader.json
                      Windows → 레지스트리 + %LOCALAPPDATA%\EruriDownloader\com.eruri.downloader.json
다운로드 저장 위치:   ~/Downloads/<강의명>/<주차>/동영상|학습자료
```

설치 후 검증:

```bash
# macOS
./native/verify-install-mac.sh
```

```powershell
# Windows
.\native\verify-install-windows.ps1 -ExtensionId <chrome-extension-id>
```

`install-native-host.sh` / `install-windows.ps1` 은 **개발용(Node.js, repo 경로)** 입니다. 배포/클린 설치에는 쓰지 마세요.

## Native HLS 다운로드

확장은 Native Messaging helper를 통해 HLS `.m3u8` 강의를 `.mp4`로 병합하고 한국어 자막 트랙을 넣습니다.

제품 helper는 Go 바이너리이며, helper 옆의 번들 `ffmpeg`를 우선 사용하고 없으면 `PATH`의 `ffmpeg`를 사용합니다.

배포 패키지에 포함되어야 하는 파일:

```text
product-extension/
├─ dist/helper/macos-arm64/eruri-downloader-helper
├─ dist/helper/macos-arm64/ffmpeg
├─ dist/helper/macos-x64/eruri-downloader-helper
├─ dist/helper/macos-x64/ffmpeg
├─ dist/helper/windows-x64/eruri-downloader-helper.exe
└─ dist/helper/windows-x64/ffmpeg.exe
```

Go helper만 빌드:

```bash
./helper-go/build.sh
```

`build.sh` 만으로는 **릴리스가 완성되지 않습니다.** ffmpeg를 `dist/helper/<platform>/` 에 넣은 뒤 zip을 만들어야 합니다.

배포 zip 생성:

```bash
./scripts/bundle-ffmpeg.sh --help
./package-release.sh
```

zip에 `dist/helper/windows-x64/ffmpeg.exe` 가 없으면 Windows native 설치가 실패합니다.

### macOS

1. Chrome에 확장을 로드하고 `chrome://extensions` 에서 Extension ID를 복니다.
2. `product-extension` 폴더에서 실행:

```bash
./native/install-helper-mac.sh <chrome-extension-id>
./native/verify-install-mac.sh
```

3. Chrome을 **완전히 종료**한 뒤 다시 실행하고 확장을 새로고침합니다.

### Windows

**배포 zip 사용자:** [`INSTALL-WINDOWS.md`](INSTALL-WINDOWS.md) — `install.bat` 실행.

**수동 (PowerShell):**

1. Chrome에 확장을 로드하고 Extension ID를 복습니다.
2. 압축을 푼 폴더(또는 `product-extension`)에서:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\native\install-helper-windows.ps1 <chrome-extension-id>
.\native\verify-install-windows.ps1 -ExtensionId <chrome-extension-id>
```

3. Chrome을 **완전히 종료**한 뒤 다시 실행하고 확장을 새로고침합니다.

설치 후 `%LOCALAPPDATA%\EruriDownloader\` 구조:

```text
EruriDownloader\
├─ eruri-downloader-helper.exe
├─ eruri-downloader-helper.cmd   ← Chrome이 실행하는 진입점
├─ ffmpeg.exe
└─ com.eruri.downloader.json
```

#### Windows 문제 해결

**`Native host disconnected` / 다운로드 즉시 실패**

1. 배포 파일 확인:

```powershell
Test-Path .\dist\helper\windows-x64\ffmpeg.exe
Test-Path .\dist\helper\windows-x64\eruri-downloader-helper.exe
```

둘 다 `True` 여야 합니다.

2. native helper 재설치:

```powershell
.\native\install-helper-windows.ps1 <chrome-extension-id>
.\native\verify-install-windows.ps1 -ExtensionId <chrome-extension-id>
```

3. Extension ID가 바뀌었으면(확장 삭제 후 재로드 등) 설치 스크립트를 새 ID로 다시 실행합니다.

**주차가 전부 `미분류`로 표시**

- 강의 **홈(주차 목록) 페이지**에서 **다운로드 리스트 생성** 을 실행했는지 확인하세요. 개별 VOD 페이지가 아닙니다.
- 최신 버전은 링크 텍스트뿐 아니라 Moodle 섹션(`section-N`, `.sectionname`)에서도 주차를 읽습니다.
- 그래도 안 되면 `chrome://extensions` → Service Worker 콘솔에서 `course-map.json` 내보내기 결과를 확인하세요.

## 다운로드 저장 위치

```text
~/Downloads/<강의명>/<주차>/동영상
~/Downloads/<강의명>/<주차>/학습자료
```

Windows:

```text
C:\Users\<사용자>\Downloads\<강의명>\<주차>\동영상
C:\Users\<사용자>\Downloads\<강의명>\<주차>\학습자료
```
