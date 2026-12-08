param(
  # Fixed by the "key" in manifest.json; pass a value only for a custom build.
  [string]$ExtensionId = "lkgeajkjfaagnfgpebhbfecnjeohdela",
  # ffmpeg to use instead of searching for one (the Scoop manifest passes its own).
  [string]$FfmpegPath = "",
  # Do not install ffmpeg with winget when none is found.
  [switch]$NoWinget,
  # Kept for older instructions; a missing ffmpeg is now handled by the search below.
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

function Find-WingetFfmpeg {
  # winget puts a link here, but PATH only picks it up in new shells.
  $link = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\ffmpeg.exe"
  if (Test-Path $link) { return $link }
  $packages = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"
  if (Test-Path $packages) {
    $found = Get-ChildItem $packages -Directory -Filter "Gyan.FFmpeg*" -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ChildItem $_.FullName -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue } |
      Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  return $null
}

function Find-PathFfmpeg {
  try { return (Get-Command ffmpeg -ErrorAction Stop).Source } catch { return $null }
}

$AppSupport = Join-Path $env:LOCALAPPDATA "EruriDownloader"
$HelperTarget = Join-Path $AppSupport "eruri-downloader-helper.exe"
$FfmpegTarget = Join-Path $AppSupport "ffmpeg.exe"
$LauncherTarget = Join-Path $AppSupport "eruri-downloader-helper.cmd"
$ManifestPath = Join-Path $AppSupport "com.eruri.downloader.json"

# ffmpeg, in order: given path, bundled in the zip, PATH, winget, install with winget.
$FfmpegForLauncher = $null
if ($FfmpegPath) {
  if (!(Test-Path $FfmpegPath)) { throw "ffmpeg not found at -FfmpegPath: $FfmpegPath" }
  $FfmpegForLauncher = (Resolve-Path $FfmpegPath).Path
} elseif (Test-Path $FfmpegSource) {
  $FfmpegForLauncher = $FfmpegTarget
} else {
  $FfmpegForLauncher = Find-PathFfmpeg
  if (!$FfmpegForLauncher) { $FfmpegForLauncher = Find-WingetFfmpeg }
  if (!$FfmpegForLauncher -and !$NoWinget -and (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "ffmpeg not found. Installing it with winget (Gyan.FFmpeg)..."
    winget install --id Gyan.FFmpeg --exact --source winget --accept-package-agreements --accept-source-agreements
    $FfmpegForLauncher = Find-WingetFfmpeg
  }
}
if (!$FfmpegForLauncher) {
  throw @"
ffmpeg not found.

Install it with one of these, then run this script again:
  winget install Gyan.FFmpeg
  scoop install ffmpeg
"@
}

New-Item -ItemType Directory -Path $AppSupport -Force | Out-Null
try {
  Copy-Item $HelperSource $HelperTarget -Force
  if ($FfmpegForLauncher -eq $FfmpegTarget) { Copy-Item $FfmpegSource $FfmpegTarget -Force }
} catch {
  throw "Could not replace the helper in $AppSupport (it is probably running). Quit Chrome completely and try again. $_"
}
Write-Host "Using ffmpeg:"
Write-Host "  $FfmpegForLauncher"

$LauncherLines = @(
  "@echo off"
  "setlocal"
  "set `"ERURI_FFMPEG_PATH=$FfmpegForLauncher`""
  "`"$HelperTarget`""
)
$LauncherLines -join "`r`n" | Set-Content -Path $LauncherTarget -Encoding ASCII

foreach ($file in @($HelperTarget, $FfmpegForLauncher, $LauncherTarget)) {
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
if (!(Test-Path $FfmpegForLauncher)) { throw "Install verification failed: ffmpeg missing at $FfmpegForLauncher" }

Write-Host ""
Write-Host "Installed native helper launcher:"
Write-Host "  $LauncherTarget"
Write-Host "Installed native helper binary:"
Write-Host "  $HelperTarget"
Write-Host "ffmpeg:"
Write-Host "  $FfmpegForLauncher"
Write-Host "Installed native host manifest:"
Write-Host "  $ManifestPath"
Write-Host ""
Write-Host "Next: restart Chrome completely, reload the extension, then run:"
Write-Host "  .\native\verify-install-windows.ps1"
