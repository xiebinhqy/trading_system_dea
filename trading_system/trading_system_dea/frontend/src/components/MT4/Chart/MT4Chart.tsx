import React, { useRef, useEffect, useState, useCallback } from 'react';
import { MT4Theme } from '../../../styles/mt4-theme';
import { useMT4Store } from '../../../store/useMT4Store';
import { useChartStore } from '../../../hooks/useChartStore';
import { useLightweightChart } from '../../../hooks/useLightweightChart';
import { ohlcvAPI } from '../../../api/client';
import { useAppStore } from '../../../store/useAppStore';
import IndicatorsPanel from './IndicatorsPanel';
import OrderBook from './OrderBook';

interface KLineItem {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * ─── OKX 公共 REST API 直连（无需认证，绕过 exchange enabled 检查）───
 * 当后台 API 不可用时，直接访问 OKX 公共接口获取 K 线数据
 */
const OKX_REST = 'https://www.okx.com/api/v5/market';
const OKX_SYMBOL_MAP: Record<string, string> = {
  'BTC-USDT': 'BTC-USDT-SWAP', 'BTC/USDT': 'BTC-USDT-SWAP',
  'ETH-USDT': 'ETH-USDT-SWAP', 'ETH/USDT': 'ETH-USDT-SWAP',
  'SOL-USDT': 'SOL-USDT-SWAP', 'SOL/USDT': 'SOL-USDT-SWAP',
  'DOGE-USDT': 'DOGE-USDT-SWAP', 'DOGE/USDT': 'DOGE-USDT-SWAP',
  'XRP-USDT': 'XRP-USDT-SWAP', 'XRP/USDT': 'XRP-USDT-SWAP',
  'BNB-USDT': 'BNB-USDT-SWAP', 'BNB/USDT': 'BNB-USDT-SWAP',
  'ADA-USDT': 'ADA-USDT-SWAP', 'ADA/USDT': 'ADA-USDT-SWAP',
  'AVAX-USDT': 'AVAX-USDT-SWAP', 'AVAX/USDT': 'AVAX-USDT-SWAP',
};
const OKX_BAR_MAP: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m',
  '1h': '1H', '2h': '2H', '4h': '4H', '6h': '6H', '8h': '8H', '12h': '12H',
  '1d': '1D', '1w': '1W', '1M': '1M',
};

async function fetchOKXOHLCV(symbol: string, interval: string, limit = 300): Promise<KLineItem[]> {
  const okxSymbol = OKX_SYMBOL_MAP[symbol];
  if (!okxSymbol) throw new Error(`不支持的交易对: ${symbol}`);
  const bar = OKX_BAR_MAP[interval] || '1H';
  const resp = await fetch(`${OKX_REST}/candles?instId=${okxSymbol}&bar=${bar}&limit=${limit}`);
  if (!resp.ok) throw new Error(`OKX HTTP ${resp.status}`);
  const data = await resp.json();
  if (data.code !== '0') throw new Error(`OKX ${data.msg}`);
  return data.data
    .slice()
    .reverse()
    .map((c: string[]) => ({
      time: Math.floor(parseInt(c[0], 10) / 1000),
      open: parseFloat(c[3]),
      high: parseFloat(c[4]),
      low: parseFloat(c[5]),
      close: parseFloat(c[2]),
      volume: parseFloat(c[1]),
    }));
}

