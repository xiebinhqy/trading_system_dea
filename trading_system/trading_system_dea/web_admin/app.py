"""
Web管理后台 - 独立进程，通过HTTP API与核心引擎通信
实现Web管理后台与核心引擎的进程隔离

启动方式: python web_admin/app.py [--port 5000] [--host 0.0.0.0]
"""
import os
import sys
import json
import time
import logging
import threading
from functools import wraps
from flask import Flask, render_template, jsonify, request, session, redirect, url_for, Response
from flask_socketio import SocketIO, emit
from dotenv import load_dotenv

# 加载环境变量
load_dotenv()

# 配置日志
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(name)s] %(levelname)s: %(message)s',
    handlers=[
        logging.StreamHandler(sys.stdout),
        logging.FileHandler('data/web_admin.log', encoding='utf-8')
    ]
)
logger = logging.getLogger('WebAdmin')

# 确保data目录存在
os.makedirs('data', exist_ok=True)
os.makedirs('web_admin/templates', exist_ok=True)

app = Flask(__name__)
app.secret_key = os.getenv('WEB_SECRET_KEY', os.urandom(24).hex())
socketio = SocketIO(app, cors_allowed_origins='*', async_mode='threading')

# ==================== 引擎客户端 ====================

from web_admin.engine_client import get_engine_client
engine = get_engine_client()

# ==================== 用户认证 ====================

from web_admin.auth import require_auth, require_permission, get_all_users, create_user, update_user, delete_user, ROLE_PERMISSIONS

# ==================== 页面路由 ====================

@app.route('/')
@require_auth
def index():
    """仪表盘页面"""
    return render_template('dashboard.html', username=session.get('username', 'admin'))

@app.route('/login', methods=['GET'])
def login_page():
    """登录页面"""
    if 'username' in session:
        return redirect(url_for('index'))
    return render_template('login.html')

@app.route('/trades')
@require_auth
def trades_page():
    """交易记录页面"""
    return render_template('trades.html', username=session.get('username', 'admin'))

@app.route('/signals')
@require_auth
def signals_page():
    """信号记录页面"""
    return render_template('signals.html', username=session.get('username', 'admin'))

@app.route('/settings')
@require_auth
def settings_page():
    """设置页面"""
    return render_template('settings.html', username=session.get('username', 'admin'))

@app.route('/backtest')
@require_auth
def backtest_page():
    """回测页面"""
    return render_template('backtest.html', username=session.get('username', 'admin'))

# ==================== 认证 API ====================

from web_admin.auth import auth_bp
app.register_blueprint(auth_bp)

# ==================== 用户管理 API ====================

@app.route('/api/users', methods=['GET'])
@require_permission('manage_users')
def api_get_users():
    """获取所有用户列表"""
    try:
        users = get_all_users()
        return jsonify({'success': True, 'data': users})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)})

@app.route('/api/users', methods=['POST'])
@require_permission('manage_users')
def api_create_user():
    """创建新用户"""
    try:
        data = request.get_json()
        result = create_user(
            username=data.get('username', ''),
            password=data.get('password', ''),
            role=data.get('role', 'viewer')
        )
        return jsonify(result), 201 if result['success'] else 400
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)})

@app.route('/api/users/<username>', methods=['PUT'])
@require_permission('manage_users')
def api_update_user(username):
    """更新用户信息"""
    try:
        data = request.get_json()
        result = update_user(username, data)
        return jsonify(result)
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)})

@app.route('/api/users/<username>', methods=['DELETE'])
@require_permission('manage_users')
def api_delete_user(username):
    """删除用户"""
    try:
        result = delete_user(username)
        return jsonify(result)
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)})

@app.route('/api/users/me', methods=['GET'])
@require_auth
def api_get_current_user():
    """获取当前登录用户信息"""
    try:
        username = session.get('username', 'admin')
        role = session.get('role', 'viewer')
        return jsonify({
            'success': True,
            'data': {
                'username': username,
                'role': role,
                'permissions': ROLE_PERMISSIONS.get(role, [])
            }
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)})

# ==================== 健康检查 ====================

@app.route('/health', methods=['GET'])
def health():
    """健康检查"""
    engine_ok = engine.is_connected()
    return jsonify({
        'status': 'ok',
        'engine_connected': engine_ok,
        'timestamp': time.time()
    })

