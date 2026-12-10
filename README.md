# Eruri Lecture Downloader

강원대학교 이루리(`eruri.kangwon.ac.kr`)와 강원LRS공유대학 LMS(`lms.gwlrs.ac.kr`)의 강의 영상, 한국어 자막, 학습자료, 과제를 **주차별 폴더로 내려받는** Chrome 확장 프로그램입니다.

- 강좌 홈이나 메인 화면에서 팝업을 열면 1~16주차 전체 목록이 바로 나옵니다.
- HLS 강의 영상은 한국어 자막 트랙이 들어간 `.mp4`로 저장하고, 자막 텍스트도 따로 남깁니다.
- 영상이 필요 없으면 팝업 아래 **영상 대신 스크립트만**을 켜세요. 영상은 받지 않고 `<제목> (자막).md`만 저장합니다.
- 학습자료(폴더형 포함), 과제 설명과 첨부파일, 내 제출 파일까지 함께 저장합니다.
- 이미 받은 항목은 표시되고, 다시 받을 때 건너뜁니다.

저장 위치: `다운로드\이루리\<학기>\<강좌>\<주차>\` (강원LRS 강좌는 `다운로드\강원LRS공유대학\…`)

---

## 설치

확장 프로그램 본체와, 영상을 `.mp4`로 합치는 **helper**(+ ffmpeg)를 함께 설치합니다.
확장 ID는 고정(`lkgeajkjfaagnfgpebhbfecnjeohdela`)이라 ID를 복사해 넣는 단계는 없습니다.

### Windows — Scoop (권장)

[Scoop](https://scoop.sh)은 Windows용 패키지 관리자입니다. helper와 ffmpeg를 한 번에 설치하고, 업데이트도 명령 한 줄로 끝납니다.

**1. Scoop 설치** (이미 있으면 건너뛰세요)

PowerShell을 **관리자 권한 없이** 열고:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
Invoke-RestMethod -Uri https://get.scoop.sh | Invoke-Expression
```

**2. Eruri Downloader 설치**

```powershell
scoop install git
scoop bucket add eruri https://github.com/djk0224/eruri
scoop install eruri/eruri-downloader
```

ffmpeg가 함께 설치되고, helper가 Chrome·Edge·Brave에 등록됩니다.

**3. Chrome에 확장 불러오기** (처음 한 번만)

1. 확장 폴더 경로를 클립보드에 복사합니다.

   ```powershell
   "$(scoop prefix eruri-downloader)\extension" | Set-Clipboard
   ```

   보통 `C:\Users\<사용자>\scoop\apps\eruri-downloader\current\extension` 입니다.
2. Chrome에서 `chrome://extensions` 를 열고 오른쪽 위 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다** → 주소창에 복사한 경로를 붙여 넣고 **폴더 선택**.
4. Chrome을 **완전히 종료**(모든 창 닫기)했다가 다시 엽니다.

**업데이트**

```powershell
scoop update
scoop update eruri-downloader
```

업데이트 전에 Chrome을 완전히 종료하세요(helper가 실행 중이면 교체되지 않습니다). 업데이트 후 `chrome://extensions` 에서 확장의 **새로고침(↻)** 을 누르면 됩니다. 폴더 경로(`current\extension`)는 그대로라 다시 불러올 필요가 없습니다.

**삭제**

```powershell
scoop uninstall eruri-downloader
```

helper 등록이 함께 지워집니다. `chrome://extensions` 에서 확장도 **삭제**하세요. 받아 둔 강의 파일은 지워지지 않습니다.

### Windows — zip (Scoop 없이)

