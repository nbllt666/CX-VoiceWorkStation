# CX-O VoiceWorkStation Windows 服务安装脚本
# change-id: 服务态分发（Task 7）
#
# 用法（管理员 PowerShell）：
#   .\deploy\windows\install-service.ps1 install
#   .\deploy\windows\install-service.ps1 install -Root "D:\CX-VoiceWorkStation" -Port 8200
#   .\deploy\windows\install-service.ps1 install -PythonPath "C:\Python311\python.exe"
#   .\deploy\windows\install-service.ps1 start | stop | status | uninstall
#
# 说明：
#   - 优先使用 NSSM（nssm.exe）：PATH、<Root>\tools\nssm\nssm.exe、<Root>\nssm.exe。
#     缺失时打印手动 sc.exe create 指引并退出 2。
#   - 解释器链：-PythonPath → <Root>\.venv\Scripts\python.exe → <Root>\vendor\python-*\python.exe
#     → PATH 中的 python.exe。
#   - 服务以单 worker 运行（MCP 会话/草稿注册表/诊断环为进程内状态），默认仅绑定 127.0.0.1。
#   - 引擎与权重不随安装包分发：放到 <Root>\engines，或启动前设置 CXO_VWS_ENGINE_ROOT。
#
# 退出码：0 成功；2 缺少 NSSM；3 找不到解释器；4 根目录无效；5 操作失败/权限不足。

[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('install', 'start', 'stop', 'status', 'uninstall')]
    [string]$Action = 'install',

    [string]$Root = '',
    [string]$PythonPath = '',
    [string]$ServiceName = 'CX-VoiceWorkStation',
    [int]$Port = 8200
)

$ErrorActionPreference = 'Stop'

function Write-Step {
    param([string]$Message)
    Write-Host "[INFO] $Message" -ForegroundColor Cyan
}

function Write-Fail {
    param([string]$Message)
    Write-Host "[ERROR] $Message" -ForegroundColor Red
}

function Exit-With {
    param([int]$Code, [string]$Message)
    if ($Message) { Write-Fail $Message }
    exit $Code
}

function Assert-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Exit-With 5 '需要管理员权限：请右键「以管理员身份运行」打开 PowerShell 后重试。'
    }
}

function Resolve-Root {
    param([string]$Root)
    if (-not $Root) {
        $Root = Join-Path $PSScriptRoot '..\..'
    }
    if (-not (Test-Path $Root)) {
        Exit-With 4 "根目录不存在：$Root"
    }
    $resolved = (Resolve-Path $Root).Path
    if (-not (Test-Path (Join-Path $resolved 'workstation\main.py'))) {
        Exit-With 4 "根目录无效（缺少 workstation\main.py）：$resolved"
    }
    return $resolved
}

function Resolve-Python {
    param([string]$Root, [string]$Explicit)
    if ($Explicit) {
        if (Test-Path $Explicit) { return (Resolve-Path $Explicit).Path }
        Exit-With 3 "指定的 -PythonPath 不存在：$Explicit"
    }
    $candidates = @(
        (Join-Path $Root '.venv\Scripts\python.exe'),
        (Join-Path $Root 'vendor\python-3.13\python.exe'),
        (Join-Path $Root 'vendor\python-3.13\Scripts\python.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) { return (Resolve-Path $candidate).Path }
    }
    $vendorRoot = Join-Path $Root 'vendor'
    if (Test-Path $vendorRoot) {
        $vendorDirs = Get-ChildItem -Path $vendorRoot -Directory -ErrorAction SilentlyContinue
        foreach ($dir in $vendorDirs) {
            $candidate = Join-Path $dir.FullName 'python.exe'
            if (Test-Path $candidate) { return $candidate }
            $candidate = Join-Path $dir.FullName 'Scripts\python.exe'
            if (Test-Path $candidate) { return $candidate }
        }
    }
    $command = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    Exit-With 3 "找不到 Python 解释器：请用 -PythonPath 指定，或先创建 <Root>\.venv。"
}

function Resolve-Nssm {
    param([string]$Root)
    $command = Get-Command nssm.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $candidates = @(
        (Join-Path $Root 'tools\nssm\nssm.exe'),
        (Join-Path $Root 'nssm.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) { return (Resolve-Path $candidate).Path }
    }
    return $null
}

function Invoke-Nssm {
    param([string]$Nssm, [string[]]$Arguments)
    & $Nssm @Arguments
    if ($LASTEXITCODE -ne 0) {
        Exit-With 5 ("NSSM 命令失败（退出码 {0}）：nssm {1}" -f $LASTEXITCODE, ($Arguments -join ' '))
    }
}

function Get-ServiceOrNull {
    param([string]$Name)
    return Get-Service -Name $Name -ErrorAction SilentlyContinue
}

function Wait-ForHealth {
    param([int]$Port, [int]$TimeoutSeconds = 120)
    $url = "http://127.0.0.1:$Port/health"
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
            if ($response.StatusCode -eq 200) {
                Write-Step "健康检查通过：$url"
                return
            }
        } catch {
            Start-Sleep -Seconds 2
        }
    }
    Exit-With 5 "服务启动后 ${TimeoutSeconds} 秒内 /health 未就绪；请检查 logs\service.err.log 或事件查看器。"
}

