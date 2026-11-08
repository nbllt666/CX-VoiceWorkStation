# 打包态启动冒烟：win-unpacked exe → READY + /health + instance_id 严格握手。
# 用法（仓库根）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File desktop/scripts/test-packaged-boot.ps1
param(
    [string]$Exe = "desktop/dist/win-unpacked/CX-VoiceWorkStation.exe",
    [string]$Ports = "8490-8495",
    [int]$TimeoutSeconds = 90
)

$ErrorActionPreference = "Continue"
$logDir = Join-Path $PSScriptRoot "..\..\.trae\documents\test_reports\svc_dist_20261107"
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir "final_windows_packaged_boot.log"

$homeDir = Join-Path $env:TEMP ("cxvws-final-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$dataDir = Join-Path $homeDir "data"
New-Item -ItemType Directory -Force $homeDir, $dataDir | Out-Null

$env:CXO_VWS_DESKTOP_HOME = $homeDir
$env:CXO_VWS_DATA_ROOT = $dataDir
$env:CXO_VWS_DESKTOP_PORTS = $Ports
$env:CXO_VWS_DESKTOP_SKIP_SETUP = "1"

$start, $end = $Ports.Split("-") | ForEach-Object { [int]$_ }
$process = Start-Process -FilePath $Exe -PassThru
$port = $null
$health = $null
try {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline -and -not $health) {
        foreach ($candidate in $start..$end) {
            try {
                $response = Invoke-RestMethod "http://127.0.0.1:$candidate/health" -TimeoutSec 2
                if ($response.status -eq "healthy") {
                    $port = $candidate
                    $health = $response
                    break
                }
            } catch { }
        }
        if (-not $health) { Start-Sleep -Milliseconds 500 }
    }

    $lines = @("HOME=$homeDir", "DATA_ROOT=$dataDir")
    if ($health) {
        $lines += "PORT=$port"
        $lines += "HEALTH_HTTP=200"
        $lines += "PID=$($health.pid)"
        $lines += "INSTANCE_ID=$($health.instance_id)"
        $idFile = Join-Path $homeDir "instance-id.txt"
        if (Test-Path $idFile) {
            $expected = (Get-Content $idFile -Raw).Trim()
            $lines += "EXPECTED_INSTANCE_ID=$expected"
            $lines += "INSTANCE_MATCH=$($expected -eq $health.instance_id)"
        } else {
            $lines += "INSTANCE_FILE=missing"
        }
        $lines += "RESULT=PASS"
    } else {
        $lines += "RESULT=FAIL"
    }
} finally {
    if ($process) {
        try { taskkill /PID $process.Id /T /F 2>&1 | Out-Null } catch { }
    }
    Start-Sleep -Seconds 2
    $leftover = Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -like "*uvicorn workstation.main*" -and $_.CommandLine -match "--port\s+$start" }
    $lines += "LEFTOVER=$($leftover.Count)"
    $lines | Tee-Object -FilePath $log
    Remove-Item Env:CXO_VWS_DESKTOP_HOME, Env:CXO_VWS_DATA_ROOT, Env:CXO_VWS_DESKTOP_PORTS, Env:CXO_VWS_DESKTOP_SKIP_SETUP -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $homeDir -ErrorAction SilentlyContinue
    # 打包态启动会把临时数据根写入 resources/config.json；测试后清理，避免误带入后续安装包。
    Remove-Item (Join-Path $PSScriptRoot "..\dist\win-unpacked\resources\config.json") -Force -ErrorAction SilentlyContinue
}

if (-not $health -or $lines -notcontains "INSTANCE_MATCH=True") { exit 1 }
if ($lines -notcontains "LEFTOVER=0") { exit 1 }
exit 0
