package main

import (
	"log"
	"time"

	"github.com/crydea/backend/internal/config"
	"github.com/crydea/backend/internal/exchange"
	"github.com/crydea/backend/internal/executor"
	"github.com/crydea/backend/internal/handler"
	"github.com/crydea/backend/internal/middleware"
	"github.com/crydea/backend/internal/model"
	"github.com/crydea/backend/internal/risk"
	"github.com/crydea/backend/internal/simulation"
	"github.com/crydea/backend/internal/strategy"
	"github.com/crydea/backend/internal/ws"
	"github.com/gin-gonic/gin"
	"github.com/joho/godotenv"
)

func main() {
	_ = godotenv.Load()

	cfg := config.Load()

	middleware.InitJWT(cfg.JWTSecret)
	ws.InitJWT(cfg.JWTSecret)

	db := model.InitDB(cfg)

	exchangeManager := exchange.GetManager()
	exchangeManager.InitDefault()

	// 预热K线缓存 — 后台异步获取，确保前端在2秒内能加载到K线数据
	// 优先使用OKX数据源，与前端展示保持一致
	go func() {
		log.Println("[Server] 正在预热K线数据缓存 (OKX数据源)...")
		okxClient := exchange.GetOKXClient()
		symbols := []string{"BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "DOGEUSDT", "XRPUSDT", "ADAUSDT", "AVAXUSDT", "DOTUSDT", "LINKUSDT", "MATICUSDT"}
		intervals := []string{"1m", "5m", "15m", "30m", "1h", "4h", "1d"}
		for _, symbol := range symbols {
			for _, interval := range intervals {
				_, err := okxClient.FetchKlines(symbol, interval, 200)
				_ = err // 静默忽略错误，失败不影响启动
			}
		}
		log.Println("[Server] K线数据缓存预热完成")
	}()

	riskEngine := risk.NewEngine()
	riskEngine.InitDefault()
	riskEngine.SetMode("simulation")

	strategyRegistry := strategy.GetRegistry()
	strategyRegistry.Init(exchangeManager)
	strategyRegistry.InitDefaultStrategies()

	riskNotifier := risk.SetupDefaultNotifier(riskEngine)

	authHandler := handler.NewAuthHandler(db)
	marketHandler := handler.NewMarketHandler(exchangeManager)
	tradeHandler := handler.NewTradeHandler(exchangeManager)
	strategyHandler := handler.NewStrategyHandler(strategyRegistry)
	riskHandler := handler.NewRiskHandler(riskEngine, exchangeManager)
	backtestHandler := handler.NewBacktestHandler(exchangeManager, strategyRegistry)
	statsHandler := handler.NewStatsHandler(exchangeManager)
	apiKeyHandler := handler.NewAPIKeyHandler(db)
	walletHandler := handler.NewWalletHandler(db)
	_ = riskNotifier

	modeHandler := handler.NewModeHandler(exchangeManager)

	simHandler := simulation.NewHandler(db, exchangeManager)

	mockEx, _ := exchangeManager.Get(exchange.ExchangeMock)
	orderExecutor := executor.NewOrderExecutor(db, mockEx)
	orderExecutor.SetExchangeManager(exchangeManager)

	strategyRegistry.SetExecutor(orderExecutor)

	stopLossEngine := risk.NewStopLossEngine(exchangeManager)
	stopLossEngine.SetExecutor(orderExecutor)

	wsHub := ws.GetGlobalHub()
	wsHub.Start(exchangeManager)
	wsHub.SetSimEngine(simHandler.GetEngine())
	risk.RegisterWSPush(stopLossEngine, wsHub)

	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			for id, inst := range strategyRegistry.GetAllInstances() {
				if inst.GetStatus() == strategy.StatusRunning {
					cfg := inst.GetConfig()
					positions, _ := orderExecutor.GetPositions(id)
					totalPNL := 0.0
					totalInvested := 0.0
					for _, p := range positions {
						totalInvested += p.Quantity * p.EntryPrice
						totalPNL += p.UnrealizedPNL
					}
					acc, _ := simHandler.GetEngine().GetAccountManager().GetAccount(cfg.UserID)
					totalBalance := acc.Equity
					_ = stopLossEngine.CheckStopLoss(cfg.UserID, id, totalInvested, totalPNL, totalBalance, len(positions))
				}
			}
		}
	}()

	r := gin.Default()

	r.Use(func(c *gin.Context) {
		c.Header("Access-Control-Allow-Origin", "*")
		c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Origin, Content-Type, Authorization")
		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}
		c.Next()
	})

	api := r.Group("/api")
	{
		auth := api.Group("/auth")
		{
			auth.POST("/login", authHandler.Login)
			auth.POST("/register", authHandler.Register)
		}

		market := api.Group("/market")
		{
			market.GET("/tickers", marketHandler.GetTickers)
			market.GET("/ticker/:symbol", marketHandler.GetTicker)
			market.GET("/depth/:symbol", marketHandler.GetOrderBook)
			market.GET("/klines/:symbol", marketHandler.GetKlines)
			market.GET("/symbols", marketHandler.GetSupportedSymbols)
		}

		protected := api.Group("")
		protected.Use(middleware.AuthRequired)
		{
			protected.GET("/profile", authHandler.GetProfile)

			protected.POST("/order", tradeHandler.PlaceOrder)
			protected.DELETE("/order/:symbol/:orderId", tradeHandler.CancelOrder)
			protected.GET("/order/:symbol/:orderId", tradeHandler.GetOrder)
			protected.GET("/orders/open", tradeHandler.GetOpenOrders)
			protected.GET("/orders/history", tradeHandler.GetOrderHistory)

			protected.GET("/account/balances", tradeHandler.GetBalances)
			protected.GET("/account/balance/:asset", tradeHandler.GetBalance)

			strategyRoutes := protected.Group("/strategies")
			{
				strategyRoutes.GET("/templates", strategyHandler.ListStrategies)
				strategyRoutes.GET("/templates/:type", strategyHandler.GetStrategySchema)
				strategyRoutes.POST("/create", strategyHandler.CreateStrategy)
				strategyRoutes.POST("/:id/start", strategyHandler.StartStrategy)
				strategyRoutes.POST("/:id/stop", strategyHandler.StopStrategy)
				strategyRoutes.GET("/:id", strategyHandler.GetStrategyStatus)
				strategyRoutes.GET("/running", strategyHandler.ListRunningStrategies)
			}

			backtestRoutes := protected.Group("/backtest")
			{
				backtestRoutes.POST("/run", backtestHandler.RunBacktest)
			}

			protected.GET("/apikeys", apiKeyHandler.ListAPIKeys)
			protected.POST("/apikeys", apiKeyHandler.CreateAPIKey)
			protected.DELETE("/apikeys/:id", apiKeyHandler.DeleteAPIKey)
			protected.POST("/apikeys/test", apiKeyHandler.TestAPIKey)
			protected.GET("/apikeys/exchanges", apiKeyHandler.ListExchangeStatuses)

			protected.GET("/wallet/balance", walletHandler.GetBalance)
			protected.POST("/wallet/credit", walletHandler.Credit)
			protected.GET("/wallet/transactions", walletHandler.GetTransactions)

			sim := protected.Group("/simulation")
			{
				sim.GET("/overview", simHandler.GetOverview)
				sim.GET("/positions", simHandler.GetPositions)
				sim.GET("/orders", simHandler.GetOrders)
				sim.GET("/trades", simHandler.GetTrades)
			}

			protected.GET("/simulation/market", simHandler.GetMarketData)

			protected.GET("/stats/overview", statsHandler.GetStrategyStats)
			protected.GET("/stats/trade-report", statsHandler.GetTradeReport)
			protected.GET("/stats/pnl", statsHandler.GetPNLAnalysis)

			modeRoutes := protected.Group("/trade/mode")
			{
				modeRoutes.GET("", modeHandler.GetMode)
				modeRoutes.POST("", modeHandler.SetMode)
				modeRoutes.GET("/limits", modeHandler.GetLiveLimits)
				modeRoutes.POST("/limits", modeHandler.SetLiveLimits)
			}

			riskRoutes := protected.Group("/risk")
			{
				riskRoutes.POST("/evaluate", riskHandler.EvaluateOrder)
				riskRoutes.GET("/rules", riskHandler.GetRules)
				riskRoutes.PUT("/rules", riskHandler.SetRuleEnabled)
				riskRoutes.GET("/alerts", riskHandler.GetAlerts)
				riskRoutes.GET("/alerts/pending", riskHandler.GetPendingAlerts)
				riskRoutes.POST("/alerts/:id/resolve", riskHandler.ResolveAlert)
			}
		}

		admin := api.Group("/admin")
		admin.Use(middleware.AuthRequired)
		admin.Use(middleware.AdminRequired)
		{
			admin.GET("/dashboard", func(c *gin.Context) {
				runningCount := len(strategyRegistry.GetAllInstances())
				c.JSON(200, gin.H{"code": 200, "message": "success", "data": gin.H{
					"totalUsers":       0,
					"activeStrategies": runningCount,
					"todayVolume":      "0",
					"pendingAlerts":    0,
				}})
			})
			admin.GET("/users", func(c *gin.Context) {
				c.JSON(200, gin.H{"code": 200, "message": "success", "data": []interface{}{}})
			})
			admin.GET("/stop-loss-events", func(c *gin.Context) {
				c.JSON(200, gin.H{"code": 200, "message": "success", "data": []interface{}{}})
			})
		}

		api.GET("/health", func(c *gin.Context) {
			c.JSON(200, gin.H{"code": 200, "message": "ok", "data": nil})
		})
	}

	r.GET("/ws", ws.HandleWebSocket(wsHub))

	log.Printf("Server starting on port %s", cfg.ServerPort)
	if err := r.Run(":" + cfg.ServerPort); err != nil {
		log.Fatalf("Failed to start server: %v", err)
	}
}
