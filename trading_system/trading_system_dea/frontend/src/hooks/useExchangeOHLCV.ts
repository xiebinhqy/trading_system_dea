/**
 * 直接调用交易所公开 API 获取 OHLCV 数据
 * OKX / Bybit / Binance 均为公开接口，无需认证
 * 开单/交易仍走后端 WebSocket 通道
 */
import { useEffect, useRef, useCallback, useState } from 'react';

// ─── 轻量级图表类型 ───
type CandleData = { time: number | string; open: number; high: number; low: number; close: number };
type VolumeData = { time: number | string; value: number; color: string };

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | '1w' | '1M';

// ─── 交易所标识 ───
export type ExchangeId = 'okx' | 'bybit' | 'binance';

// ─── 交易对映射 ───
const SYMBOL_MAP: Record<ExchangeId, Record<string, string>> = {
  okx: {
    'BTC-USDT': 'BTC-USDT-SWAP',
    'ETH-USDT': 'ETH-USDT-SWAP',
    'SOL-USDT': 'SOL-USDT-SWAP',
    'DOGE-USDT': 'DOGE-USDT-SWAP',
    'XRP-USDT': 'XRP-USDT-SWAP',
    'BNB-USDT': 'BNB-USDT-SWAP',
    'ADA-USDT': 'ADA-USDT-SWAP',
    'AVAX-USDT': 'AVAX-USDT-SWAP',
  },
  bybit: {
    'BTC-USDT': 'BTCUSDT',
    'ETH-USDT': 'ETHUSDT',
    'SOL-USDT': 'SOLUSDT',
    'DOGE-USDT': 'DOGEUSDT',
    'XRP-USDT': 'XRPUSDT',
    'BNB-USDT': 'BNBUSDT',
    'ADA-USDT': 'ADAUSDT',
    'AVAX-USDT': 'AVAXUSDT',
  },
  binance: {
    'BTC-USDT': 'BTCUSDT',
    'ETH-USDT': 'ETHUSDT',
    'SOL-USDT': 'SOLUSDT',
    'DOGE-USDT': 'DOGEUSDT',
    'XRP-USDT': 'XRPUSDT',
    'BNB-USDT': 'BNBUSDT',
    'ADA-USDT': 'ADAUSDT',
    'AVAX-USDT': 'AVAXUSDT',
  },
};

