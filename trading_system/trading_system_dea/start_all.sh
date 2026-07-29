#!/bin/bash
# ============================================================
# 量化交易系统 - 双进程一键启动脚本
# 同时启动核心引擎服务 (5001) 和 Web管理后台 (5000)
# ============================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "========================================================"
echo "  量化交易系统 - 双进程架构启动"
echo "========================================================"

# 检查环境变量
if [ ! -f .env ]; then
    if [ -f .env.example ]; then
        echo "[!] .env 文件不存在，从 .env.example 复制"
        cp .env.example .env
        echo "[!] 请编辑 .env 文件配置你的 API 密钥"
        exit 1
    else
        echo "[!] .env 文件不存在"
        exit 1
    fi
fi

# 确保 data 目录存在
mkdir -p data

# 安装依赖
echo "[1/3] 检查依赖..."
pip install -r requirements.txt -q 2>/dev/null || true

# 启动核心引擎服务 (后台)
echo "[2/3] 启动核心引擎服务 (端口 5001)..."
python core_engine_service.py --host 127.0.0.1 --port 5001 &
ENGINE_PID=$!
echo "  -> 引擎 PID: $ENGINE_PID"

# 等待引擎就绪
sleep 2

# 启动 Web 管理后台 (前台)
echo "[3/3] 启动 Web 管理后台 (端口 5000)..."
echo ""
echo "========================================================"
echo "  ✅ 系统启动完成！"
echo "  📡 Web管理后台: http://localhost:5000"
echo "  ⚙️  核心引擎:   http://localhost:5001"
echo "  📝 按 Ctrl+C 停止所有服务"
echo "========================================================"
echo ""

# 捕获退出信号，清理子进程
cleanup() {
    echo ""
    echo "正在停止服务..."
    kill $ENGINE_PID 2>/dev/null || true
    wait $ENGINE_PID 2>/dev/null || true
    echo "所有服务已停止"
    exit 0
}
trap cleanup SIGINT SIGTERM

# 前台运行 Web 后台
python web_admin/app.py --host 0.0.0.0 --port 5000