1. [최신 릴리스](https://github.com/djk0224/eruri/releases/latest)에서 **`eruri-downloader-windows.zip`** 을 받아 원하는 폴더에 풉니다(예: `C:\EruriDownloader`).
2. `chrome://extensions` → 개발자 모드 → **압축해제된 확장 프로그램을 로드합니다** → 압축을 푼 폴더를 선택합니다.
3. 압축을 푼 폴더의 **`install.bat`** 을 실행합니다. ffmpeg가 없으면 winget으로 자동 설치합니다.
4. Chrome을 완전히 종료했다가 다시 엽니다.

자세한 절차와 문제 해결: [`product-extension/INSTALL-WINDOWS.md`](product-extension/INSTALL-WINDOWS.md)

### macOS — Homebrew

```bash
brew tap djk0224/eruri-downloader
brew install eruri-downloader
eruri-downloader-native-install
```

Chrome에서 `$(brew --prefix eruri-downloader)/share/eruri-downloader/extension` 을 **압축해제된 확장 프로그램**으로 불러온 뒤, Chrome을 완전히 종료했다가 다시 엽니다.
업데이트는 `brew upgrade eruri-downloader` 입니다. 자세한 내용: [`product-extension/packaging/homebrew-tap/README.md`](product-extension/packaging/homebrew-tap/README.md)

---

## 사용법

1. Chrome에서 `https://eruri.kangwon.ac.kr/` 또는 `https://lms.gwlrs.ac.kr/` 에 로그인합니다.
2. **강좌 홈**(또는 이루리 메인 화면)에서 확장 아이콘을 누릅니다.
   - 메인 화면에서는 수강 강좌를 고르면 페이지 이동 없이 그 강좌 목록이 나옵니다.
3. 받을 항목을 고르고 **받기**를 누릅니다. 「안 받은 N개 선택」으로 새 항목만 고를 수 있습니다.
4. 팝업 아래 **폴더 열기**로 저장 폴더를 엽니다. 「창으로 열기」를 누르면 크기를 바꿀 수 있는 창에서 쓸 수 있습니다.

```text
다운로드\이루리\
  2026-2학기\
    운영체제\
      03주차\
        프로세스.mp4             ← 한국어 자막 트랙 포함
        프로세스 (자막).md        ← 자막 텍스트
        3주차 강의자료.pdf
        과제 2\
          과제 설명.md
          과제2 문제.hwp          ← 교수님 첨부파일
          내 제출\                ← 내가 낸 파일
```

## 문제 해결

| 증상 | 해결 |
|---|---|
| 영상 받기가 바로 실패 / `Native host disconnected` | Chrome을 완전히 종료했다가 다시 여세요. 그래도 안 되면 Scoop 사용자는 `scoop uninstall eruri-downloader` 후 `scoop install eruri/eruri-downloader`, zip 사용자는 `install.bat` 을 다시 실행하세요. |
| 「확장 프로그램이 예전 버전으로 돌고 있어요」 | `chrome://extensions` 에서 확장의 새로고침(↻)을 누르세요. |
| 설치 상태 확인 | `& "$(scoop prefix eruri-downloader)\extension\native\verify-install-windows.ps1"` |

더 자세한 내용은 [`product-extension/README.md`](product-extension/README.md)를 보세요.

## 저장소 구조

| 경로 | 내용 |
|---|---|
| `product-extension/` | 확장 프로그램 본체, Go helper, 설치 스크립트 |
| `bucket/` | Scoop 버킷 (`eruri-downloader.json`, 릴리스 때 CI가 갱신) |
| `.github/workflows/release.yml` | 검사, Homebrew·Scoop 설치 테스트, 릴리스 |
| 루트의 `manifest.json`, `src/`, `native/` | 초기 진단용 MVP (개발 기록, 설치에 쓰지 않음) |

릴리스 방법(유지보수자): `product-extension/manifest.json` 의 버전을 올려 main에 반영한 뒤 `product-extension/packaging/publish-github-release.sh` 를 실행합니다. 태그가 올라가면 CI가 릴리스(소스 tarball + Windows zip)를 만들고 Homebrew tap과 Scoop 버킷을 갱신합니다.
