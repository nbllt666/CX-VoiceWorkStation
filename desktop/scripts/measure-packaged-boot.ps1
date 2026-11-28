# 打包态冷启动计时：win-unpacked exe → /ui/ 首帧（主进程计时行）→ 3 次取中位数。
# 用法（仓库根）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File desktop/scripts/measure-packaged-boot.ps1
param(
    [string]$Exe = "desktop/dist/win-unpacked/CX-VoiceWorkStation.exe",
    [string]$Ports = "8510-8519",
    [int]$Runs = 3,
    [int]$WarmupRuns = 1,
    [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = "Continue"
$reportDir = Join-Path $PSScriptRoot "..\..\.trae\documents\test_reports\ui_fix_20261121"
New-Item -ItemType Directory -Force $reportDir | Out-Null
$log = Join-Path $reportDir "packaged_coldstart.log"
$lines = @("EXE=$Exe", "PORTS=$Ports", "RUNS=$Runs", "WARMUP_RUNS=$WarmupRuns")
$totals = @()

for ($i = 1; $i -le ($Runs + $WarmupRuns); $i++) {
    $homeDir = Join-Path $env:TEMP ("cxvws-pkg-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
    $dataDir = Join-Path $homeDir "data"
    New-Item -ItemType Directory -Force $homeDir, $dataDir | Out-Null

    $env:CXO_VWS_DESKTOP_HOME = $homeDir
    $env:CXO_VWS_DATA_ROOT = $dataDir
    $env:CXO_VWS_DESKTOP_PORTS = $Ports
    $env:CXO_VWS_DESKTOP_SKIP_SETUP = "1"

    $appLog = Join-Path $homeDir "logs\app.log"
    $process = Start-Process -FilePath $Exe -PassThru
    $match = $null
    try {
        $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
        while ((Get-Date) -lt $deadline) {
            if (Test-Path $appLog) {
                $match = Select-String -Path $appLog -Pattern "主界面首帧完成：自进程启动 (\d+)ms" |
                    Select-Object -First 1
                if ($match) { break }
            }
            Start-Sleep -Milliseconds 100
        }
    } finally {
        if ($process) {
            try { taskkill /PID $process.Id /T /F 2>&1 | Out-Null } catch { }
        }
        Start-Sleep -Seconds 2
        $navLine = $null
        if (Test-Path $appLog) {
            $navLine = Select-String -Path $appLog -Pattern "端口可导航，立即加载主界面（自进程启动 (\d+)ms）" |
                Select-Object -First 1
        }
        if ($match) {
            $totalMs = [int]$match.Matches[0].Groups[1].Value
            $navMs = if ($navLine) { [int]$navLine.Matches[0].Groups[1].Value } else { $null }
            if ($i -le $WarmupRuns) {
                # 预热：首次读取 800MB 运行时受 OS 文件缓存/杀软扫描影响，不计入正式样本
                $lines += "WARMUP=$i TOTAL_MS=$totalMs NAVIGABLE_MS=$navMs"
            } else {
                $totals += $totalMs
                $lines += "RUN=$($i - $WarmupRuns) TOTAL_MS=$totalMs NAVIGABLE_MS=$navMs RESULT=PASS"
            }
        } else {
            $lines += "RUN=$($i - $WarmupRuns) TOTAL_MS=null RESULT=FAIL（未在 ${TimeoutSeconds}s 内记录首帧）"
        }
        Remove-Item Env:CXO_VWS_DESKTOP_HOME, Env:CXO_VWS_DATA_ROOT, Env:CXO_VWS_DESKTOP_PORTS, Env:CXO_VWS_DESKTOP_SKIP_SETUP -ErrorAction SilentlyContinue
        # 打包态会把临时数据根写入 resources/config.json，测试后清理
        Remove-Item (Join-Path $PSScriptRoot "..\dist\win-unpacked\resources\config.json") -Force -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force $homeDir -ErrorAction SilentlyContinue
    }
}

if ($totals.Count -gt 0) {
    $sorted = $totals | Sort-Object
    $median = if ($sorted.Count % 2 -eq 1) {
        $sorted[[int][math]::Floor($sorted.Count / 2)]
    } else {
        ($sorted[$sorted.Count / 2 - 1] + $sorted[$sorted.Count / 2]) / 2
    }
    $max = ($sorted | Measure-Object -Maximum).Maximum
    $lines += "SUMMARY totals=[$($totals -join ',')]ms median=${median}ms max=${max}ms"
    if ($median -le 3000 -and $max -le 3300) {
        $lines += "RESULT=PASS"
    } else {
        $lines += "RESULT=FAIL"
    }
} else {
    $lines += "RESULT=FAIL（无成功样本）"
}

$lines | Tee-Object -FilePath $log
if ($lines -contains "RESULT=PASS") { exit 0 }
exit 1
