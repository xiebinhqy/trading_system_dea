# 技术支持微信: deat_zhou
# 技术支持微信: deat_zhou
# 技术支持微信: deat_zhou
# 技术支持微信: deat_zhou

"""
核心引擎服务 - 交易系统的主控服务
"""
import argparse
import json
import logging
import os
import sys
import threading
import time
import hashlib
import hmac
import urllib.parse
import requests
from datetime import datetime, timedelta, timezone
from functools import wraps
from http.server import HTTPServer, BaseHTTPRequestHandler
from typing import Any, Optional

# 配置日志格式（使用纯ASCII，避免GBK编码问题）
class GbkSafeFormatter(logging.Formatter):
    """兼容GBK编码的日志格式化器，过滤掉emoji等无法编码的字符"""
    def format(self, record):
        msg = super().format(record)
        try:
            # 尝试用GBK编码，如果失败则替换不可编码字符
            msg.encode('gbk')
        except (UnicodeEncodeError, UnicodeDecodeError):
            # 替换所有非ASCII字符
            msg = msg.encode('gbk', errors='replace').decode('gbk')
        return msg

# 配置根日志
logger = logging.getLogger('CoreEngine')
logger.setLevel(logging.DEBUG)

# 控制台处理器
console_handler = logging.StreamHandler()
console_handler.setLevel(logging.DEBUG)
console_handler.setFormatter(GbkSafeFormatter(
    '%(asctime)s [%(name)s] %(levelname)s: %(message)s'
))
logger.addHandler(console_handler)

# 配置文件处理器
log_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'core_engine.log')
os.makedirs(os.path.dirname(log_file), exist_ok=True)
file_handler = logging.FileHandler(log_file, encoding='utf-8')
file_handler.setLevel(logging.DEBUG)
file_handler.setFormatter(logging.Formatter(
    '%(asctime)s [%(name)s] %(levelname)s: %(message)s'
))
logger.addHandler(file_handler)

# 全局状态
engine_state = {
    'initialized': False,
    'exchange_connected': False,
    'strategy_running': False,
    'auto_trading': False,
    'status': 'initializing'
}

# 全局组件引用
_exchange = None
_risk_manager = None
_order_executor = None
_strategy_manager = None
_ai_decision_logger = None
_notifier = None
_computation_cache = None
_cleanup = None
_session_manager = None  # 会话管理器（多交易所支持）

# ---- 仪表盘缓存 ----
_dashboard_cache = {
    'data': None,
    'timestamp': 0,
    'lock': threading.Lock()
}
_DASHBOARD_CACHE_TTL = 2  # 秒


def initialize_components():
    """初始化所有核心组件"""
    global _exchange, _risk_manager, _order_executor, _strategy_manager
    global _ai_decision_logger, _notifier, _computation_cache, _cleanup
    global _session_manager

    try:
        logger.info("[CoreEngine] 正在初始化核心组件...")

        # 导入配置
        try:
            import config
            logger.info("[CoreEngine] 配置加载成功")
        except Exception as e:
            logger.error(f"[CoreEngine] 配置加载失败: {e}")
            return False

        # 导入核心模块
        from trading_core.exchange_client import get_exchange_client
        from trading_core.risk_manager import get_risk_manager
        from trading_core.order_executor import get_order_executor
        from trading_core.strategy_engine_adapter import (get_strategy_manager,
                                                          StrategyConfig)
        from strategy.strategies import StrategyManager
        from trading_core.session_manager import SessionManager
        from trading_core.event_bus import get_event_bus

        # ==================== 初始化会话管理器（多交易所） ====================
        logger.info("[CoreEngine] 初始化会话管理器...")
        _session_manager = SessionManager()
        init_results = _session_manager.initialize_all()
        
        connected_exchanges = [ex for ex, ok in init_results.items() if ok]
        failed_exchanges = [ex for ex, ok in init_results.items() if not ok]
        logger.info(f"[CoreEngine] 交易所初始化结果: 成功={len(connected_exchanges)}, 失败={len(failed_exchanges)}")
        if failed_exchanges:
            logger.warning(f"[CoreEngine] 以下交易所初始化失败: {failed_exchanges}")
        
        # 获取默认交易所（OKX）会话中的 exchange_client
        okx_session = _session_manager.get_session('okx')
        if okx_session:
            _exchange = okx_session.exchange_client
            engine_state['exchange_connected'] = okx_session.is_connected()
            # 更新策略和自动交易状态（会话管理器已自动启动）
            status = okx_session.get_status()
            if status.get('strategy_running') or status.get('auto_trading'):
                engine_state['strategy_running'] = status.get('strategy_running', False)
                engine_state['auto_trading'] = status.get('auto_trading', False)
            logger.info(f"[CoreEngine] OKX 交易所连接状态: {engine_state['exchange_connected']}")
        else:
            logger.warning("[CoreEngine] OKX 会话不可用，降级为直接创建交易所客户端")
            _exchange = get_exchange_client()
            engine_state['exchange_connected'] = _exchange.is_connected() if _exchange else False
        
        # 如果 OKX 未连接，等待连接
        if _exchange and not engine_state['exchange_connected']:
            for i in range(30):
                if _exchange.is_connected():
                    engine_state['exchange_connected'] = True
                    logger.info("[CoreEngine] 交易所连接成功")
                    break
                logger.info(f"[CoreEngine] 等待交易所连接 ({i+1}/30)...")
                time.sleep(1)
            else:
                logger.warning("[CoreEngine] 交易所连接超时，以降级模式运行")

        # 初始化风控
        logger.info("[CoreEngine] 初始化风控管理器...")
        _risk_manager = get_risk_manager()
        if _risk_manager is None:
            logger.error("[CoreEngine] 风控管理器初始化失败")
            return False
        logger.info("[CoreEngine] 风控管理器初始化成功")

        # 初始化订单执行器（使用 OKX 交易所客户端）
        logger.info("[CoreEngine] 初始化订单执行器...")
        _order_executor = get_order_executor()
        if _order_executor is None:
            logger.error("[CoreEngine] 订单执行器初始化失败")
            return False
        logger.info("[CoreEngine] 订单执行器初始化成功")

        # 初始化 EventBus（事件总线，用于 WebSocket 数据驱动）
        _event_bus = get_event_bus()
        logger.info("[CoreEngine] 事件总线已初始化")

        # 初始化策略管理器（需要传入已初始化的组件）
        logger.info("[CoreEngine] 初始化策略管理器...")
        _strategy_manager = get_strategy_manager(
            exchange=_exchange,
            risk_manager=_risk_manager,
            order_executor=_order_executor,
            event_bus=_event_bus  # 传入 EventBus 实例，启用 WebSocket 数据驱动
        )
        if _strategy_manager is None:
            logger.error("[CoreEngine] 策略管理器初始化失败")
            return False
        logger.info("[CoreEngine] 策略管理器初始化成功")

        # 启用 WebSocket 数据驱动模式（EventBus 推送 K线数据到策略引擎）
        _strategy_manager.enable_ws_mode(True)
        logger.info("[CoreEngine] WebSocket 数据驱动模式已启用")

        # 初始化AI决策日志
        logger.info("[CoreEngine] 初始化AI决策日志...")
        from trading_core.ai_decision_logger import get_decision_logger
        _ai_decision_logger = get_decision_logger()
        if _ai_decision_logger is None:
            logger.warning("[CoreEngine] AI决策日志初始化失败，降级运行")
        else:
            logger.info("[CoreEngine] AI决策日志初始化成功")

        # 初始化通知器
        logger.info("[CoreEngine] 初始化通知器...")
        from trading_core.notifier import get_notifier
        _notifier = get_notifier()
        if _notifier is None:
            logger.warning("[CoreEngine] 通知器初始化失败，降级运行")
        else:
            logger.info("[CoreEngine] 通知器初始化成功")

        # 初始化计算缓存
        logger.info("[CoreEngine] 初始化计算缓存...")
        from trading_core.computation_cache import get_cache
        _computation_cache = get_cache()
        if _computation_cache is None:
            logger.warning("[CoreEngine] 计算缓存初始化失败，降级运行")
        else:
            logger.info("[CoreEngine] 计算缓存初始化成功")

        # 初始化数据清理
        logger.info("[CoreEngine] 初始化数据清理...")
        from data_cleanup import DataCleanup
        _cleanup = DataCleanup()
        logger.info("[CoreEngine] 数据清理初始化成功")

        engine_state['initialized'] = True
        engine_state['status'] = 'running'
        logger.info("[CoreEngine] 所有组件初始化完成")
        return True

    except Exception as e:
        logger.error(f"[CoreEngine] 组件初始化失败: {e}")
        logger.exception(e)
        return False


