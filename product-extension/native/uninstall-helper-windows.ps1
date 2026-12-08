# Removes the native helper that install-helper-windows.ps1 set up: the registry
# keys and the files it wrote to %LOCALAPPDATA%\EruriDownloader. Other files in
# that folder are left alone, and ffmpeg installed by Scoop or winget is kept.
# Downloaded lectures are never touched.

$ErrorActionPreference = "Stop"

$RegistryPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.eruri.downloader",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.eruri.downloader",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.eruri.downloader"
)
foreach ($RegistryPath in $RegistryPaths) {
  if (Test-Path $RegistryPath) {
    Remove-Item -Path $RegistryPath -Recurse -Force
    Write-Host "Removed $RegistryPath"
  }
}

$AppSupport = Join-Path $env:LOCALAPPDATA "EruriDownloader"
$Files = @(
  "eruri-downloader-helper.exe",
  "eruri-downloader-helper.cmd",
  "com.eruri.downloader.json",
  "ffmpeg.exe"
)
foreach ($name in $Files) {
  $path = Join-Path $AppSupport $name
  if (Test-Path $path) {
    try {
      Remove-Item -Path $path -Force
      Write-Host "Removed $path"
    } catch {
      Write-Warning "Could not remove $path (quit Chrome completely and remove it by hand): $_"
    }
  }
}

if ((Test-Path $AppSupport) -and !(Get-ChildItem $AppSupport -Force | Select-Object -First 1)) {
  Remove-Item -Path $AppSupport -Force
}

Write-Host "Native helper removed."