// ─── 时间周期映射 ───
const BAR_MAP: Record<ExchangeId, Record<Timeframe, string>> = {
  okx: { '1m': '1m', '5m': '5M', '15m': '15M', '1h': '1H', '4h': '4H', '1d': '1D', '1w': '1W', '1M': '1M' },
  bybit: { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': '1440', '1w': '10080', '1M': '43200' },
  binance: { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d', '1w': '1w', '1M': '1M' },
};

// ─── WebSocket 配置 ───
const WS_CONFIG: Record<ExchangeId, { url: string; channels: Record<Timeframe, string> }> = {
  okx: {
    url: 'wss://ws.okx.com:8443/ws/v5/public',
    channels: {
      '1m': 'candle1m', '5m': 'candle5m', '15m': 'candle15m',
      '1h': 'candle1H', '4h': 'candle4H', '1d': 'candle1D', '1w': 'candle1W', '1M': 'candle1M',
    },
  },
  bybit: {
    url: 'wss://stream.bybit.com/v5/public/linear',
    channels: {
      '1m': 'kline.1', '5m': 'kline.5', '15m': 'kline.15',
      '1h': 'kline.60', '4h': 'kline.240', '1d': 'kline.1440', '1w': 'kline.10080', '1M': 'kline.43200',
    },
  },
  binance: {
    url: 'wss://stream.binance.com:9443/ws',
    channels: {
      '1m': '1m', '5m': '5m', '15m': '15m',
      '1h': '1h', '4h': '4h', '1d': '1d', '1w': '1w', '1M': '1M',
    },
  },
};

export function useExchangeOHLCV(
  symbol: string,
  exchange: ExchangeId,
  timeframe: Timeframe,
  onCandles?: (candles: CandleData[], volumes: VolumeData[]) => void
) {
  const wsRef = useRef<WebSocket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const candlesRef = useRef<CandleData[]>([]);
  const volumesRef = useRef<VolumeData[]>([]);

  // ─── 映射交易对 ───
  const mapSymbol = useCallback((): string | null => {
    const code = symbol.replace('/', '-');
    return SYMBOL_MAP[exchange]?.[code] || code;
  }, [symbol, exchange]);

  // ─── OKX REST API ───
  const fetchOKXOHLCV = useCallback(async () => {
    const instId = mapSymbol();
    if (!instId) return;
    const bar = BAR_MAP.okx[timeframe];
    const url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${bar}`;
    const res = await fetch(url);
    const json = await res.json();
    if (json.code !== '0') throw new Error(json.msg || 'OKX API error');
    
    // OKX v5 返回: [ts_us, close, open, high, low, vol, ...] 倒序，需反转
    const data = json.data.slice().reverse();
    const candles: CandleData[] = [];
    const volumes: VolumeData[] = [];
    for (const d of data) {
      const ts = parseInt(d[0]) / 1000000; // 微秒转秒
      const open = parseFloat(d[2]);
      const high = parseFloat(d[3]);
      const low = parseFloat(d[4]);
      const close = parseFloat(d[1]);
      const vol = parseFloat(d[5]);
      candles.push({ time: ts, open, high, low, close });
      volumes.push({ time: ts, value: vol, color: close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)' });
    }
    candlesRef.current = candles;
    volumesRef.current = volumes;
    setLastUpdate(new Date());
    onCandles?.(candles, volumes);
  }, [mapSymbol, timeframe, onCandles]);

  // ─── Bybit REST API ───
  const fetchBybitOHLCV = useCallback(async () => {
    const sym = mapSymbol();
    if (!sym) return;
    const interval = BAR_MAP.bybit[timeframe];
    const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}&interval=${interval}`;
    const res = await fetch(url);
    const json = await res.json();
    if (json.retCode !== 0) throw new Error(json.retMsg || 'Bybit API error');
    
    // Bybit 返回: [ts, open, high, low, close, volume, ...]
    const data = json.result.list.slice().reverse();
    const candles: CandleData[] = [];
    const volumes: VolumeData[] = [];
    for (const d of data) {
      const ts = parseInt(d[0]) / 1000;
      const open = parseFloat(d[1]);
      const high = parseFloat(d[2]);
      const low = parseFloat(d[3]);
      const close = parseFloat(d[4]);
      const vol = parseFloat(d[5]);
      candles.push({ time: ts, open, high, low, close });
      volumes.push({ time: ts, value: vol, color: close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)' });
    }
    candlesRef.current = candles;
    volumesRef.current = volumes;
    setLastUpdate(new Date());
    onCandles?.(candles, volumes);
  }, [mapSymbol, timeframe, onCandles]);

  // ─── Binance REST API ───
  const fetchBinanceOHLCV = useCallback(async () => {
    const sym = mapSymbol();
    if (!sym) return;
    const interval = BAR_MAP.binance[timeframe];
    const url = `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${interval}&limit=200`;
    const res = await fetch(url);
    const json = await res.json();
    if (Array.isArray(json)) {
      const data = json;
      const candles: CandleData[] = [];
      const volumes: VolumeData[] = [];
      for (const d of data) {
        const ts = parseInt(d[0]) / 1000;
        const open = parseFloat(d[1]);
        const high = parseFloat(d[2]);
        const low = parseFloat(d[3]);
        const close = parseFloat(d[4]);
        const vol = parseFloat(d[5]);
        candles.push({ time: ts, open, high, low, close });
        volumes.push({ time: ts, value: vol, color: close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)' });
      }
      candlesRef.current = candles;
      volumesRef.current = volumes;
      setLastUpdate(new Date());
      onCandles?.(candles, volumes);
      return;
    }
    throw new Error('Binance API error');
  }, [mapSymbol, timeframe, onCandles]);

  // ─── 主拉取函数 ───
  const fetchOHLCV = useCallback(async () => {
    setError(null);
    try {
      switch (exchange) {
        case 'okx': await fetchOKXOHLCV(); break;
        case 'bybit': await fetchBybitOHLCV(); break;
        case 'binance': await fetchBinanceOHLCV(); break;
        default: setError(`Unknown exchange: ${exchange}`);
      }
    } catch (e: any) {
      setError(e.message || 'Failed to fetch OHLCV');
      console.error('[ExchangeOHLCV] Fetch error:', e);
    }
  }, [exchange, fetchOKXOHLCV, fetchBybitOHLCV, fetchBinanceOHLCV]);

  // ─── WebSocket 实时推送 ───
  const connectWS = useCallback(() => {
    disconnectWS();
    const instId = mapSymbol();
    if (!instId) return;
    
    const config = WS_CONFIG[exchange];
    const wsUrl = config.url;
    const channelKey = config.channels[timeframe];
    
    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      
      ws.onopen = () => {
        // 订阅 K 线
        let subscribeMsg: string;
        if (exchange === 'okx') {
          subscribeMsg = JSON.stringify({
            op: 'subscribe',
            args: [{ channel: `candle${channelKey === 'candle1m' ? '1m' : channelKey}`, instId }]
          });
        } else if (exchange === 'bybit') {
          subscribeMsg = JSON.stringify({
            op: 'subscribe',
            args: [`${channelKey}.${instId}`]
          });
        } else {
          // Binance: 连接特定 pair 流
          const pairCode = instId.toLowerCase();
          // Binance WS 需要先断开，然后用 stream 方式
          ws.close();
          return;
        }
        ws.send(subscribeMsg);
        console.log(`[ExchangeOHLCV] Subscribed to ${channelKey} for ${instId}`);
      };
      
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          
          if (exchange === 'okx') {
            // OKX v5: data = [[ts, close, open, high, low, vol, ...]]
            if (msg.data && Array.isArray(msg.data)) {
              const d = msg.data[0];
              const ts = parseInt(d[0]) / 1000;
              const open = parseFloat(d[2]);
              const high = parseFloat(d[3]);
              const low = parseFloat(d[4]);
              const close = parseFloat(d[1]);
              const vol = parseFloat(d[5]);
              
              // 更新最后一根 K 线
              const candles = candlesRef.current;
              const volumes = volumesRef.current;
              if (candles.length > 0) {
                const last = candles[candles.length - 1];
                if (last.time === ts) {
                  last.open = open;
                  last.high = Math.max(last.high, high);
                  last.low = Math.min(last.low, low);
                  last.close = close;
                  if (volumes.length > 0) {
                    volumes[volumes.length - 1].value = vol;
                    volumes[volumes.length - 1].color = close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)';
                  }
                } else {
                  candles.push({ time: ts, open, high, low, close });
                  volumes.push({ time: ts, value: vol, color: close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)' });
                }
                onCandles?.(candles, volumes);
              }
            }
          } else if (exchange === 'bybit') {
            // Bybit: { topic: "kline.60.BTCUSDT", data: { timestamp, open, high, low, close, volume, ... } }
            if (msg.data) {
              const d = msg.data;
              const ts = parseInt(d.timestamp) / 1000;
              const open = parseFloat(d.open);
              const high = parseFloat(d.high);
              const low = parseFloat(d.low);
              const close = parseFloat(d.close);
              const vol = parseFloat(d.volume);
              
              const candles = candlesRef.current;
              const volumes = volumesRef.current;
              if (candles.length > 0) {
                const last = candles[candles.length - 1];
                if (last.time === ts) {
                  last.open = open;
                  last.high = Math.max(last.high, high);
                  last.low = Math.min(last.low, low);
                  last.close = close;
                  if (volumes.length > 0) {
                    volumes[volumes.length - 1].value = vol;
                    volumes[volumes.length - 1].color = close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)';
                  }
                } else {
                  candles.push({ time: ts, open, high, low, close });
                  volumes.push({ time: ts, value: vol, color: close >= open ? 'rgba(0,200,83,0.4)' : 'rgba(255,59,48,0.4)' });
                }
                onCandles?.(candles, volumes);
              }
            }
          }
        } catch (e) {
          console.warn('[ExchangeOHLCV] WS parse error:', e);
        }
      };
      
      ws.onerror = () => {
        console.warn('[ExchangeOHLCV] WebSocket error');
      };
      
      ws.onclose = () => {
        wsRef.current = null;
        // 3秒后重连
        setTimeout(() => connectWS(), 3000);
      };
    } catch (e) {
      console.error('[ExchangeOHLCV] WS connect error:', e);
    }
  }, [mapSymbol, exchange, timeframe, onCandles]);

  const disconnectWS = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  // ─── 初始拉取 + 监听变化 ───
  useEffect(() => {
    fetchOHLCV();
    setLastUpdate(new Date());
  }, [symbol, exchange, timeframe]);

  // Binance 用 REST 轮询代替 WebSocket
  useEffect(() => {
    if (exchange !== 'binance') return;
    const interval = setInterval(fetchBinanceOHLCV, 5000);
    return () => clearInterval(interval);
  }, [exchange, fetchBinanceOHLCV]);

  // 连接 WebSocket
  useEffect(() => {
    if (exchange === 'binance') return; // Binance 用 REST 轮询
    connectWS();
    return disconnectWS;
  }, [symbol, exchange, timeframe, connectWS, disconnectWS]);

  return { fetchOHLCV, error, lastUpdate };
}