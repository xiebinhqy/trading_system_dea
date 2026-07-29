"""
统一配置中心
所有配置统一从环境变量读取，兼容 .env 文件和系统环境变量
"""
import os
from dotenv import load_dotenv

# 加载 .env 文件（如果存在）
load_dotenv()

# ==================== 交易所配置 ====================
BINANCE_API_KEY = os.getenv('BINANCE_API_KEY', '')
BINANCE_SECRET_KEY = os.getenv('BINANCE_SECRET_KEY', '')
PROXY_URL = os.getenv('PROXY_URL', 'http://127.0.0.1:7897')

# ==================== 交易参数 ====================
MAX_POSITION_USDT = float(os.getenv('MAX_POSITION_USDT', 50))       # 单次最大开仓金额
MIN_AMOUNT = float(os.getenv('MIN_AMOUNT', 0.001))                  # 最小下单数量（如BTC）
MAX_DAILY_LOSS_USDT = float(os.getenv('MAX_DAILY_LOSS_USDT', 30))   # 每日最大亏损限额
DEFAULT_LEVERAGE = int(os.getenv('DEFAULT_LEVERAGE', 3))            # 默认杠杆倍数
STOP_LOSS_PERCENT = float(os.getenv('STOP_LOSS_PERCENT', 2))        # 固定止损百分比
TAKE_PROFIT_PERCENT = float(os.getenv('TAKE_PROFIT_PERCENT', 4))    # 固定止盈百分比
TRAILING_STOP_PERCENT = float(os.getenv('TRAILING_STOP_PERCENT', 1)) # 追踪止损百分比
MAX_POSITIONS_COUNT = int(os.getenv('MAX_POSITIONS_COUNT', 1))       # 同时最大持仓数量
MAX_ERRORS_PER_DAY = int(os.getenv('MAX_ERRORS_PER_DAY', 10))        # 每日最大API错误次数

# ==================== 策略配置 ====================
DEFAULT_STRATEGY = os.getenv('DEFAULT_STRATEGY', 'MA99_MTF')
USE_CONSENSUS_STRATEGY = os.getenv('USE_CONSENSUS_STRATEGY', 'false').lower() == 'true'
STRATEGIES_ENABLED = os.getenv('STRATEGIES_ENABLED', 'MA99_MTF').split(',')

# 监控的币种和周期
SYMBOLS = ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT',
           'ADA/USDT', 'AVAX/USDT', 'LINK/USDT', 'DOGE/USDT', 'DOT/USDT']
TIMEFRAMES = ['15m', '1h', '4h']

# ==================== AI 配置 ====================
DEEPSEEK_API_KEY = os.getenv('DEEPSEEK_API_KEY', '')
DEEPSEEK_MODEL = os.getenv('DEEPSEEK_MODEL', 'deepseek-chat')

# ==================== 通知配置 ====================
TELEGRAM_BOT_TOKEN = os.getenv('TELEGRAM_BOT_TOKEN', '')
TELEGRAM_CHAT_ID = os.getenv('TELEGRAM_CHAT_ID', '')

EMAIL_ENABLED = os.getenv('EMAIL_ENABLED', 'false').lower() == 'true'
EMAIL_HOST = os.getenv('EMAIL_HOST', 'smtp.gmail.com')
EMAIL_PORT = int(os.getenv('EMAIL_PORT', 587))
EMAIL_USER = os.getenv('EMAIL_USER', '')
EMAIL_PASSWORD = os.getenv('EMAIL_PASSWORD', '')
EMAIL_TO = os.getenv('EMAIL_TO', '')

# ==================== 核心引擎服务配置（双进程架构） ====================
ENGINE_HOST = os.getenv('ENGINE_HOST', '127.0.0.1')
ENGINE_PORT = int(os.getenv('ENGINE_PORT', 5001))
ENGINE_BASE_URL = os.getenv('ENGINE_BASE_URL', f'http://{ENGINE_HOST}:{ENGINE_PORT}')
ENGINE_TIMEOUT = int(os.getenv('ENGINE_TIMEOUT', 30))
ENGINE_RETRY_COUNT = int(os.getenv('ENGINE_RETRY_COUNT', 2))

# ==================== 安全配置 ====================
ADMIN_PASSWORD_HASH = os.getenv('ADMIN_PASSWORD_HASH', '')
TOKEN_SECRET = os.getenv('TOKEN_SECRET', os.urandom(32).hex())

# ==================== 系统配置 ====================
LOG_LEVEL = os.getenv('LOG_LEVEL', 'INFO')
DEBUG = os.getenv('DEBUG', 'false').lower() == 'true'

# ==================== 路径配置 ====================
# 项目根目录
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(PROJECT_ROOT, 'data')

# 确保数据目录存在
os.makedirs(DATA_DIR, exist_ok=True)

# 数据库路径
TRADE_DB_PATH = os.path.join(DATA_DIR, 'trade_history.db')

# 日志文件路径
SIGNAL_LOG_FILE = os.path.join(DATA_DIR, 'trade_signals.json')
SIGNAL_HISTORY_FILE = os.path.join(DATA_DIR, 'signals_history.jsonl')
SIGNAL_MEMORY_FILE = os.path.join(PROJECT_ROOT, 'signal_memory.json')
STRATEGY_CONFIG_FILE = os.path.join(DATA_DIR, 'strategy_config.json')
WEB_ADMIN_LOG_FILE = os.path.join(DATA_DIR, 'web_admin.log')