// ─── Binance direct connect ───
const BINANCE_REST = 'https://fapi.binance.com';
const BINANCE_SYMBOL_MAP: Record<string, string> = {
  'BTC-USDT': 'BTCUSDT', 'BTC/USDT': 'BTCUSDT',
  'ETH-USDT': 'ETHUSDT', 'ETH/USDT': 'ETHUSDT',
  'SOL-USDT': 'SOLUSDT', 'SOL/USDT': 'SOLUSDT',
  'DOGE-USDT': 'DOGEUSDT', 'DOGE/USDT': 'DOGEUSDT',
  'XRP-USDT': 'XRPUSDT', 'XRP/USDT': 'XRPUSDT',
  'BNB-USDT': 'BNBUSDT', 'BNB/USDT': 'BNBUSDT',
  'ADA-USDT': 'ADAUSDT', 'ADA/USDT': 'ADAUSDT',
  'AVAX-USDT': 'AVAXUSDT', 'AVAX/USDT': 'AVAXUSDT',
};
const BINANCE_INTERVAL_MAP: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m',
  '1h': '1h', '2h': '2h', '4h': '4h', '6h': '6h', '8h': '8h', '12h': '12h',
  '1d': '1d', '1w': '1w', '1M': '1M',
};
async function fetchBinanceOHLCV(symbol: string, interval: string, limit = 300): Promise<KLineItem[]> {
  const s = BINANCE_SYMBOL_MAP[symbol];
  if (!s) throw new Error('不支持的交易对: ' + symbol);
  const intr = BINANCE_INTERVAL_MAP[interval] || '1h';
  const resp = await fetch(BINANCE_REST + '/fapi/v1/klines?symbol=' + s + '&interval=' + intr + '&limit=' + limit);
  if (!resp.ok) throw new Error('Binance HTTP ' + resp.status);
  const data: any[] = await resp.json();
  if (!Array.isArray(data)) throw new Error('Binance 返回非数组');
  return data.map(c => ({
    time: Math.floor(parseInt(c[0]) / 1000),
    open: parseFloat(c[1]), high: parseFloat(c[2]),
    low: parseFloat(c[3]), close: parseFloat(c[4]), volume: parseFloat(c[5]),
  }));
}

// ─── Bybit direct connect ───
const BYBIT_REST = 'https://api.bybit.com';
const BYBIT_SYMBOL_MAP: Record<string, string> = {
  'BTC-USDT': 'BTCUSDT', 'BTC/USDT': 'BTCUSDT',
  'ETH-USDT': 'ETHUSDT', 'ETH/USDT': 'ETHUSDT',
  'SOL-USDT': 'SOLUSDT', 'SOL/USDT': 'SOLUSDT',
  'DOGE-USDT': 'DOGEUSDT', 'DOGE/USDT': 'DOGEUSDT',
  'XRP-USDT': 'XRPUSDT', 'XRP/USDT': 'XRPUSDT',
  'BNB-USDT': 'BNBUSDT', 'BNB/USDT': 'BNBUSDT',
  'ADA-USDT': 'ADAUSDT', 'ADA/USDT': 'ADAUSDT',
  'AVAX-USDT': 'AVAXUSDT', 'AVAX/USDT': 'AVAXUSDT',
};
const BYBIT_INTERVAL_MAP: Record<string, string> = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30',
  '1h': '60', '2h': '120', '4h': '240', '6h': '360', '8h': '480', '12h': '720',
  '1d': 'D', '1w': 'W', '1M': 'M',
};
async function fetchBybitOHLCV(symbol: string, interval: string, limit = 300): Promise<KLineItem[]> {
  const s = BYBIT_SYMBOL_MAP[symbol];
  if (!s) throw new Error('不支持的交易对: ' + symbol);
  const intr = BYBIT_INTERVAL_MAP[interval] || '60';
  const resp = await fetch(BYBIT_REST + '/v5/market/kline?category=linear&symbol=' + s + '&interval=' + intr + '&limit=' + limit);
  if (!resp.ok) throw new Error('Bybit HTTP ' + resp.status);
  const data: any = await resp.json();
  if (data.retCode !== 0) throw new Error('Bybit ' + data.retMsg);
  return (data.result?.list || []).slice().reverse().map((c: any[]) => ({
    time: Math.floor(parseInt(c[0]) / 1000),
    open: parseFloat(c[1]), high: parseFloat(c[2]),
    low: parseFloat(c[3]), close: parseFloat(c[4]), volume: parseFloat(c[5]),
  }));
}

// ─── Select fetch function by exchange ───
function getOHLCVFallback(exchange: string) {
  switch (exchange) {
    case 'okx': case 'OKX': return { fetch: fetchOKXOHLCV, name: 'OKX' };
    case 'binance': case 'Binance': case 'BNB': return { fetch: fetchBinanceOHLCV, name: 'Binance' };
    case 'bybit': case 'Bybit': return { fetch: fetchBybitOHLCV, name: 'Bybit' };
    default: return { fetch: fetchOKXOHLCV, name: 'OKX(默认)' };
  }
}