# ==================== 引擎代理 API ====================
# 以下API将请求转发到核心引擎

@app.route('/api/engine_status', methods=['GET'])
def api_engine_status():
    """获取引擎连接状态"""
    return jsonify({
        'connected': engine.is_connected(),
        'engine_url': engine.base_url
    })

@app.route('/api/status', methods=['GET'])
@require_auth
def api_status():
    """获取系统完整状态（从引擎获取）"""
    result = engine.get_status()
    if result is None:
        return jsonify({'error': '核心引擎未连接', 'engine_offline': True}), 503
    return jsonify(result)

@app.route('/api/balance', methods=['GET'])
@require_auth
def api_balance():
    """获取账户余额"""
    result = engine.get_balance()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/positions', methods=['GET'])
@require_auth
def api_positions():
    """获取当前持仓"""
    result = engine.get_positions()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify({'success': True, 'data': result})

@app.route('/api/connection_status', methods=['GET'])
@require_auth
def api_connection_status():
    """获取连接状态"""
    result = engine.get_connection_status()
    if result is None:
        return jsonify({'connected': False, 'error': '核心引擎未连接'})
    return jsonify({'success': True, 'data': result})

@app.route('/api/dashboard', methods=['GET'])
@require_auth
def api_dashboard():
    """获取仪表盘数据"""
    result = engine.get_dashboard()
    if result is None:
        # 引擎离线时返回空数据
        return jsonify({
            'balance': 0,
            'unrealized_pnl': 0,
            'daily_pnl': 0,
            'positions': [],
            'auto_trading': False,
            'risk': {},
            'timestamp': time.time(),
            'engine_offline': True
        })
    return jsonify(result)

@app.route('/api/trading/start', methods=['POST'])
@require_permission('manage_strategies')
def api_trading_start():
    """启动自动交易"""
    result = engine.start_trading()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/trading/stop', methods=['POST'])
@require_permission('manage_strategies')
def api_trading_stop():
    """停止自动交易"""
    result = engine.stop_trading()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/trading/emergency_stop', methods=['POST'])
@require_permission('manage_strategies')
def api_emergency_stop():
    """紧急停止"""
    result = engine.emergency_stop()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies', methods=['GET'])
@require_auth
def api_strategies():
    """获取策略状态"""
    result = engine.get_strategies()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies/engine/start', methods=['POST'])
@require_permission('manage_strategies')
def api_strategy_engine_start():
    """启动策略引擎"""
    result = engine.start_strategy_engine()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies/engine/stop', methods=['POST'])
@require_permission('manage_strategies')
def api_strategy_engine_stop():
    """停止策略引擎"""
    result = engine.stop_strategy_engine()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies/<name>/start', methods=['POST'])
@require_permission('manage_strategies')
def api_strategy_start(name):
    """启动指定策略"""
    result = engine.start_strategy(name)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies/<name>/stop', methods=['POST'])
@require_permission('manage_strategies')
def api_strategy_stop(name):
    """停止指定策略"""
    result = engine.stop_strategy(name)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies/<name>/update', methods=['POST'])
@require_permission('manage_strategies')
def api_strategy_update(name):
    """更新策略参数"""
    data = request.get_json()
    result = engine.update_strategy(name, data)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategies/stats', methods=['GET'])
@require_auth
def api_strategy_stats():
    """获取策略信号统计"""
    days = request.args.get('days', 7, type=int)
    result = engine.get_strategy_stats(days)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategy/config', methods=['GET'])
@require_auth
def api_strategy_config():
    """获取策略配置"""
    result = engine.get_strategy_mode_config()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/strategy/config', methods=['POST'])
@require_permission('manage_strategies')
def api_strategy_config_update():
    """更新策略配置"""
    data = request.get_json()
    result = engine.update_strategy_mode_config(data)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/signal/execute', methods=['POST'])
@require_permission('manage_strategies')
def api_signal_execute():
    """执行交易信号"""
    data = request.get_json()
    result = engine.execute_signal(
        symbol=data.get('symbol', ''),
        action=data.get('action', ''),
        price=data.get('price', 0),
        confidence=data.get('confidence', 0.5),
        reason=data.get('reason', '')
    )
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/position/close', methods=['POST'])
@require_permission('manage_strategies')
def api_position_close():
    """平仓指定交易对"""
    data = request.get_json()
    result = engine.close_position(data.get('symbol', ''))
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/position/close_all', methods=['POST'])
@require_permission('manage_strategies')
def api_position_close_all():
    """平掉所有持仓"""
    result = engine.close_all_positions()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/trades', methods=['GET'])
