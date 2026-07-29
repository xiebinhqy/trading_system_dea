"""
统一 HTTP 请求客户端 - 代理感知的 API 调用封装
支持：
  1. 自动读取 PROXY_URL 环境变量配置代理
  2. OpenAI 兼容格式的 API 调用（用于 DeepSeek）
  3. 统一的超时、重试策略
  4. 请求日志记录
"""
import os
import json
import logging
import time
from typing import Optional, Dict, Any, List
from urllib.parse import urlparse

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

logger = logging.getLogger(__name__)


def _build_session(proxy_url: Optional[str] = None) -> requests.Session:
    """
    构建带代理和重试策略的 requests Session
    
    Args:
        proxy_url: 代理地址，如 http://127.0.0.1:10809
                   如果为 None，从环境变量 PROXY_URL 读取
                   如果为空字符串，不使用代理
    
    Returns:
        配置好的 requests.Session
    """
    session = requests.Session()
    
    # 配置重试策略
    retry_strategy = Retry(
        total=2,
        backoff_factor=0.5,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=["GET", "POST"],
    )
    adapter = HTTPAdapter(
        pool_connections=20,
        pool_maxsize=20,
        max_retries=retry_strategy,
        pool_block=False,
    )
    session.mount('https://', adapter)
    session.mount('http://', adapter)
    
    # 配置代理
    proxy = proxy_url if proxy_url is not None else os.getenv('PROXY_URL', '')
    if proxy:
        # 验证代理 URL 格式
        parsed = urlparse(proxy)
        if not parsed.scheme or not parsed.netloc:
            logger.warning(f"代理 URL 格式无效: {proxy}，将不使用代理")
        else:
            session.proxies = {
                'http': proxy,
                'https': proxy,
            }
            logger.info(f"🔌 已配置代理: {proxy}")
    
    # 设置默认超时（通过 monkey-patch）
    _original_request = requests.Session.request
    def _patched_request(self, method, url, **kwargs):
        if 'timeout' not in kwargs:
            kwargs['timeout'] = (10, 30)  # (connect_timeout, read_timeout)
        return _original_request(self, method, url, **kwargs)
    session.request = _patched_request.__get__(session, requests.Session)
    
    return session


# 全局会话实例（延迟初始化，这样即使 PROXY_URL 未设置也能正常使用）
_session = None


def _get_session() -> requests.Session:
    """获取全局会话实例（单例）"""
    global _session
    if _session is None:
        _session = _build_session()
    return _session


def reset_session(proxy_url: Optional[str] = None):
    """
    重置会话（例如在运行时修改了代理配置后调用）
    
    Args:
        proxy_url: 新的代理地址，None 表示从环境变量重新读取
    """
    global _session
    _session = _build_session(proxy_url)
    logger.info("🔄 已重置 HTTP 会话")


def request(
    method: str,
    url: str,
    **kwargs
) -> requests.Response:
    """
    统一的 HTTP 请求方法（自动使用配置好的会话和代理）
    
    Args:
        method: HTTP 方法 (GET, POST, etc.)
        url: 请求 URL
        **kwargs: 传递给 requests.Session.request 的额外参数
    
    Returns:
        requests.Response
    
    Raises:
        requests.RequestException: 请求失败时抛出
    """
    session = _get_session()
    return session.request(method, url, **kwargs)


def get(url: str, **kwargs) -> requests.Response:
    """GET 请求快捷方式"""
    return request('GET', url, **kwargs)


def post(url: str, **kwargs) -> requests.Response:
    """POST 请求快捷方式"""
    return request('POST', url, **kwargs)


# ============================================================
# DeepSeek API 调用封装
# ============================================================

class DeepSeekClient:
    """
    DeepSeek API 客户端（OpenAI 兼容格式）
    自动使用统一代理配置
    """
    
    BASE_URL = "https://api.deepseek.com/v1"
    
    def __init__(self, api_key: Optional[str] = None, model: str = "deepseek-chat"):
        """
        Args:
            api_key: DeepSeek API 密钥，从环境变量 DEEPSEEK_API_KEY 读取
            model: 模型名称，默认 deepseek-chat（v4-flash）
        """
        self.api_key = api_key or os.getenv('DEEPSEEK_API_KEY', '')
        self.model = model
        self._session = _build_session()  # 独立会话，避免与其他请求互相影响
    
    @property
    def available(self) -> bool:
        """检查 API 密钥是否已配置"""
        return bool(self.api_key)
    
    def chat_completion(
        self,
        messages: List[Dict[str, str]],
        temperature: float = 0.7,
        max_tokens: int = 500,
        timeout: int = 30,
    ) -> Optional[Dict[str, Any]]:
        """
        调用 DeepSeek Chat Completion API
        
        Args:
            messages: 消息列表，格式同 OpenAI API
            temperature: 温度参数
            max_tokens: 最大生成长度
            timeout: 超时秒数
        
        Returns:
            API 响应字典，失败返回 None
        """
        if not self.available:
            logger.warning("DeepSeek API 密钥未配置，跳过 AI 分析")
            return None
        
        url = f"{self.BASE_URL}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        
        try:
            start_time = time.time()
            response = self._session.post(
                url,
                headers=headers,
                json=payload,
                timeout=timeout,
            )
            elapsed = time.time() - start_time
            
            if response.status_code == 200:
                result = response.json()
                logger.debug(f"DeepSeek API 请求成功 ({elapsed:.1f}s)")
                return result
            else:
                logger.error(
                    f"DeepSeek API 请求失败: HTTP {response.status_code} "
                    f"({elapsed:.1f}s) - {response.text[:200]}"
                )
                return None
                
        except requests.exceptions.Timeout:
            logger.error(f"DeepSeek API 请求超时 ({timeout}s)")
            return None
        except requests.exceptions.ConnectionError as e:
            logger.error(f"DeepSeek API 连接失败: {e}")
            return None
        except Exception as e:
            logger.error(f"DeepSeek API 请求异常: {e}")
            return None
    
    def extract_text(self, response: Optional[Dict[str, Any]]) -> str:
        """
        从 API 响应中提取文本内容
        
        Args:
            response: API 响应字典
        
        Returns:
            提取的文本内容，失败返回默认提示
        """
        if not response:
            return "⚠️ AI 分析暂时不可用，请严格带好止损独立决策。"
        
        try:
            choices = response.get('choices', [])
            if choices:
                content = choices[0].get('message', {}).get('content', '')
                if content:
                    return content.strip()
        except Exception as e:
            logger.error(f"解析 DeepSeek 响应失败: {e}")
        
        return "⚠️ AI 分析暂时不可用，请严格带好止损独立决策。"


# 全局 DeepSeek 客户端实例
_deepseek_client = None


def get_deepseek_client() -> DeepSeekClient:
    """获取全局 DeepSeek 客户端实例（单例）"""
    global _deepseek_client
    if _deepseek_client is None:
        _deepseek_client = DeepSeekClient()
    return _deepseek_client