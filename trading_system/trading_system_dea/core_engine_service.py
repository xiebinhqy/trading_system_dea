"""
核心引擎服务 - 独立进程运行，通过HTTP API与Web管理后台通信
实现Web管理后台与核心引擎的进程隔离，避免后台任务阻塞Web请求

启动方式: python core_engine_service.py [--port 5001] [--host 0.0.0.0]
"""
import os
import sys
import json
import time
import threading
import logging
from flask import Flask, jsonify, request
from dotenv import load_dotenv

# 加载环境变量
load_dotenv()

# 配置日志
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(name)s] %(levelname)s: %(message)s',
    handlers=[
        logging.StreamHandler(sys.stdout),
        logging.FileHandler('data/core_engine.log', encoding='utf-8')
    ]
)
logger = logging.getLogger('CoreEngine')

# 确保data目录存在
os.makedirs('data', exist_ok=True)

app = Flask(__name__)

# ==================== 全局组件实例 ====================
_exchange = None
_risk_manager = None
_order_executor = None
_strategy_manager = None
_initialized = False
_initialization_lock = threading.Lock()


def initialize_components():
    """初始化所有核心组件"""
    global _exchange, _risk_manager, _order_executor, _strategy_manager, _initialized

    with _initialization_lock:
        if _initialized:
            logger.info("[CoreEngine] 组件已初始化，跳过")
            return True

        try:
            logger.info("[CoreEngine] 正在初始化核心组件...")

            # 导入核心模块
            from trading_core.exchange_client import get_exchange_client
            from trading_core.risk_manager import get_risk_manager
            from trading_core.order_executor import get_order_executor
            from trading_core.strategy_engine_adapter import (get_strategy_manager,
                                                              StrategyConfig)
            from strategy.strategy_engine import StrategyManager

            # 初始化交易所
            logger.info("[CoreEngine] 初始化交易所客户端...")
            _exchange = get_exchange_client()
            if _exchange is None:
                logger.error("[CoreEngine] 交易所客户端初始化失败")
                return False

            # 初始化风控
            logger.info("[CoreEngine] 初始化风险控制器...")
            _risk_manager = get_risk_manager()
            if _risk_manager is None:
                logger.error("[CoreEngine] 风控初始化失败")
                return False

            # 初始化订单执行器
            logger.info("[CoreEngine] 初始化订单执行器...")
            _order_executor = get_order_executor()
            if _order_executor is None:
                logger.error("[CoreEngine] 订单执行器初始化失败")
                return False

            # 初始化策略管理器
            logger.info("[CoreEngine] 初始化策略管理器...")
            _strategy_manager = get_strategy_manager(_exchange, _risk_manager, _order_executor)
            if _strategy_manager is None:
                logger.error("[CoreEngine] 策略管理器初始化失败")
                return False

            # 注册默认策略
            if 'MA99_MTF' not in _strategy_manager.strategies:
                config = StrategyConfig(
                    name='MA99_MTF',
                    strategy_type='ma99_mtf',
                    symbols=['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT',
                             'ADA/USDT', 'AVAX/USDT', 'LINK/USDT', 'DOGE/USDT', 'DOT/USDT'],
                    timeframes=['15m', '1h', '4h'],
                    enabled=True,
                    params={},
                    max_positions=1,
                    position_size_usdt=float(os.getenv('MAX_POSITION_USDT', 50))
                )
                _strategy_manager.register_strategy(config)
                logger.info("[CoreEngine] 默认策略 MA99_MTF 已注册")

            _initialized = True
            logger.info("[CoreEngine] ✅ 所有核心组件初始化完成")
            return True

        except Exception as e:
            logger.error(f"[CoreEngine] ❌ 组件初始化失败: {e}")
            import traceback
            logger.error(traceback.format_exc())
            return False


# ==================== 健康检查 ====================

