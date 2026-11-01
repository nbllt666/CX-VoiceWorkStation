@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ========================================
echo CX-VoiceWorkStation 开发模式（后端 + 前端 dev）
echo ========================================

if exist "%~dp0.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
) else if exist "C:\CX-O\py311\Scripts\python.exe" (
    set "PYTHON_EXE=C:\CX-O\py311\Scripts\python.exe"
) else (
    set "PYTHON_EXE=python"
)

start "VWS Backend" cmd /k "set PYTHONPATH=%CD% && %PYTHON_EXE% -m uvicorn workstation.main:app --host 127.0.0.1 --port 8200 --workers 1"
start "VWS Frontend" cmd /k "cd /d %CD%\frontend && npm run dev"

echo 后端 http://127.0.0.1:8200 ；前端 http://127.0.0.1:5173
pause
