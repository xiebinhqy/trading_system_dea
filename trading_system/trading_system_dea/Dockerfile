FROM python:3.10-slim

WORKDIR /app

# 安装依赖
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 复制项目文件
COPY . .

# 创建数据目录
RUN mkdir -p data

# 暴露端口 (Web后台 :5000, 核心引擎 :5001)
EXPOSE 5000 5001

# 使用 supervisord 或启动脚本管理双进程
# 默认同时启动核心引擎和 Web 后台
CMD ["sh", "-c", "python core_engine_service.py --host 0.0.0.0 --port 5001 & python web_admin/app.py --host 0.0.0.0 --port 5000"]