@app.route('/health', methods=['GET'])
def health():
    """健康检查端点"""
    global _initialized
    status = {
        'status': 'ok' if _initialized else 'initializing',
        'initialized': _initialized,
        'exchange_connected': _exchange.is_connected() if _exchange else False,
        'auto_trading': _order_executor.auto_trading if _order_executor else False,
        'strategy_running': _strategy_manager._running if _strategy_manager else False,
        'timestamp': time.time()
    }
    return jsonify(status)


# ==================== 状态查询 API ====================

@app.route('/api/status', methods=['GET'])
def get_status():
    """获取系统完整状态"""
    global _exchange, _risk_manager, _order_executor, _strategy_manager, _initialized

    if not _initialized:
        return jsonify({'error': '核心引擎未初始化'}), 503

    try:
        balance = _exchange.get_balance() if _exchange else {}
        positions = _exchange.get_positions() if _exchange else []
        risk_status = _risk_manager.get_status() if _risk_manager else {}
        strategy_status = _strategy_manager.get_status() if _strategy_manager else {}
        executor_status = _order_executor.get_status() if _order_executor else {'auto_trading': False}

        total_unrealized = sum(p.get('unrealized_pnl', 0) for p in positions)
        balance_amount = balance.get('total_usdt', 0) if isinstance(balance, dict) else 0

        if risk_status is not None:
            risk_status['current_positions_count'] = len(positions)

        return jsonify({
            'balance': balance_amount,
            'unrealized_pnl': round(total_unrealized, 2),
            'daily_pnl': risk_status.get('daily_pnl', 0) if risk_status else 0,
            'positions': positions,
            'auto_trading': executor_status.get('auto_trading', False) if executor_status else False,
            'risk': risk_status or {},
            'strategy': strategy_status or {},
            'exchange_connected': _exchange.is_connected() if _exchange else False,
            'timestamp': time.time()
        })
    except Exception as e:
        logger.error(f"获取状态失败: {e}")
        return jsonify({'error': str(e)}), 500


@app.route('/api/balance', methods=['GET'])
def get_balance():
    """获取账户余额"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'error': '引擎未初始化'}), 503
    try:
        balance = _exchange.get_balance()
        return jsonify({'success': True, 'data': balance})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/positions', methods=['GET'])
def get_positions():
    """获取当前持仓"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'error': '引擎未初始化'}), 503
    try:
        positions = _exchange.get_positions()
        return jsonify({'success': True, 'data': positions})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/connection_status', methods=['GET'])
