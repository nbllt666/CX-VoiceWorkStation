@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ========================================
echo CX-VoiceWorkStation 启动脚本
echo ========================================

REM 解释器链：项目 .venv -> C:\CX-O\py311 -> 全局 python
set "PYTHON_EXE="
if exist "%~dp0.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
    echo [信息] 使用项目虚拟环境 .venv
) else if exist "%~dp0vendor\python-3.13\python.exe" (
    set "PYTHON_EXE=%~dp0vendor\python-3.13\python.exe"
    echo [信息] 使用 vendor 可移植运行时
) else if exist "C:\CX-O\py311\Scripts\python.exe" (
    set "PYTHON_EXE=C:\CX-O\py311\Scripts\python.exe"
    echo [信息] 使用 CX-O py311 虚拟环境
) else (
    echo [警告] 未找到 .venv 或 py311，回退使用全局 python
    python --version > nul 2>&1
    if errorlevel 1 (
        echo [错误] 未找到 Python，请安装 Python 或运行 install-offline.bat
        pause
        exit /b 1
    )
    set "PYTHON_EXE=python"
)

REM 12#P1-9：路径变量一律加引号（项目位于含空格/& 的目录时，未加引号会被按空格切分）
set "PYTHONPATH=%CD%"

"%PYTHON_EXE%" -m uvicorn workstation.main:app --host 127.0.0.1 --port 8200 --workers 1

pause