const MT4Chart: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { activeSymbol, timeframe } = useMT4Store();
  const currentExchange = useAppStore((s) => s.currentExchange);
  const {
    indicators,
    addIndicator,
    removeIndicator,
    toggleIndicator,
    updateIndicatorParam,
    showIndicatorsPanel,
    toggleIndicatorsPanel,
    showOrderBook,
    activeDrawingTool,
  } = useChartStore();

  const {
    chartReady,
    setCandlestickData,
    setVolumeData,
    updateCandlestick,
    fitContent,
  } = useLightweightChart(containerRef, {
    height: 0, // 由父容器控制
    background: '#0d111c',
    textColor: '#8899aa',
    gridColor: '#1a2a3a',
    borderColor: '#2a3a4a',
  });

  // 获取K线数据（先尝试后台API，失败则直连OKX公共REST API）
  const fetchKLineData = useCallback(async () => {
    if (!activeSymbol) return;
    setLoading(true);
    setError(null);

    const parseKlineData = (rawData: any[]): KLineItem[] => {
      return rawData
        .map((item: any) => {
          if (Array.isArray(item)) {
            return {
              time: Math.floor(item[0] / 1000),
              open: Number(item[1]),
              high: Number(item[2]),
              low: Number(item[3]),
              close: Number(item[4]),
              volume: Number(item[5]),
            };
          }
          return {
            time: Math.floor((item.timestamp || item.time) / 1000),
            open: Number(item.open),
            high: Number(item.high),
            low: Number(item.low),
            close: Number(item.close),
            volume: Number(item.volume),
          };
        })
        .filter((d: KLineItem) => d.time > 0 && d.open > 0)
        .sort((a: KLineItem, b: KLineItem) => a.time - b.time);
    };

    const applyData = (klineData: KLineItem[]) => {
      if (klineData.length > 0) {
        setCandlestickData(klineData);
        setVolumeData(klineData);
        fitContent();
      }
    };

    let klineData: KLineItem[] = [];

    // 1) 先尝试后台 API
    try {
      const res = await ohlcvAPI.getOHLCV({
        symbol: activeSymbol,
        timeframe,
        limit: 300,
        exchange: currentExchange,
      });
      const rawData = res.data?.ohlcv || res.data?.data || [];
      if (Array.isArray(rawData) && rawData.length > 0) {
        klineData = parseKlineData(rawData);
        console.log('[MT4Chart] 后台API成功, 获取', klineData.length, '条K线');
      }
    } catch (err) {
      console.warn('[MT4Chart] 后台API获取失败，尝试OKX直连:', err);
    }

    // 2) 后台无数据时，直连OKX公共REST API
    if (klineData.length === 0) {
      try {
        klineData = await fetchOKXOHLCV(activeSymbol, timeframe, 300);
        console.log('[MT4Chart] OKX直连成功, 获取', klineData.length, '条K线');
      } catch (err) {
        console.error('[MT4Chart] OKX直连也失败:', err);
        setError('K线数据获取失败（后台API和OKX直连均不可用）');
      }
    }

    if (klineData.length > 0) {
      applyData(klineData);
    }

    setLoading(false);
  }, [activeSymbol, timeframe, currentExchange, setCandlestickData, setVolumeData, fitContent]);

  // 当 symbol / timeframe 变化时重新加载
  useEffect(() => {
    if (chartReady && activeSymbol) {
      fetchKLineData();
    }
  }, [chartReady, activeSymbol, timeframe, fetchKLineData]);

  // K线自动刷新：固定每3秒拉取最新数据
  useEffect(() => {
    if (!activeSymbol || !chartReady) return;

    const pollMs = 3_000;

    const timer = setInterval(() => {
      fetchKLineData();
    }, pollMs);

    return () => clearInterval(timer);
  }, [activeSymbol, timeframe, chartReady, fetchKLineData]);

  // 实时K线推送：监听 realtime_ohlcv 事件，同步交易所价格变动
  useEffect(() => {
    if (!chartReady || !activeSymbol) return;

    const handler = (e: CustomEvent) => {
      const { detail } = e;
      if (!detail) return;
      if (detail.symbol !== activeSymbol || detail.timeframe !== timeframe) return;
      const { open, high, low, close, volume, time } = detail;
      if (open === undefined || time === undefined) return;
      // 更新最后一根蜡烛
      updateCandlestick({
        time: Math.floor(time / 1000),
        open: Number(open),
        high: Number(high),
        low: Number(low),
        close: Number(close),
        volume: Number(volume || 0),
      });
    };

    window.addEventListener('realtime_ohlcv', handler as EventListener);
    return () => window.removeEventListener('realtime_ohlcv', handler as EventListener);
  }, [chartReady, activeSymbol, timeframe, updateCandlestick]);

  // 重新加载按钮
  const handleRefresh = () => {
    fetchKLineData();
  };

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        background: '#0d111c',
        display: 'flex',
      }}
    >
      {/* 图表区域 */}
      <div style={{ flex: 1, position: 'relative', minWidth: 0 }}>
        {/* 图表容器 */}
        <div
          ref={containerRef}
          style={{
            width: '100%',
            height: '100%',
          }}
        />

        {/* 加载中 */}
        {loading && (
          <div
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              fontSize: MT4Theme.fontSize.xs,
              color: MT4Theme.textMuted,
              background: 'rgba(13, 17, 28, 0.8)',
              padding: '2px 8px',
              borderRadius: 2,
            }}
          >
            加载中...
          </div>
        )}

        {/* 错误提示 */}
        {error && !loading && (
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              textAlign: 'center',
              color: MT4Theme.textMuted,
              fontSize: MT4Theme.fontSize.sm,
            }}
          >
            <div style={{ marginBottom: 8 }}>{error}</div>
            <button
              onClick={handleRefresh}
              style={{
                padding: '4px 12px',
                background: MT4Theme.accent,
                color: MT4Theme.textAccent,
                border: 'none',
                borderRadius: 2,
                cursor: 'pointer',
                fontSize: MT4Theme.fontSize.xs,
              }}
            >
              重新加载
            </button>
          </div>
        )}

        {/* 无品种提示 */}
        {!activeSymbol && !loading && (
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              textAlign: 'center',
              color: MT4Theme.textMuted,
              fontSize: MT4Theme.fontSize.lg,
            }}
          >
            <div style={{ fontSize: 32, opacity: 0.3, marginBottom: 8 }}>📊</div>
            <div>选择交易品种查看行情</div>
          </div>
        )}

        {/* 右上角品种信息 */}
        {activeSymbol && !error && (
          <div
            style={{
              position: 'absolute',
              top: 4,
              left: 8,
              fontSize: MT4Theme.fontSize.xs,
              color: MT4Theme.textMuted,
              display: 'flex',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <span style={{ color: MT4Theme.textPrimary, fontWeight: 600 }}>
              {activeSymbol}
            </span>
            <span style={{ color: MT4Theme.accent }}>{timeframe}</span>
          </div>
        )}

        {/* 指标面板 */}
        {showIndicatorsPanel && (
          <IndicatorsPanel
            indicators={indicators}
            onAddIndicator={addIndicator}
            onRemoveIndicator={removeIndicator}
            onToggleIndicator={toggleIndicator}
            onUpdateParam={updateIndicatorParam}
            onClose={toggleIndicatorsPanel}
          />
        )}

        {/* 画线工具状态提示 */}
        {activeDrawingTool !== 'none' && (
          <div
            style={{
              position: 'absolute',
              bottom: 8,
              left: '50%',
              transform: 'translateX(-50%)',
              background: 'rgba(0,0,0,0.7)',
              color: MT4Theme.textAccent,
              fontSize: MT4Theme.fontSize.xs,
              padding: '2px 10px',
              borderRadius: 3,
              pointerEvents: 'none',
            }}
          >
            画线模式: {activeDrawingTool}
          </div>
        )}
      </div>

      {/* 深度图侧边栏 */}
      {showOrderBook && (
        <div
          style={{
            flexShrink: 0,
            borderLeft: `1px solid ${MT4Theme.borderPrimary}`,
            overflow: 'auto',
          }}
        >
          <OrderBook width={220} height={600} />
        </div>
      )}
    </div>
  );
};

export default MT4Chart;