@echo off
chcp 65001 >nul
title 量化交易系统 - 停止

echo ==========================================
echo  量化交易系统 - 停止服务
echo ==========================================
echo.

echo [1/2] 停止所有服务...
:: 停止核心引擎（按窗口标题）
taskkill /F /FI "WINDOWTITLE eq CoreEngine" /IM python.exe 2>nul

:: 停止 Web 后台
taskkill /F /FI "WINDOWTITLE eq 量化交易系统 - 双进程启动" /IM python.exe 2>nul
taskkill /F /FI "WINDOWTITLE eq web_admin/app.py" /IM python.exe 2>nul

:: 清理端口
echo [2/2] 清理端口 5000, 5001...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5000 " ^| findstr LISTENING') do (
    taskkill /F /PID %%a 2>nul
)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5001 " ^| findstr LISTENING') do (
    taskkill /F /PID %%a 2>nul
)

echo [OK] 所有服务已停止
echo.
echo ==========================================
echo  系统已停止
echo  运行 start.bat 重新启动
echo ==========================================
pause