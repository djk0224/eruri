# Eruri Lecture Downloader — Windows 설치

Windows에는 두 가지 설치 방법이 있습니다.

| 방법 | 장점 |
|---|---|
| **Scoop (권장)** | helper·ffmpeg를 명령 한 줄로 설치하고, `scoop update`로 업데이트 |
| **zip + install.bat** | Scoop 없이 파일만 받아 설치 |

어느 쪽이든 확장 ID는 `lkgeajkjfaagnfgpebhbfecnjeohdela`로 고정이라 ID를 복사할 필요가 없습니다.

---

## 방법 1. Scoop (권장)

### 1. Scoop 설치 (처음 한 번)

PowerShell을 **관리자 권한 없이** 열고:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
Invoke-RestMethod -Uri https://get.scoop.sh | Invoke-Expression
```

### 2. 설치

```powershell
scoop install git
scoop bucket add eruri https://github.com/djk0224/eruri
scoop install eruri/eruri-downloader
```

- `git`은 Scoop이 버킷을 받을 때 필요합니다.
- ffmpeg는 의존성으로 함께 설치됩니다.
- 설치가 끝나면 helper가 Chrome·Edge·Brave에 등록됩니다.

### 3. Chrome에 확장 불러오기 (처음 한 번)

```powershell
"$(scoop prefix eruri-downloader)\extension" | Set-Clipboard
```

1. Chrome에서 `chrome://extensions` → 오른쪽 위 **개발자 모드** 켜기
2. **압축해제된 확장 프로그램을 로드합니다** → 폴더 선택 창 주소창에 붙여 넣기 → **폴더 선택**
3. Chrome **모든 창**을 닫았다가 다시 열기

경로는 보통 `C:\Users\<사용자>\scoop\apps\eruri-downloader\current\extension` 입니다. `current`는 항상 최신 버전을 가리키므로 업데이트 후에도 다시 불러올 필요가 없습니다.

### 업데이트

1. Chrome을 완전히 종료합니다. (helper가 실행 중이면 파일을 바꿀 수 없습니다)
2. ```powershell
   scoop update
   scoop update eruri-downloader
   ```
3. Chrome을 열고 `chrome://extensions` 에서 확장의 **새로고침(↻)** 을 누릅니다.

### 삭제

```powershell
scoop uninstall eruri-downloader
```

helper 파일과 레지스트리 등록이 지워집니다. Chrome의 `chrome://extensions` 에서 확장도 **삭제**하세요. 받아 둔 강의 파일과 ffmpeg는 남습니다(ffmpeg도 지우려면 `scoop uninstall ffmpeg`).

---

## 방법 2. zip + install.bat

### 1. 받기

[최신 릴리스](https://github.com/djk0224/eruri/releases/latest)에서 **`eruri-downloader-windows.zip`** 을 받아 원하는 폴더에 풉니다.

```text
C:\EruriDownloader\
├─ install.bat          ← 이 파일 실행
├─ INSTALL-WINDOWS.md
├─ manifest.json
├─ src\
├─ icons\
├─ dist\helper\windows-x64\eruri-downloader-helper.exe
└─ native\
```

### 2. Chrome 확장 로드

1. `chrome://extensions` → **개발자 모드** 켜기
2. **압축해제된 확장 프로그램을 로드합니다** → **압축을 푼 폴더**(`manifest.json`이 있는 폴더) 선택

### 3. helper 설치

압축을 푼 폴더에서 **`install.bat`** 을 더블클릭합니다.

- SmartScreen 경고가 나오면 **추가 정보** → **실행**
- ffmpeg가 없으면 **winget**(`Gyan.FFmpeg`)으로 자동 설치합니다. winget이 없는 PC라면 먼저 [ffmpeg](https://www.gyan.dev/ffmpeg/builds/)를 설치해 PATH에 넣은 뒤 다시 실행하세요.

### 4. Chrome 재시작

Chrome **모든 창**을 닫고(트레이 아이콘도 종료) 다시 연 뒤 확장을 새로고침합니다.

### 업데이트

새 zip을 **같은 폴더**에 덮어 풀고 `install.bat` 을 다시 실행한 뒤 확장을 새로고침합니다.

### 삭제

```powershell
cd C:\EruriDownloader
powershell -ExecutionPolicy Bypass -File .\native\uninstall-helper-windows.ps1
```

그다음 `chrome://extensions` 에서 확장을 삭제하고 폴더를 지웁니다.

---

## 설치 위치

```text
%LOCALAPPDATA%\EruriDownloader\
├─ eruri-downloader-helper.exe
├─ eruri-downloader-helper.cmd   ← Chrome이 실행 (사용할 ffmpeg 경로가 들어 있음)
└─ com.eruri.downloader.json     ← 레지스트리가 가리키는 native host 설정
```

다운로드 저장:

```text
C:\Users\<사용자>\Downloads\이루리\<학기>\<강좌>\<주차>
```

## 설치 확인

```powershell
# Scoop
& "$(scoop prefix eruri-downloader)\extension\native\verify-install-windows.ps1"

# zip
cd C:\EruriDownloader
powershell -ExecutionPolicy Bypass -File .\native\verify-install-windows.ps1
```

모든 줄이 `[OK]` 이고 마지막에 `Verify passed.` 가 나오면 정상입니다.

## 문제 해결

### `Native host disconnected` / 영상 받기가 바로 실패

1. Chrome을 완전히 종료했다가 다시 엽니다.
2. 위의 **설치 확인**을 실행해 `[FAIL]` 줄을 확인합니다.
3. 다시 설치합니다.
   - Scoop: `scoop uninstall eruri-downloader` → `scoop install eruri/eruri-downloader`
   - zip: `install.bat` 다시 실행

### `scoop update` 중 "helper ... is probably running"

Chrome이 helper를 쓰고 있는 상태입니다. Chrome을 완전히 종료한 뒤 `scoop update eruri-downloader --force` 로 다시 시도하세요.

### `scoop bucket add` 가 git을 찾지 못함

`scoop install git` 을 먼저 실행하세요.

### 이전 버전(0.1.x)에서 업데이트한 경우

0.1.x는 설치할 때마다 확장 ID가 달랐습니다. 새 버전은 ID가 고정이므로 helper를 한 번 다시 설치하세요.

### 주차가 전부 `미분류`

- 강의 **홈(주차 목록) 페이지**나 이루리 메인 화면에서 팝업을 열었는지 확인하세요. 개별 영상 페이지가 아닙니다.

### `install.bat`이 바로 닫힘

명령 프롬프트에서 실행하면 메시지를 볼 수 있습니다:

```cmd
cd /d C:\EruriDownloader
install.bat
```

## macOS

Homebrew 설치는 [메인 README](README.md#macos)를 참고하세요.
