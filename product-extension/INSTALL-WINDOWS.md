# Eruri Lecture Downloader — Windows 설치

GitHub Release zip을 받아 **클린 Windows PC**에 설치하는 방법입니다.

## 다운로드

최신 릴리스:

https://github.com/djk0224/eruri/releases/latest

파일: **`eruri-lecture-downloader-product.zip`**

## 설치 (5분)

### 1. 압축 해제

zip을 원하는 폴더에 풉니다. 예:

```text
C:\EruriDownloader\
├─ install.bat          ← 이 파일 실행
├─ INSTALL-WINDOWS.md
├─ manifest.json
├─ src\
├─ dist\
└─ native\
```

### 2. Chrome 확장 로드

1. Chrome에서 `chrome://extensions` 를 엽니다.
2. **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다** 를 클릭합니다.
4. **압축을 푼 폴더**(`manifest.json`이 있는 폴더)를 선택합니다.
5. 확장 카드에 표시된 **Extension ID**를 복사합니다. (예: `abcdefghijklmnopqrstuvwxyzabcdef`)

### 3. Native helper 설치

압축을 푼 폴더에서 **`install.bat`** 을 더블클릭합니다.

- SmartScreen 경고가 나오면 **추가 정보** → **실행** (배포 파일이 서명되지 않은 경우)
- 프롬프트에 Extension ID를 붙여넣고 Enter

설치가 끝나면 helper·ffmpeg·Chrome native manifest가 등록됩니다.

### 4. Chrome 재시작

1. Chrome **모든 창**을 닫습니다. (트레이 아이콘도 종료)
2. Chrome을 다시 열고 확장을 **새로고침**합니다.
3. https://eruri.kangwon.ac.kr/ 에 로그인합니다.
4. 강의 **홈(주차 목록) 페이지**에서 **다운로드 리스트 생성**을 실행합니다.

## 설치 위치

```text
%LOCALAPPDATA%\EruriDownloader\
├─ eruri-downloader-helper.exe
├─ eruri-downloader-helper.cmd   ← Chrome이 실행
├─ ffmpeg.exe
└─ com.eruri.downloader.json
```

다운로드 저장:

```text
C:\Users\<사용자>\Downloads\<강의명>\<주차>\동영상
C:\Users\<사용자>\Downloads\<강의명>\<주차>\학습자료
```

## 수동 설치 (PowerShell)

`install.bat` 대신:

```powershell
cd C:\EruriDownloader
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\native\install-helper-windows.ps1 <chrome-extension-id>
.\native\verify-install-windows.ps1 -ExtensionId <chrome-extension-id>
```

## 문제 해결

### `Native host disconnected` / 동영상 다운로드 즉시 실패

```powershell
Test-Path .\dist\helper\windows-x64\ffmpeg.exe
Test-Path .\dist\helper\windows-x64\eruri-downloader-helper.exe
```

둘 다 `True` 여야 합니다. 아니면 zip을 다시 받으세요.

```powershell
.\native\install-helper-windows.ps1 <chrome-extension-id>
```

### Extension ID가 바뀐 경우

확장을 삭제 후 다시 Load unpacked 하면 ID가 바뀝니다. **`install.bat`을 새 ID로 다시 실행**하세요.

### 주차가 전부 `미분류`

- 강의 **홈(주차 목록) 페이지**에서 리스트를 생성했는지 확인하세요.
- 개별 VOD 페이지가 아닙니다.

### `install.bat`이 바로 닫힘

명령 프롬프트에서 실행하세요:

```cmd
cd /d C:\EruriDownloader
install.bat
```

## macOS

Homebrew 설치는 메인 README의 macOS 섹션을 참고하세요.