def get_connection_status():
    """获取连接状态"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'connected': False, 'error': '引擎未初始化'})
    try:
        status = _exchange.get_connection_status()
        return jsonify({'success': True, 'data': status})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)})


# ==================== 交易控制 API ====================

@app.route('/api/trading/start', methods=['POST'])
def start_trading():
    """启动自动交易"""
    global _order_executor
    if not _initialized or _order_executor is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        _order_executor.start_auto_trading()
        logger.info("[API] ✅ 自动交易已启动")
        return jsonify({'success': True, 'message': '自动交易已启动'})
    except Exception as e:
        logger.error(f"[API] 启动自动交易失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/trading/stop', methods=['POST'])
def stop_trading():
    """停止自动交易"""
    global _order_executor
    if not _initialized or _order_executor is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        _order_executor.stop_auto_trading()
        logger.info("[API] ✅ 自动交易已停止")
        return jsonify({'success': True, 'message': '自动交易已停止'})
    except Exception as e:
        logger.error(f"[API] 停止自动交易失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/trading/emergency_stop', methods=['POST'])
def emergency_stop():
    """紧急停止 - 平掉所有持仓"""
    global _order_executor
    if not _initialized or _order_executor is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        success = _order_executor.emergency_stop()
        logger.info(f"[API] {'✅' if success else '❌'} 紧急停止完成")
        return jsonify({'success': success, 'message': '紧急停止完成' if success else '紧急停止失败'})
    except Exception as e:
        logger.error(f"[API] 紧急停止失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 策略控制 API ====================

@app.route('/api/strategies/engine/start', methods=['POST'])
def start_strategy_engine():
    """启动策略引擎"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        if _strategy_manager._running:
            return jsonify({'success': True, 'message': '策略引擎已在运行中'})

        _strategy_manager.start(interval=60)
        _strategy_manager.start_all()

        if _strategy_manager._running:
            logger.info("[API] ✅ 策略引擎已启动")
            return jsonify({'success': True, 'message': '策略引擎已启动'})
        else:
            return jsonify({'success': False, 'error': '策略引擎启动失败'})
    except Exception as e:
        logger.error(f"[API] 启动策略引擎失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/strategies/engine/stop', methods=['POST'])
def stop_strategy_engine():
    """停止策略引擎"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        _strategy_manager.stop()
        logger.info("[API] ✅ 策略引擎已停止")
        return jsonify({'success': True, 'message': '策略引擎已停止'})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/strategies', methods=['GET'])
def get_strategies():
    """获取策略状态"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        status = _strategy_manager.get_status()
        from trading_core.strategy_engine_adapter import SYMBOLS, TIMEFRAMES
        status['monitored_symbols'] = SYMBOLS
        status['monitored_timeframes'] = TIMEFRAMES
        status['scan_interval'] = 60
        return jsonify({'success': True, 'data': status})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/strategies/<name>/start', methods=['POST'])
def start_strategy(name):
    """启动指定策略"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        success = _strategy_manager.start_strategy(name)
        return jsonify({'success': success, 'message': f'策略 {name} 已启动' if success else f'启动失败'})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/strategies/<name>/stop', methods=['POST'])
def stop_strategy(name):
    """停止指定策略"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        success = _strategy_manager.stop_strategy(name)
        return jsonify({'success': success, 'message': f'策略 {name} 已停止' if success else f'停止失败'})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 信号执行 API ====================

@app.route('/api/signal/execute', methods=['POST'])
def execute_signal():
    """执行交易信号"""
    global _order_executor, _risk_manager
    if not _initialized or _order_executor is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        data = request.get_json()
        if not data or 'symbol' not in data or 'action' not in data:
            return jsonify({'success': False, 'error': '缺少必要参数'})

        symbol = data['symbol']
        action = data['action']  # 'open_long', 'open_short', 'close_long', 'close_short'
        price = data.get('price', 0)
        confidence = data.get('confidence', 0.5)
        reason = data.get('reason', '')

        # 执行前检查风控
        if _risk_manager and not _risk_manager.can_open_position():
            logger.warning(f"[API] 风控阻止开仓: {symbol}")
            return jsonify({'success': False, 'error': '风控限制，无法开仓'})

        result = _order_executor.execute_signal(
            symbol=symbol,
            action=action,
            price=price,
            confidence=confidence,
            reason=reason
        )

        if result:
            logger.info(f"[API] ✅ 信号执行成功: {symbol} {action}")
            return jsonify({'success': True, 'message': '信号已执行', 'data': result})
        else:
            return jsonify({'success': False, 'error': '信号执行失败'})
    except Exception as e:
        logger.error(f"[API] 执行信号失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/position/close', methods=['POST'])
def close_position():
    """平仓指定交易对"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        data = request.get_json()
        symbol = data.get('symbol', '')
        if not symbol:
            return jsonify({'success': False, 'error': '缺少交易对'})
        success = _exchange.close_position(symbol)
        return jsonify({'success': success, 'message': f'平仓{"成功" if success else "失败"}: {symbol}'})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/position/close_all', methods=['POST'])
def close_all_positions():
    """平掉所有持仓"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        success = _exchange.close_all_positions()
        return jsonify({'success': success, 'message': '全部平仓完成' if success else '部分平仓失败'})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 交易记录 API ====================

@app.route('/api/trades', methods=['GET'])
def get_trades():
    """获取交易记录"""
    global _order_executor
    if not _initialized or _order_executor is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        limit = request.args.get('limit', 100, type=int)
        offset = request.args.get('offset', 0, type=int)
        symbol = request.args.get('symbol', '')
        side = request.args.get('side', '')
        status = request.args.get('status', '')

        trades = _order_executor.get_recent_trades(limit + offset)

        # 筛选
        if symbol:
            trades = [t for t in trades if symbol.upper() in t.get('symbol', '').upper()]
        if side:
            trades = [t for t in trades if t.get('side', '').upper() == side.upper()]
        if status:
            trades = [t for t in trades if t.get('status', '').lower() == status.lower()]

        total = len(trades)
        trades = trades[offset:offset + limit]

        return jsonify({
            'success': True,
            'data': trades,
            'total': total,
            'offset': offset,
            'limit': limit
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/signals', methods=['GET'])
def get_signals():
    """获取信号记录"""
    global _order_executor
    if not _initialized or _order_executor is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        limit = request.args.get('limit', 100, type=int)
        offset = request.args.get('offset', 0, type=int)
        signals = _order_executor.get_recent_signals(limit + offset)
        total = len(signals)
        signals = signals[offset:offset + limit]
        return jsonify({
            'success': True,
            'data': signals,
            'total': total,
            'offset': offset,
            'limit': limit
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== K线数据 API ====================

@app.route('/api/ohlcv', methods=['GET'])
def get_ohlcv():
    """获取K线数据"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'error': '引擎未初始化'}), 503
    try:
        symbol = request.args.get('symbol', 'BTC/USDT')
        timeframe = request.args.get('timeframe', '1h')
        limit = request.args.get('limit', 200, type=int)
        ohlcv = _exchange.get_ohlcv(symbol, timeframe=timeframe, limit=limit)
        if ohlcv is None:
            return jsonify({'error': '获取K线数据失败'})
        return jsonify({'ohlcv': ohlcv})
    except Exception as e:
        logger.error(f"获取K线数据失败: {e}")
        return jsonify({'error': str(e)}), 500


# ==================== 交易对查询 API ====================

@app.route('/api/markets', methods=['GET'])
def get_markets():
    """获取所有可交易交易对列表"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        quote = request.args.get('quote', 'USDT')
        active_only = request.args.get('active_only', 'true').lower() == 'true'
        symbols = _exchange.get_symbols(quote_currency=quote, active_only=active_only)
        return jsonify({'success': True, 'data': symbols, 'total': len(symbols)})
    except Exception as e:
        logger.error(f"获取交易对列表失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/markets/search', methods=['GET'])
def search_markets():
    """搜索交易对"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        q = request.args.get('q', '').upper().strip()
        quote = request.args.get('quote', 'USDT')
        active_only = request.args.get('active_only', 'true').lower() == 'true'
        if not q:
            return jsonify({'success': False, 'error': '请提供搜索关键词'})
        symbols = _exchange.get_symbols(quote_currency=quote, active_only=active_only)
        results = [s for s in symbols if q in s]
        return jsonify({'success': True, 'data': results, 'total': len(results), 'keyword': q})
    except Exception as e:
        logger.error(f"搜索交易对失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/markets/price', methods=['GET'])
def get_market_price():
    """获取指定交易对的当前价格"""
    global _exchange
    if not _initialized or _exchange is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        symbol = request.args.get('symbol', 'BTC/USDT')
        price = _exchange.get_current_price(symbol)
        if price is None:
            return jsonify({'success': False, 'error': f'获取 {symbol} 价格失败'})
        return jsonify({'success': True, 'symbol': symbol, 'price': price})
    except Exception as e:
        logger.error(f"获取交易对价格失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 策略更新 API ====================

@app.route('/api/strategies/<name>/update', methods=['POST'])
def update_strategy(name):
    """更新策略参数"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        data = request.get_json()
        config = _strategy_manager.configs.get(name)
        if config is None:
            return jsonify({'success': False, 'error': f'策略 {name} 不存在'})
        if 'symbols' in data:
            config.symbols = data['symbols']
        if 'timeframes' in data:
            config.timeframes = data['timeframes']
        if 'position_size_usdt' in data:
            config.position_size_usdt = float(data['position_size_usdt'])
        if 'max_positions' in data:
            config.max_positions = int(data['max_positions'])
        if 'enabled' in data:
            config.enabled = bool(data['enabled'])
        if 'params' in data:
            config.params.update(data['params'])
        return jsonify({'success': True, 'message': f'策略 {name} 已更新'})
    except Exception as e:
        logger.error(f"更新策略失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/strategies/stats', methods=['GET'])
def get_strategy_stats():
    """获取策略信号统计"""
    global _strategy_manager
    if not _initialized or _strategy_manager is None:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        days = request.args.get('days', 7, type=int)
        stats = _strategy_manager.get_signal_stats(days)
        return jsonify({'success': True, 'data': stats})
    except Exception as e:
        logger.error(f"获取策略统计失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 策略配置管理 API ====================

@app.route('/api/strategy/config', methods=['GET'])
def get_strategy_mode_config():
    """获取策略配置（模式、共识策略等）"""
    try:
        config_path = os.path.join('data', 'strategy_config.json')
        default_config = {
            'mode': 'single',
            'singleStrategy': 'MA99_MTF',
            'consensusStrategies': ['MA99_MTF'],
            'consensusThreshold': 0.66
        }
        if os.path.exists(config_path):
            with open(config_path, 'r', encoding='utf-8') as f:
                config = json.load(f)
                return jsonify({'success': True, 'data': {**default_config, **config}})
        return jsonify({'success': True, 'data': default_config})
    except Exception as e:
        logger.error(f"获取策略配置失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/strategy/config', methods=['POST'])
def update_strategy_mode_config():
    """更新策略配置"""
    try:
        data = request.get_json()
        if not data or 'mode' not in data:
            return jsonify({'success': False, 'error': '缺少必要参数'})
        config_path = os.path.join('data', 'strategy_config.json')
        os.makedirs(os.path.dirname(config_path), exist_ok=True)
        with open(config_path, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        logger.info(f"[API] ✅ 策略配置已更新: {data.get('mode')} 模式")
        return jsonify({'success': True, 'message': '策略配置已保存'})
    except Exception as e:
        logger.error(f"更新策略配置失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 回测 API ====================

@app.route('/api/backtest/run', methods=['POST'])
def run_backtest():
    """运行策略回测"""
    global _exchange
    if not _initialized:
        return jsonify({'success': False, 'error': '引擎未初始化'}), 503
    try:
        data = request.get_json()
        symbol = data.get('symbol', 'BTC/USDT')
        timeframe = data.get('timeframe', '1h')
        days = data.get('days', 30)
        initial_balance = data.get('initial_balance', 1000.0)
        stop_loss = data.get('stop_loss', 2.0) / 100.0
        take_profit = data.get('take_profit', 4.0) / 100.0
        position_size_pct = data.get('position_size_pct', 0.1)

        from trading_core.backtest_engine import run_backtest as _run_backtest
        result = _run_backtest(
            symbol=symbol, timeframe=timeframe, days=days,
            initial_balance=initial_balance, stop_loss_pct=stop_loss,
            take_profit_pct=take_profit, position_size_pct=position_size_pct
        )
        return jsonify(result)
    except Exception as e:
        logger.error(f"执行回测失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/backtest/params', methods=['GET'])
def get_backtest_params():
    """获取回测支持的可选参数"""
    return jsonify({
        'success': True,
        'data': {
            'symbols': ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT',
                        'ADA/USDT', 'AVAX/USDT', 'LINK/USDT', 'DOGE/USDT', 'DOT/USDT'],
            'timeframes': ['15m', '1h', '4h'],
            'days_options': [7, 14, 30, 60, 90],
            'defaults': {
                'initial_balance': 1000.0,
                'stop_loss': 2.0,
                'take_profit': 4.0,
                'position_size_pct': 0.1
            }
        }
    })


# ==================== 信号日志 API ====================

@app.route('/api/signal_logs', methods=['GET'])
def get_signal_logs():
    """获取策略监控信号日志"""
    try:
        limit = request.args.get('limit', 100, type=int)
        log_file = os.path.join('data', 'trade_signals.json')
        logs = []
        if os.path.exists(log_file):
            with open(log_file, 'r', encoding='utf-8') as f:
                for line in f:
                    line = line.strip()
                    if line:
                        try:
                            log_entry = json.loads(line)
                            if 'event_type' in log_entry:
                                logs.append(log_entry)
                        except json.JSONDecodeError:
                            continue
        logs = sorted(logs, key=lambda x: x.get('timestamp', ''), reverse=True)[:limit]
        return jsonify({'success': True, 'data': logs})
    except Exception as e:
        logger.error(f"获取信号日志失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 仪表盘数据 API ====================

@app.route('/api/dashboard', methods=['GET'])
def get_dashboard():
    """获取仪表盘数据（供前端使用）"""
    global _exchange, _risk_manager, _order_executor, _strategy_manager, _initialized
    if not _initialized:
        return jsonify({'error': '引擎未初始化'}), 503
    try:
        balance_data = _exchange.get_balance() if _exchange else {}
        positions = _exchange.get_positions() if _exchange else []
        risk_status = _risk_manager.get_status() if _risk_manager else {}
        executor_status = _order_executor.get_status() if _order_executor else {'auto_trading': False}

        balance = balance_data.get('total_usdt', 0) if isinstance(balance_data, dict) else 0
        total_unrealized = sum(p.get('unrealized_pnl', 0) for p in positions)
        daily_pnl = risk_status.get('daily_pnl', 0) if risk_status else 0

        if risk_status:
            risk_status['current_positions_count'] = len(positions)

        return jsonify({
            'balance': balance,
            'unrealized_pnl': round(total_unrealized, 2),
            'daily_pnl': daily_pnl,
            'positions': positions,
            'auto_trading': executor_status.get('auto_trading', False) if executor_status else False,
            'risk': risk_status or {},
            'timestamp': time.time()
        })
    except Exception as e:
        logger.error(f"获取仪表盘数据失败: {e}")
        return jsonify({'error': str(e)}), 500


# ==================== 设置管理 API ====================

@app.route('/api/settings', methods=['GET'])
def get_settings():
    """获取系统设置"""
    try:
        settings = {
            'api_key': os.getenv('BINANCE_API_KEY', ''),
            'api_secret': '***已设置***' if os.getenv('BINANCE_SECRET_KEY') else '',
            'telegram_token': '***已设置***' if os.getenv('TELEGRAM_BOT_TOKEN') else '',
            'telegram_chat_id': os.getenv('TELEGRAM_CHAT_ID', ''),
            'max_position_usdt': int(os.getenv('MAX_POSITION_USDT', 50)),
            'max_daily_loss_usdt': int(os.getenv('MAX_DAILY_LOSS_USDT', 50)),
            'default_leverage': int(os.getenv('DEFAULT_LEVERAGE', 3)),
            'max_positions_count': int(os.getenv('MAX_POSITIONS_COUNT', 1)),
            'stop_loss_percent': float(os.getenv('STOP_LOSS_PERCENT', 2)),
            'take_profit_percent': float(os.getenv('TAKE_PROFIT_PERCENT', 4)),
            'trailing_stop_percent': float(os.getenv('TRAILING_STOP_PERCENT', 1.0)),
            'email_enabled': os.getenv('EMAIL_ENABLED', 'false').lower() == 'true',
            'email_host': os.getenv('EMAIL_HOST', ''),
            'email_port': int(os.getenv('EMAIL_PORT', 587)),
            'email_user': os.getenv('EMAIL_USER', ''),
            'email_to': os.getenv('EMAIL_TO', ''),
            'proxy_url': os.getenv('PROXY_URL', ''),
        }
        return jsonify({'success': True, 'data': settings})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/settings', methods=['POST'])
def update_settings():
    """更新系统设置"""
    try:
        data = request.get_json()
        if not data:
            return jsonify({'success': False, 'error': '缺少参数'})

        # 更新环境变量（运行时生效）
        for key, env_name in [
            ('max_position_usdt', 'MAX_POSITION_USDT'),
            ('max_daily_loss_usdt', 'MAX_DAILY_LOSS_USDT'),
            ('default_leverage', 'DEFAULT_LEVERAGE'),
            ('max_positions_count', 'MAX_POSITIONS_COUNT'),
            ('stop_loss_percent', 'STOP_LOSS_PERCENT'),
            ('take_profit_percent', 'TAKE_PROFIT_PERCENT'),
            ('trailing_stop_percent', 'TRAILING_STOP_PERCENT'),
            ('email_enabled', 'EMAIL_ENABLED'),
            ('email_host', 'EMAIL_HOST'),
            ('email_port', 'EMAIL_PORT'),
            ('email_user', 'EMAIL_USER'),
            ('email_to', 'EMAIL_TO'),
            ('proxy_url', 'PROXY_URL'),
        ]:
            if key in data:
                os.environ[env_name] = str(data[key])

        # 更新API密钥（需要重新初始化交易所）
        if data.get('api_key'):
            os.environ['BINANCE_API_KEY'] = data['api_key']
        if data.get('api_secret'):
            os.environ['BINANCE_SECRET_KEY'] = data['api_secret']
        if data.get('telegram_token'):
            os.environ['TELEGRAM_BOT_TOKEN'] = data['telegram_token']
        if data.get('telegram_chat_id'):
            os.environ['TELEGRAM_CHAT_ID'] = data['telegram_chat_id']

        logger.info("[API] ✅ 设置已更新")
        return jsonify({'success': True, 'message': '设置已更新（部分设置需重启后完全生效）'})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 主入口 ====================

def start_background_tasks():
    """启动后台任务"""
    # 数据清理（启动时立即执行一次）
    try:
        from data_cleanup import get_data_cleanup
        cleanup = get_data_cleanup()
        logger.info("[CoreEngine] 执行启动时数据清理...")
        cleanup.cleanup_old_data()
        # 启动定时清理
        cleanup.start_auto_cleanup()
        logger.info("[CoreEngine] 数据清理守护线程已启动")
    except Exception as e:
        logger.warning(f"[CoreEngine] 数据清理启动失败（非关键）: {e}")

    # 状态广播线程（每5秒）
    def broadcast_status():
        while True:
            try:
                time.sleep(5)
            except Exception:
                time.sleep(5)

    t = threading.Thread(target=broadcast_status, daemon=True)
    t.start()
    logger.info("[CoreEngine] 后台状态广播线程已启动")


def main():
    """主入口"""
    import argparse

    parser = argparse.ArgumentParser(description='核心引擎服务')
    parser.add_argument('--host', default='127.0.0.1', help='监听地址')
    parser.add_argument('--port', type=int, default=5001, help='监听端口')
    parser.add_argument('--debug', action='store_true', help='调试模式')
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("🚀 核心引擎服务启动中...")
    logger.info(f"📡 监听地址: {args.host}:{args.port}")
    logger.info("=" * 60)

    # 初始化组件
    if not initialize_components():
        logger.warning("⚠️ 核心组件初始化失败，引擎将以降级模式运行")

    # 启动后台任务
    start_background_tasks()

    # 启动HTTP服务
    logger.info(f"✅ 核心引擎服务已启动: http://{args.host}:{args.port}")
    app.run(host=args.host, port=args.port, debug=args.debug, threaded=True)


if __name__ == '__main__':
    main()