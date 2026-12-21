@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "sonic-orbit.exe" (
  echo 未找到 sonic-orbit.exe，请先执行 npm run build 生成 release 版本。
  pause
  exit /b 1
)

if not exist ".tmp" mkdir ".tmp"
set "TEMP=%~dp0.tmp"
set "TMP=%~dp0.tmp"

echo 正在启动 声域 SONIC ORBIT ...
start "" "%~dp0sonic-orbit.exe"
endlocal