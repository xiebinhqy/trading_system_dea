package handler

import (
	"strconv"

	"github.com/crydea/backend/internal/exchange"
	"github.com/crydea/backend/pkg/utils"
	"github.com/gin-gonic/gin"
)

type MarketHandler struct {
	exchangeManager *exchange.Manager
}

func NewMarketHandler(mgr *exchange.Manager) *MarketHandler {
	return &MarketHandler{exchangeManager: mgr}
}

// resolveExchange 根据请求参数解析要使用的交易所
// 优先使用用户指定的exchange参数，默认返回Mock交易所
func (h *MarketHandler) resolveExchange(c *gin.Context) exchange.Exchange {
	exchangeParam := c.DefaultQuery("exchange", "")
	if exchangeParam == "" {
		// 默认使用OKX交易所，确保数据与OKX一致
		ex, err := h.exchangeManager.Get(exchange.ExchangeOKX)
		if err != nil {
			return nil
		}
		return ex
	}

	// 按参数查找对应交易所
	var exID exchange.ExchangeID
	switch exchangeParam {
	case "okx":
		exID = exchange.ExchangeOKX
	case "binance":
		exID = exchange.ExchangeBinance
	case "mock":
		exID = exchange.ExchangeMock
	default:
		// 未知交易所，回退到OKX
		ex, err := h.exchangeManager.Get(exchange.ExchangeOKX)
		if err != nil {
			return nil
		}
		return ex
	}

	ex, err := h.exchangeManager.Get(exID)
	if err != nil {
		// 如果指定交易所未注册，回退到OKX
		ex, err := h.exchangeManager.Get(exchange.ExchangeOKX)
		if err != nil {
			return nil
		}
		return ex
	}
	return ex
}

// GetTickers returns all tickers (supports ?exchange=okx|binance)
func (h *MarketHandler) GetTickers(c *gin.Context) {
	ex := h.resolveExchange(c)
	if ex == nil {
		utils.Fail(c, 500, "交易所未初始化")
		return
	}

	tickers, err := ex.GetTickers()
	if err != nil {
		utils.Fail(c, 500, "获取行情失败")
		return
	}

	utils.Success(c, tickers)
}

// GetTicker returns a single ticker by symbol (supports ?exchange=okx|binance)
func (h *MarketHandler) GetTicker(c *gin.Context) {
	symbol := c.Param("symbol")
	if symbol == "" {
		utils.Fail(c, 400, "缺少交易对参数")
		return
	}

	ex := h.resolveExchange(c)
	if ex == nil {
		utils.Fail(c, 500, "交易所未初始化")
		return
	}

	ticker, err := ex.GetTicker(symbol)
	if err != nil {
		utils.Fail(c, 404, "未找到该交易对行情")
		return
	}

	utils.Success(c, ticker)
}

// GetOrderBook returns order book for a symbol (supports ?exchange=okx|binance)
func (h *MarketHandler) GetOrderBook(c *gin.Context) {
	symbol := c.Param("symbol")
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if limit < 1 || limit > 100 {
		limit = 20
	}

	ex := h.resolveExchange(c)
	if ex == nil {
		utils.Fail(c, 500, "交易所未初始化")
		return
	}

	book, err := ex.GetOrderBook(symbol, limit)
	if err != nil {
		utils.Fail(c, 404, "未找到该交易对深度")
		return
	}

	utils.Success(c, book)
}

// GetKlines returns kline/candlestick data (supports ?exchange=okx|binance)
func (h *MarketHandler) GetKlines(c *gin.Context) {
	symbol := c.Param("symbol")
	interval := c.DefaultQuery("interval", "1h")
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "100"))

	ex := h.resolveExchange(c)
	if ex == nil {
		utils.Fail(c, 500, "交易所未初始化")
		return
	}

	klines, err := ex.GetKlines(symbol, interval, limit)
	if err != nil {
		utils.Fail(c, 404, "获取K线数据失败")
		return
	}

	utils.Success(c, klines)
}

// GetSupportedSymbols returns supported trading pairs
func (h *MarketHandler) GetSupportedSymbols(c *gin.Context) {
	symbols := []gin.H{
		{"symbol": "BTCUSDT", "baseAsset": "BTC", "quoteAsset": "USDT", "pricePrecision": 2, "qtyPrecision": 6},
		{"symbol": "ETHUSDT", "baseAsset": "ETH", "quoteAsset": "USDT", "pricePrecision": 2, "qtyPrecision": 4},
		{"symbol": "BNBUSDT", "baseAsset": "BNB", "quoteAsset": "USDT", "pricePrecision": 2, "qtyPrecision": 2},
	}
	utils.Success(c, symbols)
}