@require_auth
def api_trades():
    """获取交易记录"""
    limit = request.args.get('limit', 100, type=int)
    offset = request.args.get('offset', 0, type=int)
    symbol = request.args.get('symbol', '')
    side = request.args.get('side', '')
    status = request.args.get('status', '')
    result = engine.get_trades(limit=limit, offset=offset, symbol=symbol, side=side, status=status)
    if result is None:
        return jsonify({'success': False, 'data': [], 'total': 0, 'error': '核心引擎未连接'})
    return jsonify(result)

@app.route('/api/signals', methods=['GET'])
@require_auth
def api_signals():
    """获取信号记录"""
    limit = request.args.get('limit', 100, type=int)
    offset = request.args.get('offset', 0, type=int)
    result = engine.get_signals(limit=limit, offset=offset)
    if result is None:
        return jsonify({'success': False, 'data': [], 'total': 0, 'error': '核心引擎未连接'})
    return jsonify(result)

@app.route('/api/ohlcv', methods=['GET'])
@require_auth
def api_ohlcv():
    """获取K线数据"""
    symbol = request.args.get('symbol', 'BTC/USDT')
    timeframe = request.args.get('timeframe', '1h')
    limit = request.args.get('limit', 200, type=int)
    result = engine.get_ohlcv(symbol=symbol, timeframe=timeframe, limit=limit)
    if result is None:
        return jsonify({'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/markets', methods=['GET'])
@require_auth
def api_markets():
    """获取交易对列表"""
    quote = request.args.get('quote', 'USDT')
    active_only = request.args.get('active_only', 'true').lower() == 'true'
    result = engine.get_markets(quote=quote, active_only=active_only)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/markets/search', methods=['GET'])
@require_auth
def api_markets_search():
    """搜索交易对"""
    q = request.args.get('q', '').upper().strip()
    quote = request.args.get('quote', 'USDT')
    active_only = request.args.get('active_only', 'true').lower() == 'true'
    if not q:
        return jsonify({'success': False, 'error': '请提供搜索关键词'})
    result = engine.search_markets(q=q, quote=quote, active_only=active_only)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/markets/price', methods=['GET'])
@require_auth
def api_market_price():
    """获取交易对价格"""
    symbol = request.args.get('symbol', 'BTC/USDT')
    result = engine.get_market_price(symbol=symbol)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/backtest/run', methods=['POST'])
@require_auth
def api_backtest_run():
    """运行回测"""
    data = request.get_json()
    result = engine.run_backtest(data)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/backtest/params', methods=['GET'])
@require_auth
def api_backtest_params():
    """获取回测参数"""
    result = engine.get_backtest_params()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/signal_logs', methods=['GET'])
@require_auth
def api_signal_logs():
    """获取信号日志"""
    limit = request.args.get('limit', 100, type=int)
    result = engine.get_signal_logs(limit=limit)
    if result is None:
        return jsonify({'success': False, 'data': [], 'error': '核心引擎未连接'})
    return jsonify(result)

@app.route('/api/settings', methods=['GET'])
@require_permission('manage_settings')
def api_settings():
    """获取系统设置"""
    result = engine.get_settings()
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

@app.route('/api/settings', methods=['POST'])
@require_permission('manage_settings')
def api_settings_update():
    """更新系统设置"""
    data = request.get_json()
    result = engine.update_settings(data)
    if result is None:
        return jsonify({'success': False, 'error': '核心引擎未连接'}), 503
    return jsonify(result)

# ==================== WebSocket 实时推送 ====================

_broadcast_running = False
_broadcast_thread = None


def broadcast_dashboard_loop():
    """定期从引擎获取数据并广播给前端"""
    global _broadcast_running
    _broadcast_running = True
    logger.info('[WebSocket] 仪表盘广播线程已启动')

    while _broadcast_running:
        try:
            dashboard_data = engine.get_dashboard()
            if dashboard_data:
                socketio.emit('dashboard_update', dashboard_data)
            time.sleep(5)
        except Exception as e:
            logger.error(f'[WebSocket] 广播出错: {e}')
            time.sleep(5)


def broadcast_signal_logs_loop():
    """定期从引擎获取信号日志并广播"""
    global _broadcast_running
    while _broadcast_running:
        try:
            logs = engine.get_signal_logs(limit=10)
            if logs and logs.get('success') and logs.get('data'):
                for log_entry in logs['data']:
                    socketio.emit('signal_log_update', log_entry)
            time.sleep(3)
        except Exception as e:
            logger.error(f'[WebSocket] 信号日志广播出错: {e}')
            time.sleep(3)


def broadcast_trade_updates_loop():
    """定期从引擎获取交易记录并广播"""
    global _broadcast_running
    last_trade_count = 0
    while _broadcast_running:
        try:
            trades = engine.get_trades(limit=5)
            if trades and trades.get('success') and trades.get('data'):
                current_count = trades.get('total', 0)
                if current_count > last_trade_count:
                    # 有新交易产生
                    for trade in trades['data']:
                        socketio.emit('trade_update', trade)
                    last_trade_count = current_count
            time.sleep(2)
        except Exception as e:
            logger.error(f'[WebSocket] 交易广播出错: {e}')
            time.sleep(2)


def broadcast_signal_updates_loop():
    """定期从引擎获取信号并广播"""
    global _broadcast_running
    last_signal_count = 0
    while _broadcast_running:
        try:
            signals = engine.get_signals(limit=5)
            if signals and signals.get('success') and signals.get('data'):
                current_count = signals.get('total', 0)
                if current_count > last_signal_count:
                    for signal in signals['data']:
                        socketio.emit('signal_update', signal)
                    last_signal_count = current_count
            time.sleep(2)
        except Exception as e:
            logger.error(f'[WebSocket] 信号广播出错: {e}')
            time.sleep(2)


@socketio.on('connect')
def handle_connect():
    """WebSocket连接事件"""
    logger.info(f'[WebSocket] 客户端已连接')


@socketio.on('disconnect')
def handle_disconnect():
    """WebSocket断开事件"""
    logger.info(f'[WebSocket] 客户端已断开')


@socketio.on('heartbeat')
def handle_heartbeat(data):
    """心跳"""
    emit('heartbeat_ack', {'timestamp': time.time()})


# ==================== 主入口 ====================


def start_broadcast_threads():
    """启动所有广播线程"""
    threads = [
        threading.Thread(target=broadcast_dashboard_loop, daemon=True),
        threading.Thread(target=broadcast_signal_logs_loop, daemon=True),
        threading.Thread(target=broadcast_trade_updates_loop, daemon=True),
        threading.Thread(target=broadcast_signal_updates_loop, daemon=True),
    ]
    for t in threads:
        t.start()
    logger.info('[WebAdmin] 所有广播线程已启动')


if __name__ == '__main__':
    import argparse
    import socket as sock_module

    parser = argparse.ArgumentParser(description='Web管理后台')
    parser.add_argument('--host', default='0.0.0.0', help='监听地址')
    parser.add_argument('--port', type=int, default=5000, help='监听端口')
    parser.add_argument('--debug', action='store_true', help='调试模式')
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("🌐 Web管理后台启动中...")
    logger.info(f"📡 监听地址: {args.host}:{args.port}")
    logger.info(f"⚙️  引擎地址: {engine.base_url}")
    logger.info("=" * 60)

    # 检查引擎连接
    if engine.is_connected():
        logger.info("✅ 核心引擎已连接")
    else:
        logger.warning("⚠️ 核心引擎未连接，将以离线模式运行")

    # 启动广播线程
    start_broadcast_threads()

    # 检测端口可用性
    actual_port = args.port
    host = args.host
    for attempt in range(10):
        test_sock = sock_module.socket(sock_module.AF_INET, sock_module.SOCK_STREAM)
        try:
            test_sock.bind((host, actual_port))
            test_sock.close()
            break
        except OSError:
            test_sock.close()
            logger.warning(f"⚠️ 端口 {actual_port} 已被占用，尝试下一个端口...")
            actual_port = args.port + (attempt + 1)
    else:
        logger.warning("⚠️ 无法找到可用端口，将由系统自动分配")
        actual_port = 0

    logger.info(f"🌐 Web管理页面: http://{host}:{actual_port}")
    socketio.run(app, host=host, port=actual_port, debug=args.debug, allow_unsafe_werkzeug=True)