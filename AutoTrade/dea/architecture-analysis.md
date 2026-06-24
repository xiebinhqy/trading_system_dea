# JMWL-AutoTrade 全面架构分析报告

> 最后更新: 2026-06-24

---

## 1. 系统架构概览

### 整体架构

这是一个 **Go 单体应用**，采用模块化架构，前端通过 REST API (Gin) 交互，AI 交易引擎为核心驱动力。

```
┌─────────────────────────────────────────────────────────────┐
│                     Frontend (Web UI)                       │
│                     + Telegram Bot                          │
└─────────────────┬───────────────────────────────────────────┘
                  │ HTTP REST API (Gin)
┌─────────────────▼───────────────────────────────────────────┐
│  API Layer (api/) - 路由、认证、请求处理                    │
│  - JWT Middleware (auth/)                                   │
│  - 用户管理、交易所配置、模型配置、策略管理                 │
└─────────────────┬───────────────────────────────────────────┘
┌─────────────────▼───────────────────────────────────────────┐
│  Manager (manager/) - 交易员生命周期管理                    │
│  - TraderManager: 在内存中管理多个 AutoTrader 实例         │
│  - 启动/停止/热加载                                         │
└──────┬──────────────────────────────────────────────────────┘
┌──────▼──────────────────────────────────────────────────────┐
│  Trading Engine (trader/)                                   │
│  - AutoTrader: 核心交易循环                                 │
│  - 交易所适配器: binance/okx/bybit/bitget/hyperliquid/aster │
│    /lighter/gate/kucoin/indodax                            │
│  - Grid Trading 网格交易                                    │
│  - Order Sync 订单同步                                      │
└──────┬──────────────────────────────────────────────────────┘
┌──────▼──────────────────────────────────────────────────────┐
│  AI Decision (kernel/) - AI 决策引擎                        │
│  - StrategyEngine: 策略执行引擎                             │
│  - Prompt Builder: 构建 System/User Prompt                  │
│  - AI Response Parser: 解析 AI 输出的 JSON 决策            │
│  - 市场数据获取、量化数据聚合                               │
└──────┬──────────────────────────────────────────────────────┘
┌──────▼──────────────────────────────────────────────────────┐
│  AI Client (mcp/) - AI API 客户端                           │
│  - MCP Client: OpenAI 兼容 API 调用                         │
│  - Provider: deepseek/openaigrok/gemini/claude/qwen/kimi   │
│  - x402 Payment: 基于 Base USDC 的按次付费协议             │
│  - Streaming SSE 支持                                       │
└──────┬──────────────────────────────────────────────────────┘
┌──────▼──────────────────────────────────────────────────────┐
│  Data Layer (store/) - GORM 数据库存储                     │
│  - SQLite / PostgreSQL                                      │
│  - 加密存储 (EncryptedString GORM 自定义类型)              │
│  - 交易、决策、仓位、策略、用户、模型、交易所              │
└─────────────────────────────────────────────────────────────┘
```

### 数据流

```
交易所 ──(同步)──▶ AutoTrader ──(构建 Context)──▶ StrategyEngine
                                                        │
                                                        ▼
                                                  AI Client (MCP)
                                                        │
                                                        ▼
                                                  AI API (DeepSeek 等)
                                                        │
                                                        ▼
                                              AI Response Parser
                                                        │
                                         ┌──────────────┴──────────────┐
                                         ▼                             ▼
                                    执行交易 (开平仓)           写入 Decision Record
                                                                 到数据库
```

## 2. 核心模块详解

### 2.1 入口点 (main.go)

- 加载 `.env` → 初始化日志 → 配置 → 加密服务 → 数据库 → JWT → TraderManager → API Server → Telegram Bot
- 启动顺序有严格要求：加密服务必须在数据库之前初始化

### 2.2 加密模块 (crypto/crypto.go)

- **双层加密架构**：
  - 存储加密：AES-256-GCM (使用 `DATA_ENCRYPTION_KEY`)
  - 传输加密：RSA-OAEP 包装 AES Key + AES-GCM (前端浏览器加密)
- `EncryptedString` 自定义 GORM 类型：自动在读写数据库时加密/解密 API Keys
- 支持 RSA PKCS1/PKCS8 私钥格式

### 2.3 API 层 (api/)

- Gin 框架，CORS 全开放
- 公开路由 vs 认证路由 (JWT Bearer Token + Token黑名单)
- 交易所配置支持加密传输 (`TRANSPORT_ENCRYPTION` 开关控制)

### 2.4 AI 交易引擎 (trader/ + kernel/)

- **AI 核心循环**: 构建上下文 → 调用 AI → 解析响应 → 执行交易 → 记录日志
- **安全模式**: AI 连续 3 次失败后自动激活，仅允许平仓
- **多时间框架分析**: 支持 1m/3m/5m/15m/1h/4h
- **风控**: 每日盈亏重置、最大持仓数、杠杆限制、最小置信度

### 2.5 AI MCP 客户端 (mcp/)

- 多 Provider 支持: DeepSeek, OpenAI, Claude, Gemini, Grok, Qwen, Kimi, MiniMax
- x402 支付协议: Base 链上 USDC 按次付费
- SSE Streaming 支持

### 2.6 交易所适配器 (trader/)

- **CEX**: Binance, Bybit, OKX, Bitget, Gate.io, KuCoin, Indodax
- **DEX**: Hyperliquid, Aster DEX, LIGHTER DEX

## 3. 代码质量评估

| 维度 | 评分 | 备注 |
|------|------|------|
| 模块化 | ⭐⭐⭐⭐⭐ | 包划分清晰，职责单一 |
| 错误处理 | ⭐⭐⭐⭐ | 大部分有错误链 |
| 并发安全 | ⭐⭐⭐⭐ | 使用 sync.RWMutex |
| 日志 | ⭐⭐⭐⭐ | 详细的 Info/Debug/Warn/Error |
| 测试覆盖 | ⭐⭐⭐ | 有测试文件但覆盖不全 |
| 文档 | ⭐⭐⭐⭐⭐ | 非常详细的中英文注释 |
| 配置管理 | ⭐⭐⭐⭐⭐ | 环境变量 + 数据库双重配置 |