"""
核心引擎HTTP客户端 - Web管理后台通过此模块与核心引擎服务通信
实现进程隔离，避免后台任务阻塞Web请求
"""
import json
import time
import logging
import requests
from typing import Dict, Optional, List, Any

logger = logging.getLogger(__name__)

# 从统一配置中心读取引擎配置
try:
    from config import ENGINE_HOST, ENGINE_PORT, ENGINE_BASE_URL, ENGINE_TIMEOUT, ENGINE_RETRY_COUNT
except ImportError:
    import os
    from dotenv import load_dotenv
    load_dotenv()
    ENGINE_HOST = os.getenv('ENGINE_HOST', '127.0.0.1')
    ENGINE_PORT = int(os.getenv('ENGINE_PORT', '6001'))
    ENGINE_BASE_URL = os.getenv('ENGINE_BASE_URL', f'http://{ENGINE_HOST}:{ENGINE_PORT}')
    ENGINE_TIMEOUT = int(os.getenv('ENGINE_TIMEOUT', '30'))
    ENGINE_RETRY_COUNT = int(os.getenv('ENGINE_RETRY_COUNT', '2'))


class EngineClient:
    """核心引擎HTTP客户端"""

    def __init__(self, base_url: str = None, timeout: int = None):
        self.base_url = base_url or ENGINE_BASE_URL
        self.timeout = timeout or ENGINE_TIMEOUT
        self._session = requests.Session()
        self._last_health_check = 0
        self._health_check_interval = 10  # 10秒内不重复检查
        self._cached_connected = False

    def _request(self, method: str, path: str, exchange: str = None, **kwargs) -> Optional[Dict]:
        """
        发送HTTP请求到引擎服务
        
        Args:
            method: HTTP方法 (GET, POST)
            path: API路径 (如 /api/status)
            exchange: 交易所名称 (binance/okx/bybit)，可选
            **kwargs: 请求参数
            
        Returns:
            响应JSON或None
        """
        url = f"{self.base_url}{path}"
        if exchange:
            separator = '&' if '?' in path else '?'
            url = f"{url}{separator}exchange={exchange}"
        kwargs.setdefault('timeout', self.timeout)

        for attempt in range(ENGINE_RETRY_COUNT + 1):
            try:
                response = self._session.request(method, url, **kwargs)
                if response.status_code == 200:
                    try:
                        return response.json()
                    except ValueError:
                        logger.error(f"[EngineClient] 响应解析失败: {path}")
                        return None
                elif response.status_code == 503:
                    # 引擎未初始化
                    logger.warning(f"[EngineClient] 引擎未就绪: {path}")
                    return None
                else:
                    logger.warning(f"[EngineClient] 请求失败: {path} ({response.status_code})")
                    if attempt < ENGINE_RETRY_COUNT:
                        time.sleep(1)
                    continue
            except requests.exceptions.ConnectionError:
                logger.warning(f"[EngineClient] 连接引擎失败: {url} (尝试 {attempt + 1}/{ENGINE_RETRY_COUNT + 1})")
                if attempt < ENGINE_RETRY_COUNT:
                    time.sleep(2)
                continue
            except requests.exceptions.Timeout:
                logger.warning(f"[EngineClient] 请求超时: {path} (尝试 {attempt + 1}/{ENGINE_RETRY_COUNT + 1})")
                if attempt < ENGINE_RETRY_COUNT:
                    time.sleep(1)
                continue
            except Exception as e:
                logger.error(f"[EngineClient] 请求异常: {path} - {e}")
                return None

        return None

    def _get(self, path: str, params: Dict = None, exchange: str = None) -> Optional[Dict]:
        """GET请求"""
        return self._request('GET', path, params=params, exchange=exchange)

    def _post(self, path: str, data: Dict = None, exchange: str = None) -> Optional[Dict]:
        """POST请求"""
        return self._request('POST', path, json=data, exchange=exchange)

    # ==================== 健康检查 ====================

    def is_connected(self) -> bool:
        """检查引擎是否在线"""
        now = time.time()
        if now - self._last_health_check < self._health_check_interval:
            return self._cached_connected

        self._last_health_check = now
        try:
            resp = self._get('/api/health')
            if resp:
                # 引擎HTTP可响应即视为在线（即使仍在初始化或连接交易所）
                status = resp.get('status', '')
                if status in ('ok', 'running', 'initializing') or resp.get('exchange_connected'):
                    self._cached_connected = True
                    return True
                # 只要有HTTP响应（200），就认为引擎进程存活
                self._cached_connected = True
                return True
            # Fallback: 尝试旧路径
            if resp is None:
                resp = self._get('/health')
                if resp:
                    self._cached_connected = True
                    return True
        except Exception:
            pass
        self._cached_connected = False
        return False

    def get_health(self) -> Optional[Dict]:
        """获取引擎健康状态"""
        resp = self._get('/api/health')
        if resp is None:
            resp = self._get('/health')
        return resp

    # ==================== 状态查询 ====================

    def get_status(self, exchange: str = None) -> Optional[Dict]:
        """获取系统完整状态"""
        return self._get('/api/status', exchange=exchange)

    def get_balance(self, exchange: str = None) -> Optional[Dict]:
        """获取账户余额"""
        return self._get('/api/balance', exchange=exchange)

    def get_positions(self, exchange: str = None) -> List[Dict]:
        """获取当前持仓"""
        resp = self._get('/api/positions', exchange=exchange)
        if resp and resp.get('success'):
            return resp.get('data', [])
        return []

    def get_risk_metrics(self, exchange: str = None) -> Optional[Dict]:
        """获取风控指标"""
        return self._get('/api/risk/metrics', exchange=exchange)

    def get_pnl_data(self, exchange: str = None) -> Optional[Dict]:
        """获取盈亏曲线数据"""
        return self._get('/api/analytics/pnl', exchange=exchange)

    def get_trading_stats(self, exchange: str = None) -> Optional[Dict]:
        """获取交易统计"""
        return self._get('/api/analytics/stats', exchange=exchange)

    def get_connection_status(self, exchange: str = None) -> Optional[Dict]:
        """获取连接状态"""
        resp = self._get('/api/connection_status', exchange=exchange)
        if resp and resp.get('success'):
            return resp.get('data')
        return None

    # ==================== 交易控制 ====================

    def start_trading(self, exchange: str = None) -> Optional[Dict]:
        """启动自动交易"""
        return self._post('/api/trading/start', exchange=exchange)

    def stop_trading(self, exchange: str = None) -> Optional[Dict]:
        """停止自动交易"""
        return self._post('/api/trading/stop', exchange=exchange)

    def emergency_stop(self, exchange: str = None) -> Optional[Dict]:
        """紧急停止"""
        return self._post('/api/trading/emergency_stop', exchange=exchange)

    def place_order(self, data: Dict, exchange: str = None) -> Optional[Dict]:
        """手动下单"""
        return self._post('/api/trading/order', data=data, exchange=exchange)

    def cancel_order(self, order_id: str, exchange: str = None) -> Optional[Dict]:
        """取消订单"""
        return self._post(f'/api/trading/cancel/{order_id}', exchange=exchange)

    def get_open_orders(self, exchange: str = None) -> List[Dict]:
        """获取当前挂单列表"""
        resp = self._get('/api/trading/orders', exchange=exchange)
        if resp and resp.get('success'):
            return resp.get('data', [])
        return []

    # ==================== 策略控制 ====================

    def start_strategy_engine(self, exchange: str = None) -> Optional[Dict]:
        """启动策略引擎"""
        return self._post('/api/strategies/engine/start', exchange=exchange)

    def stop_strategy_engine(self, exchange: str = None) -> Optional[Dict]:
        """停止策略引擎"""
        return self._post('/api/strategies/engine/stop', exchange=exchange)

    def get_strategies(self, exchange: str = None) -> Optional[Dict]:
        """获取策略状态"""
        return self._get('/api/strategies', exchange=exchange)

    def start_strategy(self, name: str, exchange: str = None) -> Optional[Dict]:
        """启动指定策略"""
        return self._post(f'/api/strategies/{name}/start', exchange=exchange)

    def stop_strategy(self, name: str, exchange: str = None) -> Optional[Dict]:
        """停止指定策略"""
        return self._post(f'/api/strategies/{name}/stop', exchange=exchange)

    # ==================== 信号执行 ====================

    def execute_signal(self, symbol: str, action: str, price: float = 0,
                       confidence: float = 0.5, reason: str = '', exchange: str = None) -> Optional[Dict]:
        """执行交易信号"""
        return self._post('/api/signal/execute', {
            'symbol': symbol,
            'action': action,
            'price': price,
            'confidence': confidence,
            'reason': reason
        }, exchange=exchange)

    def close_position(self, symbol: str, exchange: str = None) -> Optional[Dict]:
        """平仓指定交易对"""
        return self._post('/api/position/close', {'symbol': symbol}, exchange=exchange)

    def close_all_positions(self, exchange: str = None) -> Optional[Dict]:
        """平掉所有持仓"""
        return self._post('/api/position/close_all', exchange=exchange)

    # ==================== 交易记录 ====================

    def get_trades(self, limit: int = 100, offset: int = 0,
                   symbol: str = '', side: str = '', status: str = '', exchange: str = None) -> Optional[Dict]:
        """获取交易记录"""
        params = {'limit': limit, 'offset': offset}
        if symbol:
            params['symbol'] = symbol
        if side:
            params['side'] = side
        if status:
            params['status'] = status
        return self._get('/api/trades', params=params, exchange=exchange)

    def get_signals(self, limit: int = 100, offset: int = 0, exchange: str = None) -> Optional[Dict]:
        """获取信号记录"""
        return self._get('/api/signals', params={'limit': limit, 'offset': offset}, exchange=exchange)

    # ==================== K线数据 ====================

    def get_ohlcv(self, symbol: str = 'BTC/USDT', timeframe: str = '1h', limit: int = 200, exchange: str = None) -> Optional[Dict]:
        """获取K线数据
        
        前端和核心引擎都使用 ccxt 格式: 1m, 5m, 15m, 1h, 4h, 1d 等
        """
        params = {'symbol': symbol, 'timeframe': timeframe, 'limit': limit}
        return self._get('/api/ohlcv', params=params, exchange=exchange)

    def get_ticker_all(self, exchange: str = None) -> Optional[Dict]:
        """获取所有交易对实时行情"""
        return self._get('/api/ticker/all', exchange=exchange)

    # ==================== 交易对查询 ====================

    def get_markets(self, quote: str = 'USDT', active_only: bool = True, exchange: str = None) -> Optional[Dict]:
        """获取所有可交易交易对列表"""
        return self._get('/api/markets', params={'quote': quote, 'active_only': str(active_only).lower()}, exchange=exchange)

    def search_markets(self, q: str, quote: str = 'USDT', active_only: bool = True, exchange: str = None) -> Optional[Dict]:
        """搜索交易对"""
        return self._get('/api/markets/search', params={'q': q, 'quote': quote, 'active_only': str(active_only).lower()}, exchange=exchange)

    def get_market_price(self, symbol: str = 'BTC/USDT', exchange: str = None) -> Optional[Dict]:
        """获取指定交易对当前价格"""
        return self._get('/api/markets/price', params={'symbol': symbol}, exchange=exchange)

    # ==================== 策略管理 ====================

    def update_strategy(self, name: str, settings: Dict, exchange: str = None) -> Optional[Dict]:
        """更新策略参数"""
        return self._post(f'/api/strategies/{name}/update', data=settings, exchange=exchange)

    def get_strategy_stats(self, days: int = 7, exchange: str = None) -> Optional[Dict]:
        """获取策略信号统计"""
        return self._get('/api/strategies/stats', params={'days': days}, exchange=exchange)

    def get_strategy_mode_config(self, exchange: str = None) -> Optional[Dict]:
        """获取策略模式配置"""
        return self._get('/api/strategy/config', exchange=exchange)

    def get_strategy_config_detail(self, exchange: str = None) -> Optional[Dict]:
        """获取策略详细配置（含状态信息）"""
        return self._get('/api/strategy/config/detail', exchange=exchange)

    def update_strategy_mode_config(self, config: Dict, exchange: str = None) -> Optional[Dict]:
        """更新策略模式配置"""
        return self._post('/api/strategy/config', data=config, exchange=exchange)

    # ==================== 模拟盘 ====================

    def get_paper_trading_status(self, exchange: str = None) -> Optional[Dict]:
        """获取模拟盘状态"""
        return self._get('/api/paper_trading/status', exchange=exchange)

    def enable_paper_trading(self, exchange: str = None) -> Optional[Dict]:
        """启用模拟盘模式"""
        return self._post('/api/paper_trading/enable', exchange=exchange)

    def disable_paper_trading(self, exchange: str = None) -> Optional[Dict]:
        """禁用模拟盘模式"""
        return self._post('/api/paper_trading/disable', exchange=exchange)

    # ==================== 回测 ====================

    def run_backtest(self, params: Dict, exchange: str = None) -> Optional[Dict]:
        """运行策略回测"""
        return self._post('/api/backtest', data=params, exchange=exchange)

    def run_multi_backtest(self, params: Dict, exchange: str = None) -> Optional[Dict]:
        """运行多策略对比回测"""
        return self._post('/api/backtest/multi', data=params, exchange=exchange)

    def get_backtest_params(self, exchange: str = None) -> Optional[Dict]:
        """获取回测支持参数"""
        return self._get('/api/backtest/params', exchange=exchange)

    def run_grid_search(self, params: Dict, exchange: str = None) -> Optional[Dict]:
        """网格搜索参数优化 - 遍历MA周期、止损/止盈比例组合"""
        return self._post('/api/backtest/grid', data=params, exchange=exchange)

    def run_monte_carlo(self, params: Dict, exchange: str = None) -> Optional[Dict]:
        """蒙特卡洛模拟 - 评估策略稳健性"""
        return self._post('/api/backtest/monte', data=params, exchange=exchange)

    def get_equity_curve(self, params: Dict = None, exchange: str = None) -> Optional[Dict]:
        """获取回测资金曲线数据"""
        return self._get('/api/backtest/equity_curve', params=params, exchange=exchange)

    # ==================== 信号日志 ====================

    def get_signal_logs(self, limit: int = 100, exchange: str = None) -> Optional[Dict]:
        """获取策略监控信号日志"""
        return self._get('/api/signal_logs', params={'limit': limit}, exchange=exchange)

    # ==================== 仪表盘 ====================

    def get_dashboard(self, exchange: str = None) -> Optional[Dict]:
        """获取仪表盘数据"""
        return self._get('/api/dashboard', exchange=exchange)

    def get_exchange_summary(self, exchange: str = None) -> Optional[Dict]:
        """获取交易所连接状态摘要"""
        health = self.get_health()
        if health and 'exchange_summary' in health:
            return health['exchange_summary']
        return None

    # ==================== 设置管理 ====================

    def get_settings(self, exchange: str = None) -> Optional[Dict]:
        """获取系统设置"""
        return self._get('/api/settings', exchange=exchange)

    def update_settings(self, settings: Dict, exchange: str = None) -> Optional[Dict]:
        """更新系统设置"""
        return self._post('/api/settings', settings, exchange=exchange)


# 单例模式
_engine_client = None


def get_engine_client() -> EngineClient:
    """获取引擎客户端实例"""
    global _engine_client
    if _engine_client is None:
        _engine_client = EngineClient()
    return _engine_client
