param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$HelperDist = Join-Path $RootDir "dist\helper\windows-x64\eruri-downloader-helper.exe"
$FfmpegDist = Join-Path $RootDir "dist\helper\windows-x64\ffmpeg.exe"
$AppSupport = Join-Path $env:LOCALAPPDATA "EruriDownloader"
$HelperInstalled = Join-Path $AppSupport "eruri-downloader-helper.exe"
$FfmpegInstalled = Join-Path $AppSupport "ffmpeg.exe"
$LauncherInstalled = Join-Path $AppSupport "eruri-downloader-helper.cmd"
$ManifestPath = Join-Path $AppSupport "com.eruri.downloader.json"
$RegistryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.eruri.downloader"

$fail = 0

function Write-Check {
  param(
    [bool]$Ok,
    [string]$Message
  )
  if ($Ok) {
    Write-Host "[OK] $Message"
  } else {
    Write-Host "[FAIL] $Message"
    script:fail = 1
  }
}

Write-Host "== Product layout ($RootDir) =="
Write-Check (Test-Path (Join-Path $RootDir "manifest.json")) "manifest.json exists"
Write-Check (Test-Path $HelperDist) "dist helper: $HelperDist"
if (Test-Path $FfmpegDist) {
  Write-Host "[OK] dist ffmpeg: $FfmpegDist"
} else {
  Write-Host "[WARN] dist ffmpeg missing: $FfmpegDist"
}

Write-Host ""
Write-Host "== Native host install =="
Write-Check (Test-Path $HelperInstalled) "installed helper: $HelperInstalled"
Write-Check (Test-Path $LauncherInstalled) "installed launcher: $LauncherInstalled"

if (Test-Path $FfmpegInstalled) {
  Write-Host "[OK] installed bundled ffmpeg: $FfmpegInstalled"
} else {
  try {
    $pathFfmpeg = (Get-Command ffmpeg -ErrorAction Stop).Source
    Write-Host "[WARN] bundled ffmpeg missing, PATH ffmpeg available: $pathFfmpeg"
  } catch {
    Write-Check $false "ffmpeg missing in install folder and not on PATH"
  }
}

Write-Check (Test-Path $ManifestPath) "manifest file: $ManifestPath"

$registeredPath = $null
$registeredOrigin = $null
if (Test-Path $RegistryPath) {
  $registeredPath = (Get-ItemProperty -Path $RegistryPath -Name "(default)")."(default)"
  Write-Host "Registry manifest path: $registeredPath"
  Write-Check ($registeredPath -eq $ManifestPath) "registry points to install manifest"
} else {
  Write-Check $false "registry key missing: $RegistryPath"
}

if (Test-Path $ManifestPath) {
  $manifest = Get-Content $ManifestPath -Raw | ConvertFrom-Json
  Write-Host "Manifest helper path: $($manifest.path)"
  Write-Check ($manifest.path -eq $LauncherInstalled) "manifest uses production launcher"
  if ($ExtensionId) {
    $expectedOrigin = "chrome-extension://$ExtensionId/"
    $registeredOrigin = $manifest.allowed_origins | Select-Object -First 1
    Write-Check ($registeredOrigin -eq $expectedOrigin) "extension ID matches chrome://extensions"
  } else {
    Write-Host "[INFO] Pass -ExtensionId to verify Chrome extension ID match"
  }
}

Write-Host ""
if ($fail -eq 0) {
  Write-Host "Verify passed."
} else {
  Write-Host "Verify failed."
  Write-Host "Reinstall with:"
  Write-Host "  .\native\install-helper-windows.ps1 <chrome-extension-id>"
  exit 1
}
