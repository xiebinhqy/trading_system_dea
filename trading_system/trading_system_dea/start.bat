@echo off
chcp 65001 >nul
title 量化交易系统 - 双进程启动

echo ========================================================
echo   量化交易系统 - 双进程架构启动
echo ========================================================
echo.

:: 检查 .env 文件
if not exist .env (
    if exist .env.example (
        echo [!] .env 文件不存在，请从 .env.example 复制并配置
        copy .env.example .env
        echo [!] 请编辑 .env 文件配置你的 API 密钥
        pause
        exit /b 1
    ) else (
        echo [!] .env 文件不存在
        pause
        exit /b 1
    )
)

:: 确保 data 目录存在
if not exist data mkdir data

:: 安装依赖
echo [1/3] 检查依赖...
pip install -r requirements.txt -q 2>nul

:: 启动核心引擎
echo [2/3] 启动核心引擎服务 (端口 5001)...
start "CoreEngine" /MIN python core_engine_service.py --host 127.0.0.1 --port 5001

:: 等待引擎就绪
echo 等待引擎就绪...
timeout /t 3 /nobreak >nul

:: 启动 Web 管理后台
echo [3/3] 启动 Web 管理后台 (端口 5000)...
echo.
echo ========================================================
echo   ✅ 系统启动完成！
echo   📡 Web管理后台: http://localhost:5000
echo   ⚙️  核心引擎:   http://localhost:5001
echo   📝 关闭此窗口即可停止所有服务
echo ========================================================
echo.

python web_admin/app.py --host 0.0.0.0 --port 5000

:: 脚本结束后自动关闭核心引擎
taskkill /f /im "python.exe" /fi "WINDOWTITLE eq CoreEngine" 2>nul