param(
  # Fixed by the "key" in manifest.json; pass a value only for a custom build.
  [string]$ExtensionId = "lkgeajkjfaagnfgpebhbfecnjeohdela",
  [switch]$AllowMissingBundledFfmpeg
)

$ErrorActionPreference = "Stop"

if ($ExtensionId -notmatch '^[a-p]{32}$') {
  throw "Invalid extension ID: $ExtensionId (expected 32 letters a-p)"
}

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$HelperSource = Join-Path $RootDir "dist\helper\windows-x64\eruri-downloader-helper.exe"
$FfmpegSource = Join-Path $RootDir "dist\helper\windows-x64\ffmpeg.exe"

if (!(Test-Path $HelperSource)) {
  throw @"
Helper binary not found: $HelperSource

Use the full product-extension release (with dist\helper\windows-x64\) or build helpers:
  cd helper-go
  bash build.sh
"@
}

$HasBundledFfmpeg = Test-Path $FfmpegSource
$PathFfmpeg = $null
try {
  $PathFfmpeg = (Get-Command ffmpeg -ErrorAction Stop).Source
} catch {
  $PathFfmpeg = $null
}

if (!$HasBundledFfmpeg -and !$PathFfmpeg -and !$AllowMissingBundledFfmpeg) {
  throw @"
Bundled ffmpeg not found: $FfmpegSource

Fix one of these:
  1. Re-download the release zip that includes dist\helper\windows-x64\ffmpeg.exe
  2. Copy ffmpeg.exe into dist\helper\windows-x64\ffmpeg.exe, then rerun this script
  3. Install ffmpeg on PATH (e.g. winget install Gyan.FFmpeg), then rerun this script
  4. Rerun with -AllowMissingBundledFfmpeg only if PATH ffmpeg exists
"@
}

$AppSupport = Join-Path $env:LOCALAPPDATA "EruriDownloader"
$HelperTarget = Join-Path $AppSupport "eruri-downloader-helper.exe"
$FfmpegTarget = Join-Path $AppSupport "ffmpeg.exe"
$LauncherTarget = Join-Path $AppSupport "eruri-downloader-helper.cmd"
$ManifestPath = Join-Path $AppSupport "com.eruri.downloader.json"

New-Item -ItemType Directory -Path $AppSupport -Force | Out-Null
Copy-Item $HelperSource $HelperTarget -Force

if ($HasBundledFfmpeg) {
  Copy-Item $FfmpegSource $FfmpegTarget -Force
  Write-Host "Bundled ffmpeg installed:"
  Write-Host "  $FfmpegTarget"
} elseif ($PathFfmpeg) {
  Write-Warning "Bundled ffmpeg missing in dist. Using PATH ffmpeg:"
  Write-Warning "  $PathFfmpeg"
}

$FfmpegForLauncher = if (Test-Path $FfmpegTarget) { $FfmpegTarget } else { $PathFfmpeg }
if (!$FfmpegForLauncher) {
  throw "ffmpeg is not available after install preparation."
}

$LauncherLines = @(
  "@echo off"
  "setlocal"
  "set `"ERURI_FFMPEG_PATH=$FfmpegForLauncher`""
  "`"$HelperTarget`""
)
$LauncherLines -join "`r`n" | Set-Content -Path $LauncherTarget -Encoding ASCII

foreach ($file in @($HelperTarget, $FfmpegTarget, $LauncherTarget)) {
  if (Test-Path $file) {
    Unblock-File -Path $file -ErrorAction SilentlyContinue
  }
}

$Manifest = @{
  name = "com.eruri.downloader"
  description = "Eruri Downloader native helper"
  path = $LauncherTarget
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json -Depth 4

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ManifestPath, $Manifest, $utf8NoBom)

# Chrome is always registered; Edge and Brave read their own registry keys.
$RegistryPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.eruri.downloader",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.eruri.downloader",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.eruri.downloader"
)
foreach ($RegistryPath in $RegistryPaths) {
  New-Item -Path $RegistryPath -Force | Out-Null
  Set-ItemProperty -Path $RegistryPath -Name "(default)" -Value $ManifestPath
}

if (!(Test-Path $HelperTarget)) { throw "Install verification failed: helper missing at $HelperTarget" }
if (!(Test-Path $LauncherTarget)) { throw "Install verification failed: launcher missing at $LauncherTarget" }
if (!(Test-Path $FfmpegTarget) -and !$PathFfmpeg) {
  throw "Install verification failed: ffmpeg missing at $FfmpegTarget and not on PATH"
}

Write-Host ""
Write-Host "Installed native helper launcher:"
Write-Host "  $LauncherTarget"
Write-Host "Installed native helper binary:"
Write-Host "  $HelperTarget"
if (Test-Path $FfmpegTarget) {
  Write-Host "Installed bundled ffmpeg:"
  Write-Host "  $FfmpegTarget"
} else {
  Write-Host "Using PATH ffmpeg:"
  Write-Host "  $PathFfmpeg"
}
Write-Host "Installed native host manifest:"
Write-Host "  $ManifestPath"
Write-Host ""
Write-Host "Next: restart Chrome completely, reload the extension, then run:"
Write-Host "  .\native\verify-install-windows.ps1"