function Show-ManualGuidance {
    param([string]$Root, [string]$Python, [string]$ServiceName, [int]$Port)
    $dataRoot = Join-Path $Root 'data'
    $engineRoot = Join-Path $Root 'engines'
    $binPath = 'cmd.exe /c cd /d "{0}" && set PYTHONPATH={0} && set CXO_VWS_DATA_ROOT={1} && set CXO_VWS_ENGINE_ROOT={2} && "{3}" -m uvicorn workstation.main:app --host 127.0.0.1 --port {4} --workers 1' -f $Root, $dataRoot, $engineRoot, $Python, $Port
    Write-Host ''
    Write-Host '未检测到 nssm.exe。NSSM 可把控制台程序注册为 Windows 服务（推荐）：' -ForegroundColor Yellow
    Write-Host '  1) 从 https://nssm.cc/download 下载并解压，将 nssm.exe 放到 PATH 或 <Root>\tools\nssm\nssm.exe'
    Write-Host "  2) 重新执行：.\deploy\windows\install-service.ps1 install -Root `"$Root`" -Port $Port"
    Write-Host ''
    Write-Host '或改用 sc.exe 手动注册（sc.exe 不支持设置工作目录，故用 cmd /c 组合）：' -ForegroundColor Yellow
    Write-Host "  sc.exe create `"$ServiceName`" binPath= `"$binPath`" start= auto DisplayName= `"CX-O VoiceWorkStation`""
    Write-Host "  sc.exe description `"$ServiceName`" `"作曲/翻唱CXFC 服务（FastAPI + MCP，单 worker）`""
    Write-Host "  sc.exe start `"$ServiceName`""
    Write-Host "  sc.exe stop `"$ServiceName`""
    Write-Host "  sc.exe delete `"$ServiceName`"    # 卸载"
    Write-Host ''
    Write-Host '提示：sc.exe 注册的服务无法直接写日志文件；如需日志，请使用 NSSM 或任务计划程序。'
}

# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

$Root = Resolve-Root -Root $Root
$python = Resolve-Python -Root $Root -Explicit $PythonPath
Write-Step "根目录：$Root"
Write-Step "解释器：$python"

$existing = Get-ServiceOrNull -Name $ServiceName

switch ($Action) {
    'install' {
        Assert-Administrator
        $nssm = Resolve-Nssm -Root $Root
        if (-not $nssm) {
            Show-ManualGuidance -Root $Root -Python $python -ServiceName $ServiceName -Port $Port
            exit 2
        }
        if ($existing) {
            Exit-With 5 "服务已存在：$ServiceName。如需重装请先执行 uninstall。"
        }
        $logsDir = Join-Path $Root 'logs'
        New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
        New-Item -ItemType Directory -Force -Path (Join-Path $Root 'data') | Out-Null
        New-Item -ItemType Directory -Force -Path (Join-Path $Root 'engines') | Out-Null

        Write-Step "使用 NSSM：$nssm"
        $appArgs = @('-m', 'uvicorn', 'workstation.main:app', '--host', '127.0.0.1', '--port', "$Port", '--workers', '1')
        Invoke-Nssm -Nssm $nssm -Arguments (@('install', $ServiceName, $python) + $appArgs)
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppDirectory', $Root)
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'DisplayName', 'CX-O VoiceWorkStation')
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'Description', '作曲/翻唱CXFC 服务（FastAPI + MCP，单 worker）')
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'Start', 'SERVICE_AUTO_START')
        Invoke-Nssm -Nssm $nssm -Arguments @(
            'set', $ServiceName, 'AppEnvironmentExtra',
            "PYTHONPATH=$Root",
            "CXO_VWS_DATA_ROOT=$(Join-Path $Root 'data')",
            "CXO_VWS_ENGINE_ROOT=$(Join-Path $Root 'engines')"
        )
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppStdout', (Join-Path $logsDir 'service.out.log'))
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppStderr', (Join-Path $logsDir 'service.err.log'))
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppRotateFiles', '1')
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppRotateOnline', '1')
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppRotateBytes', '10485760')
        Invoke-Nssm -Nssm $nssm -Arguments @('set', $ServiceName, 'AppTimestampLog', '1')

        Write-Step "服务已注册：$ServiceName（自动启动，日志：$logsDir\service.out.log）"
        Start-Service -Name $ServiceName
        Wait-ForHealth -Port $Port
        Write-Step "安装完成：http://127.0.0.1:$Port/health"
    }
    'start' {
        Assert-Administrator
        if (-not $existing) { Exit-With 5 "服务不存在：$ServiceName" }
        Start-Service -Name $ServiceName
        Wait-ForHealth -Port $Port
    }
    'stop' {
        Assert-Administrator
        if (-not $existing) { Exit-With 5 "服务不存在：$ServiceName" }
        Stop-Service -Name $ServiceName -Force
        Write-Step "服务已停止：$ServiceName"
    }
    'status' {
        if (-not $existing) { Exit-With 5 "服务不存在：$ServiceName" }
        $service = Get-Service -Name $ServiceName
        Write-Step ("服务状态：{0} / {1}" -f $service.Status, $service.StartType)
        try {
            $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 5
            Write-Step ("健康检查：HTTP {0} {1}" -f $response.StatusCode, $response.Content)
        } catch {
            Write-Fail "健康检查失败：$($_.Exception.Message)"
        }
    }
    'uninstall' {
        Assert-Administrator
        if (-not $existing) { Exit-With 5 "服务不存在：$ServiceName" }
        if ($existing.Status -ne 'Stopped') {
            Stop-Service -Name $ServiceName -Force
            Write-Step "服务已停止：$ServiceName"
        }
        $nssm = Resolve-Nssm -Root $Root
        if ($nssm) {
            Invoke-Nssm -Nssm $nssm -Arguments @('remove', $ServiceName, 'confirm')
        } else {
            Write-Step '未检测到 NSSM，改用 sc.exe delete 卸载。'
            sc.exe delete $ServiceName | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Exit-With 5 "sc.exe delete 失败（退出码 $LASTEXITCODE）：$ServiceName"
            }
        }
        Write-Step "服务已卸载：$ServiceName（数据目录与引擎保留在 $Root）"
    }
}
