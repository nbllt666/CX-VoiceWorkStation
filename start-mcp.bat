@echo off
chcp 65001 > nul
cd /d "%~dp0"

echo ========================================
echo CX-VoiceWorkStation MCP stdio server
echo ========================================
echo 说明：stdio 进程会把业务调用桥接到本机 http://127.0.0.1:8200/call。
echo 请先启动 start.bat（后端），再让 MCP 宿主拉起本脚本。

if exist "%~dp0.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
) else if exist "C:\CX-O\py311\Scripts\python.exe" (
    set "PYTHON_EXE=C:\CX-O\py311\Scripts\python.exe"
) else (
    set "PYTHON_EXE=python"
)

set PYTHONPATH=%CD%
%PYTHON_EXE% -m workstation.mcp.stdio_server
