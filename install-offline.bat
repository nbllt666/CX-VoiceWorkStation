@echo off
chcp 65001 > nul
setlocal
cd /d "%~dp0"
set "ROOT=%~dp0"

echo ========================================
echo CX-VoiceWorkStation 离线安装（Task 13）
echo ========================================
echo [信息] 项目根：%ROOT%
echo.

REM ---------- 1. 解释器探测：vendor 运行时 -> py -3.13 -> CX-O py311 -> 全局 python ----------
REM 所有分支都落到「真实可执行文件路径」，后续一律以 "%PYEXE%" 引号形式调用，
REM 避免安装路径含空格（C:\Program Files\...）或 & 时被截断。
set "PYEXE="
if exist "%ROOT%vendor\python-3.13\python.exe" (
    set "PYEXE=%ROOT%vendor\python-3.13\python.exe"
    echo [信息] 使用 vendor/python-3.13 可移植运行时
    goto :check_python
)

py -3.13 --version > nul 2>&1
if not errorlevel 1 goto :resolve_py_launcher
goto :try_cxo_py311

:resolve_py_launcher
REM py 启动器本身是「命令 + 参数」，不能带引号调用；解析成真实路径后统一加引号
set "PYEXE="
for /f "delims=" %%i in ('py -3.13 -c "import sys;print(sys.executable)"') do set "PYEXE=%%i"
if exist "%PYEXE%" (
    echo [信息] 使用 py -3.13（%PYEXE%）
    goto :check_python
)
echo [警告] py -3.13 可执行文件路径解析失败，继续尝试后续回退
goto :try_cxo_py311

:try_cxo_py311
if exist "C:\CX-O\py311\Scripts\python.exe" (
    set "PYEXE=C:\CX-O\py311\Scripts\python.exe"
    echo [警告] 回退 C:\CX-O\py311（该 venv 依赖 Anaconda，不可移植）
    goto :check_python
)
python --version > nul 2>&1
if not errorlevel 1 (
    set "PYEXE=python"
    echo [警告] 回退全局 python
    goto :check_python
)
echo [错误] 未找到任何 Python 解释器。请安装 CPython 3.13（见 vendor\python-3.13\README.md）。
goto :fail

:check_python
REM 12#P1-4 口径统一：离线包以 vendor\python-3.13 为基线（wheelhouse 为 cp313），
REM 断言统一为「主版本 3 且次版本不低于 13」；源码安装的口径是 pyproject.toml 的
REM 3.10 及以上，两者差异已在 README「离线安装」段落写明，脚本内不再硬绑 3.13 等值判断。
call :assert_python "%PYEXE%" "所选解释器"
if errorlevel 1 goto :fail
echo [信息] Python 版本校验通过（主版本 3，次版本不低于 13）

REM ---------- 2. 安装前介质自检（先验后装：校验不过就绝不写运行时） ----------
:verify_media
echo [信息] 介质自检（安装前）：tools\verify_offline.py --no-smoke（约需 1-3 分钟）
"%PYEXE%" "%ROOT%tools\verify_offline.py" --no-smoke
if errorlevel 1 (
    echo [错误] 介质自检未通过，已中止安装：.venv 与 node_modules 均未被写入。
    echo [提示] 上方 FAIL 项即具体原因（缺失/哈希不符/版本锁不符均可能）。
    echo [提示] 若刚改过源码或依赖，请在可信环境重跑清单生成后重试：
    echo        "%PYEXE%" "%ROOT%tools\build_offline_manifest.py"
    goto :fail
)
echo [信息] 介质自检通过

REM ---------- 3. 运行时选择：vendor 运行时（依赖已预装） -> 既有 .venv -> 新建 .venv ----------
set "PYRUN="
if exist "%ROOT%vendor\python-3.13\python.exe" (
    "%ROOT%vendor\python-3.13\python.exe" -c "import fastapi, uvicorn, music21, librosa, soundfile" > nul 2>&1
    if not errorlevel 1 (
        set "PYRUN=%ROOT%vendor\python-3.13\python.exe"
        echo [信息] vendor 运行时依赖已预装，跳过 venv 与 pip 安装
        goto :install_frontend
    )
)

