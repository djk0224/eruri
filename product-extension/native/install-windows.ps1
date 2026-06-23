param(
  [Parameter(Mandatory = $true)]
  [string]$ExtensionId
)

$ErrorActionPreference = "Stop"

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$HelperPath = Join-Path $RootDir "native\eruri-native-helper.js"
$WrapperPath = Join-Path $RootDir "native\eruri-native-helper.cmd"
$ManifestPath = Join-Path $RootDir "native\com.eruri.downloader.windows.json"

$Node = (Get-Command node -ErrorAction Stop).Source
$Ffmpeg = (Get-Command ffmpeg -ErrorAction Stop).Source

@"
@echo off
set ERURI_FFMPEG_PATH=$Ffmpeg
"$Node" "$HelperPath"
"@ | Set-Content -Path $WrapperPath -Encoding ASCII

$Manifest = @{
  name = "com.eruri.downloader"
  description = "Eruri Downloader native helper for ffmpeg HLS downloads"
  path = $WrapperPath
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json -Depth 4

$Manifest | Set-Content -Path $ManifestPath -Encoding UTF8

$RegistryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.eruri.downloader"
New-Item -Path $RegistryPath -Force | Out-Null
Set-ItemProperty -Path $RegistryPath -Name "(default)" -Value $ManifestPath

Write-Host "Installed native host manifest:"
Write-Host $ManifestPath