def get_session_manager() -> Optional[Any]:
    """获取会话管理器实例"""
    return _session_manager


# ============ HTTP API 处理 ============

# 简单的API密钥验证
API_KEY = os.environ.get('ENGINE_API_KEY', '')
API_SECRET = os.environ.get('ENGINE_API_SECRET', '')


def require_auth(func):
    """API认证装饰器"""
    @wraps(func)
    def wrapper(self, *args, **kwargs):
        if not API_KEY:
            return func(self, *args, **kwargs)
        auth_header = self.headers.get('Authorization', '')
        if auth_header.startswith('Bearer '):
            token = auth_header[7:]
            # 简单验证：token = md5(api_key + ":" + secret)
            expected = hashlib.md5(
                f"{API_KEY}:{API_SECRET}".encode()
            ).hexdigest()
            if token == expected:
                return func(self, *args, **kwargs)
        self.send_response(401)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'error': 'Unauthorized'}).encode())
    return wrapper


class APIHandler(BaseHTTPRequestHandler):
    """HTTP API处理器"""

    def log_message(self, format, *args):
        """重写日志方法，使用logger"""
        logger.info(f"[API] {self.client_address[0]} - {format % args}")

    def _send_json(self, data, status=200):
        """发送JSON响应"""
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()
        self.wfile.write(json.dumps(data, ensure_ascii=False).encode('utf-8'))

    def do_OPTIONS(self):
        """处理CORS预检请求"""
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()

    def do_GET(self):
        """处理GET请求"""
        import urllib.parse
        path = self.path.split('?')[0]
        params = {}
        if '?' in self.path:
            for param in self.path.split('?')[1].split('&'):
                if '=' in param:
                    k, v = param.split('=', 1)
                    params[k] = urllib.parse.unquote(v)  # 解码 URL 编码（如 %2F -> /）

        if path == '/health' or path == '/api/health':
            self._handle_health()
        elif path == '/api/dashboard':
            self._handle_dashboard()
        elif path == '/api/signals':
            self._handle_signals(params)
        elif path == '/api/trades':
            self._handle_trades(params)
        elif path == '/api/signal_logs':
            self._handle_signal_logs(params)
        elif path == '/api/status':
            self._handle_status()
        elif path == '/api/balance':
            self._handle_balance()
        elif path == '/api/positions':
            self._handle_positions()
        elif path == '/api/trading/orders':
            self._handle_trading_orders(params)
        elif path == '/api/ohlcv':
            self._handle_ohlcv(params)
        elif path == '/api/ticker/all':
            self._handle_ticker_all(params)
        elif path == '/api/markets':
            self._handle_markets(params)
        elif path == '/api/markets/search':
            self._handle_markets_search(params)
        elif path == '/api/markets/price':
            self._handle_market_price(params)
        elif path == '/api/connection_status':
            self._handle_connection_status()
        elif path == '/api/risk/metrics':
            self._handle_risk_metrics()
        elif path == '/api/analytics/pnl':
            self._handle_analytics_pnl()
        elif path == '/api/analytics/stats':
            self._handle_analytics_stats()
        elif path == '/api/strategy/config':
            self._handle_strategy_config()
        elif path == '/api/strategy/config/detail':
            self._handle_strategy_config_detail()
        elif path.startswith('/api/trading/cancel/'):
            # 提取 order_id: /api/trading/cancel/<order_id>
            order_id = path.split('/api/trading/cancel/')[1].split('?')[0] if '/api/trading/cancel/' in path else ''
            self._handle_trading_cancel(order_id)
        elif path == '/api/paper_trading/status':
            self._handle_paper_trading_status()
        elif path == '/api/backtest':
            self._handle_backtest(params)
        elif path == '/api/backtest/multi':
            self._handle_backtest_multi(params)
        elif path == '/api/backtest/grid':
            self._handle_backtest_grid(params)
        elif path == '/api/backtest/monte':
            self._handle_backtest_monte(params)
        elif path == '/api/backtest/equity_curve':
            self._handle_backtest_equity(params)
        elif path == '/api/strategies':
            self._handle_strategies(params)
        elif path == '/api/settings':
            self._handle_settings()
        else:
            self._send_json({'error': 'Not Found'}, 404)

    def do_POST(self):
        """处理POST请求"""
        path = self.path.split('?')[0]
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length).decode('utf-8') if content_length else '{}'
        try:
            data = json.loads(body)
        except json.JSONDecodeError:
            data = {}

        if path == '/api/trade':
            self._handle_trade(data)
        elif path == '/api/strategy/start':
            self._handle_start_strategy(data)
        elif path == '/api/strategy/stop':
            self._handle_stop_strategy()
        elif path == '/api/auto_trading/start':
            self._handle_start_auto_trading()
        elif path == '/api/auto_trading/stop':
            self._handle_stop_auto_trading()
        elif path == '/api/trading/start':
            self._handle_start_auto_trading()
        elif path == '/api/trading/stop':
            self._handle_stop_auto_trading()
        elif path == '/api/trading/emergency_stop':
            self._handle_emergency_stop()
        elif path == '/api/trading/order':
            self._handle_trading_order(data)
        elif path == '/api/strategy/config':
            self._handle_strategy_config_update(data)
        elif path.startswith('/api/trading/cancel/'):
            order_id = path.split('/api/trading/cancel/')[1].split('?')[0] if '/api/trading/cancel/' in path else ''
            self._handle_trading_cancel(order_id)
        elif path == '/api/paper_trading/enable':
            self._handle_paper_trading_enable()
        elif path == '/api/paper_trading/disable':
            self._handle_paper_trading_disable()
        elif path == '/api/backtest':
            self._handle_backtest(data)
        elif path == '/api/backtest/multi':
            self._handle_backtest_multi(data)
        else:
            self._send_json({'error': 'Not Found'}, 404)

    @require_auth
    def _handle_health(self):
        """处理健康检查"""
        # 构建交易所摘要（兼容旧前端 status_exchange 数据格式）
        summary = {}
        if _exchange:
            ex_health = _exchange.get_health()
            summary[_exchange.name] = {
                'connected': ex_health == 'green',
                'health': ex_health,
                'ping': None,
                'name': _exchange.name,
            }
            if _exchange.name == 'binance':
                summary['binance'].update({
                    'spot_connected': False,
                    'future_connected': False,
                    'future_mode': 'USDT-M',
                    'rest_latency_ms': None,
                    'ws_latency_ms': None,
                    'ws_heartbeat_success': None,
                    'ws_heartbeat_received': None,
                    'error_count_5m': None,
                })
            elif _exchange.name == 'okx':
                summary['okx']['inst_type'] = 'SWAP'
        data = {
            'status': engine_state['status'],
            'initialized': engine_state['initialized'],
            'exchange_connected': engine_state['exchange_connected'],
            'strategy_running': engine_state['strategy_running'],
            'auto_trading': engine_state['auto_trading'],
            'timestamp': time.time(),
            'exchange_summary': summary
        }
        self._send_json(data)

    @require_auth
    def _handle_dashboard(self):
        """处理仪表盘数据（带缓存，避免高频请求压垮交易所API）"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return

        now = time.time()
        with _dashboard_cache['lock']:
            if _dashboard_cache['data'] and (now - _dashboard_cache['timestamp']) < _DASHBOARD_CACHE_TTL:
                self._send_json(_dashboard_cache['data'])
                return

        try:
            data = {
                'status': 'running',
                'exchange_connected': engine_state['exchange_connected'],
                'strategy_running': engine_state['strategy_running'],
                'auto_trading': engine_state['auto_trading'],
                'account': _exchange.get_account_summary() if _exchange else {},
                'positions': _exchange.get_positions() if _exchange else [],
                'risk_metrics': _risk_manager.get_status() if _risk_manager else {},
                'timestamp': time.time()
            }
            with _dashboard_cache['lock']:
                _dashboard_cache['data'] = data
                _dashboard_cache['timestamp'] = now
            self._send_json(data)
        except Exception as e:
            logger.error(f"[API] 获取仪表盘数据失败: {e}")
            # 返回缓存数据（即使过期）
            with _dashboard_cache['lock']:
                if _dashboard_cache['data']:
                    self._send_json(_dashboard_cache['data'])
                else:
                    self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_balance(self):
        """处理余额查询"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            balance = _exchange.get_balance() if _exchange else {}
            self._send_json(balance)
        except Exception as e:
            logger.error(f"[API] 获取余额失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_positions(self):
        """处理持仓查询"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            positions = _exchange.get_positions() if _exchange else []
            self._send_json({'success': True, 'data': positions})
        except Exception as e:
            logger.error(f"[API] 获取持仓失败: {e}")
            self._send_json({'success': True, 'data': []})

    @require_auth
    def _handle_ohlcv(self, params):
        """处理K线查询"""
        # K线查询不需要完整初始化，只要交易所可访问即可
        # 允许在 exchange 未连接时返回空数据（而非 503），让前端有降级方案
        try:
            symbol = params.get('symbol', 'BTC/USDT')
            timeframe = params.get('timeframe', '1h')
            limit = int(params.get('limit', 200))
            exchange_name = params.get('exchange', '')
            
            # 根据 exchange 参数路由到正确的交易所 session
            exchange = _exchange
            if exchange_name and _session_manager:
                session = _session_manager.get_session(exchange_name)
                if session and hasattr(session, 'exchange_client'):
                    exchange = session.exchange_client
            
            if not exchange:
                self._send_json({'success': False, 'error': 'Exchange not available', 'data': []}, 503)
                return
            
            # 统一前端符号格式：前端统一用 BTC-USDT (dash)，后端根据交易所转换
            # OKX 使用 - 分隔符 (BTC-USDT)，Binance/Bybit 使用 / 分隔符 (BTC/USDT)
            if exchange_name and exchange_name.lower() == 'okx':
                # OKX: 保持 dash 格式，如果收到 slash 则转换
                if '/' in symbol:
                    symbol = symbol.replace('/', '-')
            else:
                # Binance / Bybit: 需要 slash 格式，如果收到 dash 则转换
                if '-' in symbol:
                    symbol = symbol.replace('-', '/')
            
            logger.info(f"[API] OHLCV: exchange={exchange_name or 'default'}, symbol={symbol}, timeframe={timeframe}, limit={limit}")
            ohlcv = exchange.get_ohlcv(symbol=symbol, timeframe=timeframe, limit=limit)
            if ohlcv is None or len(ohlcv) == 0:
                self._send_json({'success': False, 'error': 'Failed to fetch OHLCV data', 'data': []}, 503)
            else:
                try:
                    # 转换为前端对象格式 + 将 numpy int64 转为原生 int（确保 JSON 可序列化）
                    formatted = []
                    for k in ohlcv:
                        try:
                            ts = int(k[0]) if k[0] is not None else 0
                            # lightweight-charts 需要秒级时间戳：毫秒→除以1000，秒→保持不变
                            ts_seconds = int(ts / 1000) if ts > 1e12 else ts
                            formatted.append({
                                'time': ts_seconds,
                                'open': float(k[1]) if k[1] is not None else 0,
                                'high': float(k[2]) if k[2] is not None else 0,
                                'low': float(k[3]) if k[3] is not None else 0,
                                'close': float(k[4]) if k[4] is not None else 0,
                                'volume': float(k[5]) if k[5] is not None else 0,
                            })
                        except (TypeError, ValueError, OverflowError):
                            continue
                    logger.info(f"[API] OHLCV: 返回 {len(formatted)} 条数据")
                    self._send_json({'success': True, 'data': formatted})
                except Exception as fmt_e:
                    logger.error(f"[API] OHLCV 格式转换失败: {fmt_e}")
                    self._send_json({'success': False, 'error': str(fmt_e), 'data': []}, 500)
        except Exception as e:
            logger.error(f"[API] 获取K线失败: {e}", exc_info=True)
            self._send_json({'success': False, 'error': str(e), 'data': []}, 500)

    @require_auth
    def _handle_ticker_all(self, params):
        """获取所有交易对实时行情"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            import config
            exchange_name = params.get('exchange', '')
            # 获取交易所客户端
            exchange = _exchange
            if exchange_name and _session_manager:
                session = _session_manager.get_session(exchange_name)
                if session and hasattr(session, 'exchange_client'):
                    exchange = session.exchange_client
            
            if not exchange:
                self._send_json({'success': True, 'data': []})
                return
            
            tickers = []
            for symbol in config.SYMBOLS:
                try:
                    ticker = exchange.get_ticker(symbol)
                    if ticker:
                        tickers.append({
                            'symbol': symbol,
                            'last': float(ticker.get('last', 0)),
                            'change': float(ticker.get('change', 0)),
                            'changePercent': float(ticker.get('percentage', 0)),
                            'high': float(ticker.get('high', 0)),
                            'low': float(ticker.get('low', 0)),
                            'volume': float(ticker.get('volume', 0)),
                            'quoteVolume': float(ticker.get('quoteVolume', 0)),
                        })
                except Exception as e:
                    logger.debug(f"[API] 获取 {symbol} 行情失败: {e}")
                    continue
            
            self._send_json({'success': True, 'data': tickers})
        except Exception as e:
            logger.error(f"[API] 获取行情失败: {e}")
            self._send_json({'success': True, 'data': []})

    @require_auth
    def _handle_markets(self, params):
        """获取所有可交易交易对列表"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            import config
            quote = params.get('quote', 'USDT')
            active_only = params.get('active_only', 'true').lower() == 'true'
            exchange_name = params.get('exchange', '')
            
            # 获取交易所客户端
            exchange = _exchange
            if exchange_name and _session_manager:
                session = _session_manager.get_session(exchange_name)
                if session and hasattr(session, 'exchange_client'):
                    exchange = session.exchange_client
            
            if not exchange:
                self._send_json({'success': True, 'data': []})
                return
            
            # 从配置获取交易对列表
            symbols = getattr(config, 'SYMBOLS', [])
            markets = []
            for symbol in symbols:
                if quote and not symbol.endswith(f'/{quote}') and not symbol.endswith(f'-{quote}'):
                    continue
                markets.append({
                    'symbol': symbol,
                    'base': symbol.split('/')[0].split('-')[0],
                    'quote': quote,
                    'active': True,
                })
            
            self._send_json({'success': True, 'data': markets})
        except Exception as e:
            logger.error(f"[API] 获取交易对列表失败: {e}")
            self._send_json({'success': True, 'data': []})

    @require_auth
    def _handle_markets_search(self, params):
        """搜索交易对"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            import config
            q = params.get('q', '').upper().strip()
            quote = params.get('quote', 'USDT')
            active_only = params.get('active_only', 'true').lower() == 'true'
            exchange_name = params.get('exchange', '')
            
            if not q:
                self._send_json({'success': False, 'error': '请提供搜索关键词'}, 400)
                return
            
            # 获取交易所客户端
            exchange = _exchange
            if exchange_name and _session_manager:
                session = _session_manager.get_session(exchange_name)
                if session and hasattr(session, 'exchange_client'):
                    exchange = session.exchange_client
            
            if not exchange:
                self._send_json({'success': True, 'data': []})
                return
            
            # 从配置获取交易对列表并过滤
            symbols = getattr(config, 'SYMBOLS', [])
            markets = []
            for symbol in symbols:
                if quote and not symbol.endswith(f'/{quote}') and not symbol.endswith(f'-{quote}'):
                    continue
                if q in symbol.upper():
                    markets.append({
                        'symbol': symbol,
                        'base': symbol.split('/')[0].split('-')[0],
                        'quote': quote,
                        'active': True,
                    })
            
            self._send_json({'success': True, 'data': markets})
        except Exception as e:
            logger.error(f"[API] 搜索交易对失败: {e}")
            self._send_json({'success': True, 'data': []})

    @require_auth
    def _handle_market_price(self, params):
        """获取指定交易对当前价格"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            symbol = params.get('symbol', 'BTC/USDT')
            exchange_name = params.get('exchange', '')
            
            # 获取交易所客户端
            exchange = _exchange
            if exchange_name and _session_manager:
                session = _session_manager.get_session(exchange_name)
                if session and hasattr(session, 'exchange_client'):
                    exchange = session.exchange_client
            
            if not exchange:
                self._send_json({'success': False, 'error': '交易所未连接'}, 503)
                return
            
            ticker = exchange.get_ticker(symbol)
            if ticker:
                self._send_json({
                    'success': True,
                    'data': {
                        'symbol': symbol,
                        'last': float(ticker.get('last', 0)),
                        'bid': float(ticker.get('bid', ticker.get('last', 0))),
                        'ask': float(ticker.get('ask', ticker.get('last', 0))),
                        'change': float(ticker.get('change', 0)),
                        'changePercent': float(ticker.get('percentage', 0)),
                        'high': float(ticker.get('high', 0)),
                        'low': float(ticker.get('low', 0)),
                        'volume': float(ticker.get('volume', 0)),
                    }
                })
            else:
                self._send_json({'success': False, 'error': f'获取 {symbol} 价格失败'}, 500)
        except Exception as e:
            logger.error(f"[API] 获取交易对价格失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_connection_status(self):
        """处理连接状态查询"""
        status = _exchange.get_connection_status() if _exchange else {'connected': False}
        self._send_json({'success': True, 'data': status})

    @require_auth
    def _handle_signals(self, params):
        """处理信号查询"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return

        try:
            limit = int(params.get('limit', 50))
            offset = int(params.get('offset', 0))
            signals = _strategy_manager.get_signals(limit=limit) if _strategy_manager else []
            self._send_json({
                'signals': signals,
                'total': len(signals),
                'limit': limit,
                'offset': offset
            })
        except Exception as e:
            logger.error(f"[API] 获取信号失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_trades(self, params):
        """处理交易记录查询"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return

        try:
            limit = int(params.get('limit', 50))
            offset = int(params.get('offset', 0))
            trades = _order_executor.get_recent_trades(limit=limit) if _order_executor else []
            self._send_json({
                'trades': trades,
                'total': len(trades),
                'limit': limit,
                'offset': offset
            })
        except Exception as e:
            logger.error(f"[API] 获取交易记录失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_signal_logs(self, params):
        """处理信号日志查询"""
        try:
            limit = int(params.get('limit', 50))
            # 读取信号日志文件
            log_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'trade_signals.json')
            logs = []
            if os.path.exists(log_file):
                with open(log_file, 'r', encoding='utf-8') as f:
                    for line in f:
                        line = line.strip()
                        if line:
                            try:
                                logs.append(json.loads(line))
                            except json.JSONDecodeError:
                                continue
            # 返回最新的N条
            logs = logs[-limit:]
            self._send_json({'logs': logs, 'total': len(logs)})
        except Exception as e:
            logger.error(f"[API] 获取信号日志失败: {e}")
            self._send_json({'logs': [], 'total': 0})

    @require_auth
    def _handle_status(self):
        """处理状态查询"""
        self._send_json(engine_state)

    @require_auth
    def _handle_trade(self, data):
        """处理交易请求"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return

        try:
            symbol = data.get('symbol')
            side = data.get('side')
            quantity = data.get('quantity')
            order_type = data.get('type', 'market')

            if not all([symbol, side, quantity]):
                self._send_json({'error': 'Missing required fields: symbol, side, quantity'}, 400)
                return

            result = _order_executor.execute_order(
                symbol=symbol,
                side=side,
                quantity=quantity,
                order_type=order_type
            )
            self._send_json({'result': result})
        except Exception as e:
            logger.error(f"[API] 执行交易失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_start_strategy(self, data):
        """处理启动策略请求"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return

        try:
            strategy_name = data.get('strategy', 'default')
            result = _strategy_manager.start_strategy(strategy_name) if _strategy_manager else False
            if result:
                engine_state['strategy_running'] = True
                self._send_json({'status': 'started', 'strategy': strategy_name})
            else:
                self._send_json({'error': 'Failed to start strategy'}, 500)
        except Exception as e:
            logger.error(f"[API] 启动策略失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_stop_strategy(self):
        """处理停止策略请求"""
        try:
            if _strategy_manager:
                _strategy_manager.stop_strategy()
            engine_state['strategy_running'] = False
            self._send_json({'status': 'stopped'})
        except Exception as e:
            logger.error(f"[API] 停止策略失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_start_auto_trading(self):
        """处理启动自动交易请求"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return

        try:
            engine_state['auto_trading'] = True
            if _order_executor:
                _order_executor.enable_auto_trading()
            self._send_json({'status': 'auto_trading_started'})
        except Exception as e:
            logger.error(f"[API] 启动自动交易失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_stop_auto_trading(self):
        """处理停止自动交易请求"""
        try:
            engine_state['auto_trading'] = False
            if _order_executor:
                _order_executor.disable_auto_trading()
            self._send_json({'status': 'auto_trading_stopped'})
        except Exception as e:
            logger.error(f"[API] 停止自动交易失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_risk_metrics(self):
        """获取风控指标"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            metrics = _risk_manager.get_status() if _risk_manager else {}
            self._send_json({'success': True, 'data': metrics})
        except Exception as e:
            logger.error(f"[API] 获取风控指标失败: {e}")
            self._send_json({'success': True, 'data': {}})

    @require_auth
    def _handle_analytics_pnl(self):
        """获取盈亏曲线数据"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            # 从交易记录计算盈亏曲线
            trades = _order_executor.get_recent_trades(limit=1000) if _order_executor else []
            pnl_data = []
            cumulative_pnl = 0.0
            for t in trades:
                pnl = t.get('pnl', 0) or 0
                cumulative_pnl += pnl
                pnl_data.append({
                    'time': t.get('time', datetime.now(timezone.utc).isoformat()),
                    'pnl': pnl,
                    'cumulative_pnl': cumulative_pnl
                })
            self._send_json({'success': True, 'data': pnl_data})
        except Exception as e:
            logger.error(f"[API] 获取盈亏曲线失败: {e}")
            self._send_json({'success': True, 'data': []})

    @require_auth
    def _handle_analytics_stats(self):
        """获取交易统计"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            trades = _order_executor.get_recent_trades(limit=1000) if _order_executor else []
            total_trades = len(trades)
            winning_trades = sum(1 for t in trades if t.get('pnl', 0) > 0)
            losing_trades = sum(1 for t in trades if t.get('pnl', 0) < 0)
            total_pnl = sum(t.get('pnl', 0) or 0 for t in trades)
            stats = {
                'total_trades': total_trades,
                'winning_trades': winning_trades,
                'losing_trades': losing_trades,
                'win_rate': (winning_trades / total_trades * 100) if total_trades > 0 else 0,
                'total_pnl': total_pnl,
                'avg_pnl': total_pnl / total_trades if total_trades > 0 else 0
            }
            self._send_json({'success': True, 'data': stats})
        except Exception as e:
            logger.error(f"[API] 获取交易统计失败: {e}")
            self._send_json({'success': True, 'data': {}})

    @require_auth
    def _handle_strategy_config(self):
        """获取策略配置"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            config = _strategy_manager.get_config() if _strategy_manager else {}
            self._send_json({'success': True, 'data': config})
        except Exception as e:
            logger.error(f"[API] 获取策略配置失败: {e}")
            self._send_json({'success': True, 'data': {}})

    @require_auth
    def _handle_strategy_config_detail(self):
        """获取策略详细配置（含状态信息）"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            config = _strategy_manager.get_config() if _strategy_manager else {}
            detail = {
                'config': config,
                'status': {
                    'strategy_running': engine_state.get('strategy_running', False),
                    'auto_trading': engine_state.get('auto_trading', False),
                    'exchange_connected': engine_state.get('exchange_connected', False)
                }
            }
            self._send_json({'success': True, 'data': detail})
        except Exception as e:
            logger.error(f"[API] 获取策略详细配置失败: {e}")
            self._send_json({'success': True, 'data': {}})

    @require_auth
    def _handle_emergency_stop(self):
        """紧急停止"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            # 停止自动交易
            engine_state['auto_trading'] = False
            engine_state['strategy_running'] = False
            if _order_executor:
                _order_executor.disable_auto_trading()
                _order_executor.close_all_positions()
            if _strategy_manager:
                _strategy_manager.stop_strategy()
            if _notifier:
                _notifier.send_alert('紧急停止', '系统已执行紧急停止操作')
            self._send_json({'status': 'emergency_stopped', 'message': '紧急停止已执行'})
        except Exception as e:
            logger.error(f"[API] 紧急停止失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_trading_orders(self, params):
        """获取当前挂单列表"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            orders = _order_executor.get_open_orders() if _order_executor else []
            self._send_json({'success': True, 'data': orders})
        except Exception as e:
            logger.error(f"[API] 获取挂单列表失败: {e}")
            self._send_json({'success': True, 'data': []})

    @require_auth
    def _handle_trading_order(self, data):
        """手动下单"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            symbol = data.get('symbol')
            side = data.get('side')
            quantity = data.get('quantity')
            order_type = data.get('type', 'market')
            price = data.get('price', 0)
            if not all([symbol, side, quantity]):
                self._send_json({'error': 'Missing required fields: symbol, side, quantity'}, 400)
                return
            result = _order_executor.execute_order(
                symbol=symbol,
                side=side,
                quantity=quantity,
                order_type=order_type,
                price=price
            ) if _order_executor else None
            if result:
                self._send_json({'success': True, 'data': result})
            else:
                self._send_json({'success': False, 'error': '下单失败'}, 500)
        except Exception as e:
            logger.error(f"[API] 手动下单失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_trading_cancel(self, order_id):
        """取消订单"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            if not order_id:
                self._send_json({'error': 'Missing order_id'}, 400)
                return
            result = _order_executor.cancel_order(order_id) if _order_executor else None
            if result:
                self._send_json({'success': True, 'data': result})
            else:
                self._send_json({'success': False, 'error': '取消失败'}, 500)
        except Exception as e:
            logger.error(f"[API] 取消订单失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_strategy_config_update(self, data):
        """更新策略配置"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            result = _strategy_manager.update_config(data) if _strategy_manager else False
            if result:
                self._send_json({'success': True, 'message': '策略配置已更新'})
            else:
                self._send_json({'success': False, 'error': '更新策略配置失败'}, 500)
        except Exception as e:
            logger.error(f"[API] 更新策略配置失败: {e}")
            self._send_json({'error': str(e)}, 500)

    @require_auth
    def _handle_paper_trading_enable(self):
        """启用模拟盘模式"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            result = _strategy_manager.set_paper_trading(True) if _strategy_manager else False
            if result:
                self._send_json({'success': True, 'message': '模拟盘模式已启用'})
            else:
                self._send_json({'success': False, 'error': '启用模拟盘模式失败'}, 500)
        except Exception as e:
            logger.error(f"[API] 启用模拟盘失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_paper_trading_disable(self):
        """禁用模拟盘模式"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            result = _strategy_manager.set_paper_trading(False) if _strategy_manager else False
            if result:
                self._send_json({'success': True, 'message': '模拟盘模式已禁用，恢复实盘模式'})
            else:
                self._send_json({'success': False, 'error': '禁用模拟盘模式失败'}, 500)
        except Exception as e:
            logger.error(f"[API] 禁用模拟盘失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_paper_trading_status(self):
        """获取模拟盘状态"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            status = _strategy_manager.get_paper_trading_status() if _strategy_manager else {'enabled': False}
            self._send_json({'success': True, 'data': status})
        except Exception as e:
            logger.error(f"[API] 获取模拟盘状态失败: {e}")
            self._send_json({'success': True, 'data': {'enabled': False}})

    @require_auth
    def _handle_backtest(self, params):
        """运行回测"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            from trading_core.backtest_engine import run_backtest
            
            symbol = params.get('symbol', 'BTC/USDT')
            timeframe = params.get('timeframe', '1h')
            days = int(params.get('days', 30))
            initial_balance = float(params.get('initial_balance', 1000))
            stop_loss_pct = float(params.get('stop_loss_pct', 0.02))
            take_profit_pct = float(params.get('take_profit_pct', 0.04))
            start_date = params.get('start_date', '')
            end_date = params.get('end_date', '')
            
            result = run_backtest(
                symbol=symbol,
                timeframe=timeframe,
                days=days,
                initial_balance=initial_balance,
                stop_loss_pct=stop_loss_pct,
                take_profit_pct=take_profit_pct,
                start_date=start_date or None,
                end_date=end_date or None
            )
            self._send_json({'success': True, 'data': result})
        except Exception as e:
            logger.error(f"[API] 回测执行失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_backtest_multi(self, params):
        """运行多策略对比回测"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            from trading_core.backtest_engine import run_multi_strategy_backtest
            
            symbols = params.get('symbols', 'BTC/USDT,ETH/USDT').split(',')
            timeframes = params.get('timeframes', '1h,4h').split(',')
            days = int(params.get('days', 30))
            initial_balance = float(params.get('initial_balance', 1000))
            
            result = run_multi_strategy_backtest(
                symbols=symbols,
                timeframes=timeframes,
                days=days,
                initial_balance=initial_balance
            )
            self._send_json({'success': True, 'data': result})
        except Exception as e:
            logger.error(f"[API] 多策略回测失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_backtest_grid(self, params):
        """网格搜索参数优化 - 遍历MA周期、止损/止盈比例组合，找出最佳参数"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            from trading_core.backtest_engine import run_grid_search
            
            symbol = params.get('symbol', 'BTC/USDT')
            timeframe = params.get('timeframe', '1h')
            days = int(params.get('days', 30))
            initial_balance = float(params.get('initial_balance', 1000))
            position_size_pct = float(params.get('position_size_pct', 0.1))
            start_date = params.get('start_date', '')
            end_date = params.get('end_date', '')
            
            result = run_grid_search(
                symbol=symbol,
                timeframe=timeframe,
                days=days,
                initial_balance=initial_balance,
                position_size_pct=position_size_pct,
                start_date=start_date or None,
                end_date=end_date or None
            )
            self._send_json({'success': True, 'data': result})
        except Exception as e:
            logger.error(f"[API] 网格搜索失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_backtest_monte(self, params):
        """蒙特卡洛模拟 - 评估策略稳健性"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            from trading_core.backtest_engine import run_monte_carlo_simulation
            
            symbol = params.get('symbol', 'BTC/USDT')
            timeframe = params.get('timeframe', '1h')
            days = int(params.get('days', 30))
            initial_balance = float(params.get('initial_balance', 1000))
            stop_loss_pct = float(params.get('stop_loss_pct', 0.02))
            take_profit_pct = float(params.get('take_profit_pct', 0.04))
            position_size_pct = float(params.get('position_size_pct', 0.1))
            simulations = int(params.get('simulations', 1000))
            start_date = params.get('start_date', '')
            end_date = params.get('end_date', '')
            
            result = run_monte_carlo_simulation(
                symbol=symbol,
                timeframe=timeframe,
                days=days,
                initial_balance=initial_balance,
                stop_loss_pct=stop_loss_pct,
                take_profit_pct=take_profit_pct,
                position_size_pct=position_size_pct,
                simulations=simulations,
                start_date=start_date or None,
                end_date=end_date or None
            )
            self._send_json({'success': True, 'data': result})
        except Exception as e:
            logger.error(f"[API] 蒙特卡洛模拟失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_backtest_equity(self, params):
        """获取回测资金曲线数据 - 从最近一次回测结果中提取权益曲线"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            from trading_core.backtest_engine import run_backtest
            
            symbol = params.get('symbol', 'BTC/USDT')
            timeframe = params.get('timeframe', '1h')
            days = int(params.get('days', 30))
            initial_balance = float(params.get('initial_balance', 1000))
            stop_loss_pct = float(params.get('stop_loss_pct', 0.02))
            take_profit_pct = float(params.get('take_profit_pct', 0.04))
            start_date = params.get('start_date', '')
            end_date = params.get('end_date', '')
            
            result = run_backtest(
                symbol=symbol,
                timeframe=timeframe,
                days=days,
                initial_balance=initial_balance,
                stop_loss_pct=stop_loss_pct,
                take_profit_pct=take_profit_pct,
                start_date=start_date or None,
                end_date=end_date or None
            )
            
            if result.get('success'):
                # 提取 equity_curve 并附加 summary 信息
                data = {
                    'equity_curve': result.get('equity_curve', []),
                    'summary': result.get('summary', {}),
                    'symbol': symbol,
                    'timeframe': timeframe,
                }
                self._send_json({'success': True, 'data': data})
            else:
                self._send_json({'success': False, 'error': result.get('error', '回测失败')}, 500)
        except Exception as e:
            logger.error(f"[API] 获取资金曲线失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)

    @require_auth
    def _handle_strategies(self, params):
        """获取策略列表（映射到 /api/strategy/config 的响应）"""
        if not engine_state['initialized']:
            self._send_json({'error': 'Engine not initialized'}, 503)
            return
        try:
            config = _strategy_manager.get_config() if _strategy_manager else {}
            # 返回与 api/strategy/config 相同的格式，兼容前端
            self._send_json({'success': True, 'data': config})
        except Exception as e:
            logger.error(f"[API] 获取策略列表失败: {e}")
            self._send_json({'success': True, 'data': {}})

    @require_auth
    def _handle_settings(self):
        """获取系统设置（从本地配置读取）"""
        try:
            import config
            settings = {
                'exchange': {
                    'proxy_url': config.PROXY_URL,
                    'exchange_types': config.EXCHANGE_TYPES,
                },
                'trading': {
                    'max_position_usdt': config.MAX_POSITION_USDT,
                    'max_daily_loss_usdt': config.MAX_DAILY_LOSS_USDT,
                    'default_leverage': config.DEFAULT_LEVERAGE,
                    'stop_loss_percent': config.STOP_LOSS_PERCENT,
                    'take_profit_percent': config.TAKE_PROFIT_PERCENT,
                    'max_positions_count': config.MAX_POSITIONS_COUNT,
                },
                'strategy': {
                    'default_strategy': config.DEFAULT_STRATEGY,
                    'use_consensus': config.USE_CONSENSUS_STRATEGY,
                    'strategies_enabled': config.STRATEGIES_ENABLED,
                },
                'ai': {
                    'deepseek_model': config.DEEPSEEK_MODEL,
                    'deepseek_base_url': config.DEEPSEEK_BASE_URL,
                },
            }
            self._send_json({'success': True, 'data': settings})
        except Exception as e:
            logger.error(f"[API] 获取设置失败: {e}")
            self._send_json({'success': False, 'error': str(e)}, 500)


def start_background_tasks():
    """启动后台任务"""
    global _cleanup

    logger.info("[CoreEngine] 启动后台任务...")

    # 启动数据清理
    if _cleanup:
        logger.info("[CoreEngine] 启动数据清理任务...")
        _cleanup.start_auto_cleanup()
        # 执行一次立即清理
        try:
            _cleanup.cleanup_old_data()
        except Exception as e:
            logger.error(f"[CoreEngine] 数据清理失败: {e}")

    # 启动心跳监控
    logger.info("[CoreEngine] 启动心跳监控线程...")
    heartbeat_thread = threading.Thread(target=heartbeat_monitor, daemon=True)
    heartbeat_thread.start()

    # 启动状态广播
    logger.info("[CoreEngine] 启动后台状态广播线程...")
    broadcast_thread = threading.Thread(target=status_broadcast, daemon=True)
    broadcast_thread.start()

    logger.info("[CoreEngine] 所有后台任务已启动")


def heartbeat_monitor():
    """心跳监控线程（增加频率稳定性和重连保护，支持多交易所）"""
    consecutive_failures = 0
    while True:
        try:
            # 使用会话管理器获取多交易所连接状态
            if _session_manager:
                summary = _session_manager.get_connection_summary()
                # 只要有一个交易所连接即认为成功
                any_connected = any(summary.values())
                engine_state['exchange_connected'] = any_connected
                
                # 记录各交易所连接状态
                for ex_type, connected in summary.items():
                    if not connected:
                        logger.debug(f"[CoreEngine] {ex_type} 连接断开")
                
                if not any_connected:
                    consecutive_failures += 1
                    if consecutive_failures >= 3:
                        logger.warning("[CoreEngine] 所有交易所连接持续断开，会话管理器将自动恢复")
                        consecutive_failures = 0
                else:
                    consecutive_failures = 0
            elif _exchange:
                connected = _exchange.is_connected()
                engine_state['exchange_connected'] = connected
                if not connected:
                    consecutive_failures += 1
                    if consecutive_failures >= 3:
                        logger.warning("[CoreEngine] 交易所连接持续断开，尝试重连...")
                        _exchange._reconnect()
                        consecutive_failures = 0
                else:
                    consecutive_failures = 0
        except Exception as e:
            logger.error(f"[CoreEngine] 心跳监控异常: {e}")
        time.sleep(10)


def status_broadcast():
    """状态广播线程（支持多交易所）"""
    while True:
        try:
            # 更新状态 - 优先使用会话管理器
            if _session_manager:
                summary = _session_manager.get_connection_summary()
                engine_state['exchange_connected'] = any(summary.values())
                engine_state['exchange_summary'] = summary
            elif _exchange:
                engine_state['exchange_connected'] = _exchange.is_connected()
        except Exception as e:
            logger.error(f"[CoreEngine] 状态广播异常: {e}")
        time.sleep(5)


def main():
    """主函数"""
    parser = argparse.ArgumentParser(description='Core Engine Service')
    parser.add_argument('--host', default='127.0.0.1', help='监听地址')
    parser.add_argument('--port', type=int, default=6001, help='监听端口')
    parser.add_argument('--debug', action='store_true', help='调试模式')
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info(f"[CoreEngine] 核心引擎启动中...")
    logger.info(f"[CoreEngine] 监听地址: {args.host}:{args.port}")
    logger.info("=" * 60)

    # 初始化组件
    logger.info("[CoreEngine] 正在初始化核心组件...")
    if not initialize_components():
        logger.warning("[CoreEngine] 组件初始化失败，将以降级模式运行")

    # 启动会话管理器（自动交易）
    if _session_manager:
        logger.info("[CoreEngine] 启动所有交易所会话...")
        start_results = _session_manager.start_all()
        logger.info(f"[CoreEngine] 会话启动结果: {start_results}")
        # 更新引擎状态
        if any(start_results.values()):
            okx_session = _session_manager.get_session('okx')
            if okx_session:
                session_status = okx_session.get_status()
                engine_state['strategy_running'] = session_status.get('strategy_running', False)
                engine_state['auto_trading'] = session_status.get('auto_trading', False)

    # 启动后台任务
    logger.info("[CoreEngine] 执行运行时初始化...")
    start_background_tasks()

    # 启动HTTP服务器
    logger.info(f"[CoreEngine] 核心引擎服务已启动: http://{args.host}:{args.port}")
    server = HTTPServer((args.host, args.port), APIHandler)
    logger.info(f"[CoreEngine] 服务器已就绪，等待请求...")

    if args.debug:
        logger.info("[CoreEngine] 调试模式已启用")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logger.info("[CoreEngine] 收到关闭信号，正在停止服务...")
        server.shutdown()
        logger.info("[CoreEngine] 服务已停止")


if __name__ == '__main__':
    main()