if exist "%ROOT%.venv\Scripts\python.exe" (
    echo [信息] .venv 已存在，跳过创建
    REM 12#P1-3：复用分支此前只要文件存在就放行，这里补上与基础解释器同一套版本断言，
    REM 避免版本不符时到 pip 阶段才以「缺 cp313 wheel」的形式暴露。
    call :assert_python "%ROOT%.venv\Scripts\python.exe" "既有 .venv"
    if errorlevel 1 (
        echo [提示] 若确认需要重建：rmdir /s /q "%ROOT%.venv" 后重跑本脚本。
        goto :fail
    )
    set "PYRUN=%ROOT%.venv\Scripts\python.exe"
    goto :install_python
)

echo [信息] 创建 .venv ...
"%PYEXE%" -m venv "%ROOT%.venv"
if errorlevel 1 (
    echo [错误] 创建 .venv 失败（嵌入式发行版可能不含 venv 模块，请改用完整安装器）。
    goto :fail
)
set "PYRUN=%ROOT%.venv\Scripts\python.exe"

:install_python
REM ---------- 4. 离线安装 Python 依赖 ----------
echo [信息] 离线安装 Python 依赖（--no-index --find-links vendor\wheelhouse）...
"%PYRUN%" -m pip install --no-index --find-links "%ROOT%vendor\wheelhouse" -r "%ROOT%requirements.txt" --disable-pip-version-check
if errorlevel 1 (
    echo [错误] Python 依赖离线安装失败：wheelhouse 可能缺少 cp313-win_amd64 wheel。
    echo [提示] 联网环境可执行：pip download -r requirements.txt -d vendor\wheelhouse --only-binary=:all:
    goto :fail
)
echo [信息] Python 依赖安装完成

:install_frontend

REM ---------- 5. 离线安装前端依赖 ----------
echo [信息] 检查 npm ...
call npm --version > nul 2>&1
if errorlevel 1 (
    echo [警告] 未找到 npm，跳过前端依赖安装（前端 dist 已入仓，仍可运行）。
    goto :done
)

echo [信息] 离线安装前端依赖（npm ci --offline --cache vendor\npm-cache）...
call npm --prefix "%ROOT%frontend" ci --offline --cache "%ROOT%vendor\npm-cache" --no-audit --no-fund
if errorlevel 1 (
    echo [错误] 前端依赖离线安装失败：npm 缓存不完整或 package-lock.json 已变更。
    echo [提示] 联网环境可执行：npm --prefix frontend ci --cache vendor\npm-cache --prefer-offline
    goto :fail
)
echo [信息] 前端依赖安装完成

:done
echo.
echo [完成] 介质自检与离线安装均通过。启动后端：start.bat
set "RC=0"
goto :end

:fail
echo.
echo [失败] 离线安装中断，请按上方提示处理后重试。
set "RC=1"

:end
if /i "%~1"=="--no-pause" exit /b %RC%
echo.
pause
exit /b %RC%

REM ---------- 子过程：解释器版本断言（12#P1-3 / 12#P1-4 共用同一口径） ----------
REM 入参：%~1 = python.exe 路径；%~2 = 角色描述（用于提示语）。
REM 通过返回 0，不通过打印可读中文原因与当前版本并返回 1（由调用方 goto :fail）。
:assert_python
"%~1" -c "import sys; raise SystemExit(0 if (sys.version_info[0] == 3 and sys.version_info[1] >= 13) else 1)" > nul 2>&1
if errorlevel 1 goto :assert_python_fail
REM 3.14+ 能通过上面的断言，但 wheelhouse 只有 cp313；给出可读预警，不伪造通过也不直接中断。
"%~1" -c "import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 13) else 1)" > nul 2>&1
if errorlevel 1 (
    echo [警告] %~2 不是 3.13 系列：vendor\wheelhouse 仅含 cp313 wheel，依赖安装可能失败。
    echo [提示] 离线安装请使用 vendor\python-3.13；其他 3.x 版本仅适用于联网源码安装。
)
exit /b 0

:assert_python_fail
echo [错误] %~2 的 Python 版本不满足离线安装要求（需主版本 3 且次版本不低于 13）：
"%~1" --version
echo [提示] 离线包固定 CPython 3.13（vendor\python-3.13）；源码安装支持 3.10 及以上（见 pyproject.toml / README）。
exit /b 1
