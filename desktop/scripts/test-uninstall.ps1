# NSIS 静默安装 / 卸载实测：
# 1) /S 静默安装到临时目录；2) 生成 %APPDATA%\CX-VoiceWorkStation 探针文件；
# 3) /S 静默卸载；4) 断言程序目录被移除且默认保留用户数据（探针仍在）。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-uninstall.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-uninstall.ps1 -InstallerPath "dist\xxx-Setup-0.1.0-x64.exe"

param(
  [string]$InstallerPath = ''
)

$ErrorActionPreference = 'Stop'
$script:checks = 0
$script:failures = 0

function Write-Log([string]$Level, [string]$Message) {
  $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Write-Output "[$stamp] [$Level] $Message"
}

function Assert-Check([string]$Name, [bool]$Condition, [string]$Detail = '') {
  $script:checks += 1
  if ($Condition) {
    Write-Log 'INFO' "PASS $Name"
  } else {
    $script:failures += 1
    $message = if ($Detail) { "FAIL $Name：$Detail" } else { "FAIL $Name" }
    Write-Log 'ERROR' $message
  }
}

function Wait-Until([scriptblock]$Probe, [int]$TimeoutSeconds, [string]$Description) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (& $Probe) { return $true }
    Start-Sleep -Milliseconds 500
  }
  Write-Log 'ERROR' "等待超时：$Description"
  return $false
}

$desktopDir = Split-Path -Parent $PSScriptRoot
if (-not $InstallerPath) {
  $candidate = Get-ChildItem -Path (Join-Path $desktopDir 'dist') -Filter '*Setup*.exe' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $candidate) {
    Write-Log 'ERROR' '未找到 NSIS 安装包（dist\*Setup*.exe），请先执行 npm run dist'
    exit 1
  }
  $InstallerPath = $candidate.FullName
}
$InstallerPath = (Resolve-Path $InstallerPath).Path
Write-Log 'INFO' "安装包：$InstallerPath"

$testRoot = Join-Path $env:SystemDrive ('cxvws-nsis-test-' + (Get-Date).ToString('yyyyMMddHHmmss'))
$installDir = Join-Path $testRoot 'app'
$appExe = Join-Path $installDir 'CX-VoiceWorkStation.exe'
$uninstaller = Join-Path $installDir 'Uninstall CX-VoiceWorkStation.exe'
$userDataDir = Join-Path $env:APPDATA 'CX-VoiceWorkStation'
$probe = Join-Path $userDataDir ('cxvws-uninstall-probe-' + (Get-Date).ToString('yyyyMMddHHmmss') + '.txt')

try {
  New-Item -ItemType Directory -Path $testRoot -Force | Out-Null

  Write-Log 'INFO' "静默安装到 $installDir"
  $installProc = Start-Process -FilePath $InstallerPath -ArgumentList '/S', "/D=$installDir" -Wait -PassThru
  Assert-Check '静默安装退出码为 0' ($installProc.ExitCode -eq 0) "ExitCode=$($installProc.ExitCode)"

  $installed = Wait-Until { Test-Path $appExe } 120 '安装目录出现 CX-VoiceWorkStation.exe'
  Assert-Check '安装后主程序存在' $installed
  Assert-Check '安装后卸载器存在' (Test-Path $uninstaller)
  if ($installed) {
    $info = (Get-Item $appExe).VersionInfo
    Write-Log 'INFO' "程序版本：$($info.FileVersion)；产品：$($info.ProductName)"
  }

  New-Item -ItemType Directory -Path $userDataDir -Force | Out-Null
  Set-Content -Path $probe -Value "keep-me $((Get-Date).ToString('o'))" -Encoding UTF8
  Assert-Check '卸载前用户数据探针已创建' (Test-Path $probe)

  Write-Log 'INFO' '静默卸载（默认保留数据）'
  $uninstallProc = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
  Assert-Check '静默卸载退出码为 0' ($uninstallProc.ExitCode -eq 0) "ExitCode=$($uninstallProc.ExitCode)"

  $removed = Wait-Until { -not (Test-Path $appExe) } 120 '主程序被卸载'
  Assert-Check '卸载后主程序已移除' $removed
  Assert-Check '卸载默认保留 %APPDATA%\CX-VoiceWorkStation' (Test-Path $probe)

  Remove-Item $probe -Force -ErrorAction SilentlyContinue
  Write-Log 'INFO' '已清理探针文件（未触碰真实用户数据）'
} catch {
  $script:failures += 1
  Write-Log 'ERROR' "测试异常：$($_.Exception.Message)"
} finally {
  if (Test-Path $testRoot) {
    Remove-Item $testRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Write-Log 'INFO' "共 $script:checks 项断言，失败 $script:failures 项"
if ($script:failures -eq 0) {
  Write-Log 'INFO' 'RESULT=PASS'
  exit 0
}
Write-Log 'ERROR' 'RESULT=FAIL'
exit 1
