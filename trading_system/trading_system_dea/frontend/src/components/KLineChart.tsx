import React, { useEffect, useRef, useCallback, useState } from 'react';
import { Select, Space, Spin, Empty, Button, Tooltip, Alert } from 'antd';

// ─── OKX 公共 REST API 直连（无需认证，绕过 exchange enabled 检查） ───
const OKX_REST = 'https://www.okx.com/api/v5/market';
const OKX_SYMBOL_MAP: Record<string, string> = {
  'BTC-USDT': 'BTC-USDT-SWAP', 'ETH-USDT': 'ETH-USDT-SWAP',
  'SOL-USDT': 'SOL-USDT-SWAP', 'DOGE-USDT': 'DOGE-USDT-SWAP',
  'XRP-USDT': 'XRP-USDT-SWAP', 'BNB-USDT': 'BNB-USDT-SWAP',
  'ADA-USDT': 'ADA-USDT-SWAP', 'AVAX-USDT': 'AVAX-USDT-SWAP',
};
const OKX_BAR_MAP: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m',
  '1h': '1H', '2h': '2H', '4h': '4H', '6h': '6H', '8h': '8H', '12h': '12H',
  '1d': '1D', '1w': '1W', '1M': '1M',
};
async function fetchOKXOHLCV(symbol: string, interval: string, limit = 200) {
  const okxSymbol = OKX_SYMBOL_MAP[symbol];
  if (!okxSymbol) throw new Error(`不支持: ${symbol}`);
  const bar = OKX_BAR_MAP[interval] || '1H';
  const resp = await fetch(`${OKX_REST}/candles?instId=${okxSymbol}&bar=${bar}&limit=${limit}`);
  if (!resp.ok) throw new Error(`OKX HTTP ${resp.status}`);
  const data = await resp.json();
  if (data.code !== '0') throw new Error(`OKX ${data.msg}`);
  return data.data
    .slice()
    .reverse()
    .map((c: string[]) => ({
      time: parseInt(c[0], 10) / 1000 as any,
      open: parseFloat(c[3]), high: parseFloat(c[4]),
      low: parseFloat(c[5]), close: parseFloat(c[2]),
      volume: parseFloat(c[1]),
    }));
}

// ─── Binance 公共 REST API ───
const BINANCE_REST = 'https://api.binance.com/api/v3';
const BINANCE_INTERVAL_MAP: Record<string, string> = {
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m',
  '1h': '1h', '4h': '4h', '1d': '1d',
};
async function fetchBinanceOHLCV(symbol: string, interval: string, limit = 200) {
  const raw = symbol.replace('-', '').toUpperCase();
  const iv = BINANCE_INTERVAL_MAP[interval] || '1h';
  const resp = await fetch(`${BINANCE_REST}/klines?symbol=${raw}&interval=${iv}&limit=${limit}`);
  if (!resp.ok) throw new Error(`Binance HTTP ${resp.status}`);
  const data = await resp.json();
  if (!Array.isArray(data) || data.length === 0) throw new Error('Binance 无数据');
  return data.map((k: string[]) => ({
    time: parseInt(k[0], 10) / 1000 as any,
    open: parseFloat(k[1]), high: parseFloat(k[2]),
    low: parseFloat(k[3]), close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

// ─── Bybit 公共 REST API ───
const BYBIT_REST = 'https://api.bybit.com/v5/market';
const BYBIT_INTERVAL_MAP: Record<string, string> = {
  '1m': '1', '5m': '5', '15m': '15', '30m': '30',
  '1h': '60', '4h': '240', '1d': '1440',
};
async function fetchBybitOHLCV(symbol: string, interval: string, limit = 200) {
  const raw = symbol.replace('-', '').toUpperCase();
  const iv = BYBIT_INTERVAL_MAP[interval] || '60';
  const resp = await fetch(`${BYBIT_REST}/kline?category=spot&symbol=${raw}&interval=${iv}&limit=${limit}`);
  if (!resp.ok) throw new Error(`Bybit HTTP ${resp.status}`);
  const data = await resp.json();
  const list = data.result?.list || [];
  if (list.length === 0) throw new Error('Bybit 无数据');
  return list.map((k: string[]) => ({
    time: parseInt(k[0], 10) / 1000 as any,
    open: parseFloat(k[1]), high: parseFloat(k[2]),
    low: parseFloat(k[3]), close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
  })).reverse();
}
import { ReloadOutlined } from '@ant-design/icons';
import { ohlcvAPI, marketsAPI } from '../api/client';
import { useAppStore } from '../store/useAppStore';

const TIMEFRAMES = [
  { value: '1m', label: '1分钟' },
  { value: '5m', label: '5分钟' },
  { value: '15m', label: '15分钟' },
  { value: '30m', label: '30分钟' },
  { value: '1h', label: '1小时' },
  { value: '4h', label: '4小时' },
  { value: '1d', label: '日线' },
];

interface KLineChartProps {
  symbol?: string;
  timeframe?: string;
  onSymbolChange?: (symbol: string) => void;
  onTimeframeChange?: (timeframe: string) => void;
  height?: number;
  showControls?: boolean;
}

interface KLineData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const KLineChart: React.FC<KLineChartProps> = ({
  symbol: externalSymbol,
  timeframe: externalTimeframe,
  onSymbolChange,
  onTimeframeChange,
  height = 500,
  showControls = true,
}) => {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<any>(null);
  const candlestickSeriesRef = useRef<any>(null);
  const volumeSeriesRef = useRef<any>(null);
  const maSeriesRef = useRef<any>(null);
  const bbUpperRef = useRef<any>(null);
  const bbMiddleRef = useRef<any>(null);
  const bbLowerRef = useRef<any>(null);

  const currentExchange = useAppStore((s) => s.currentExchange);

  const [internalSymbol, setInternalSymbol] = useState('BTC-USDT');
  const [internalTimeframe, setInternalTimeframe] = useState('1h');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<KLineData[]>([]);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartReady, setChartReady] = useState(false);
  const [symbols, setSymbols] = useState<string[]>(['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'BNB-USDT', 'XRP-USDT']);

  const activeSymbol = externalSymbol || internalSymbol;
  const activeTimeframe = externalTimeframe || internalTimeframe;

  // 延迟初始化图表，确保 DOM 已渲染
  useEffect(() => {
    let mounted = true;
    let chart: any = null;
    let resizeHandler: (() => void) | null = null;

    const initChart = async () => {
      try {
        // 动态导入 lightweight-charts，避免初始化失败导致整个应用崩溃
        const { createChart, CandlestickSeries, HistogramSeries, LineSeries } = await import('lightweight-charts');

        if (!mounted || !chartContainerRef.current) return;

        chart = createChart(chartContainerRef.current, {
          layout: {
            background: { color: '#1a2332' },
            textColor: '#8899aa',
          },
          grid: {
            vertLines: { color: '#2a3a4a' },
            horzLines: { color: '#2a3a4a' },
          },
          timeScale: {
            borderColor: '#3a4a5a',
            timeVisible: true,
            secondsVisible: false,
            rightOffset: 5,
            barSpacing: 10,
          },
          rightPriceScale: {
            borderColor: '#3a4a5a',
            scaleMargins: { top: 0.1, bottom: 0.3 },
          },
          width: chartContainerRef.current.clientWidth || 600,
          height: height,
        });

        const candlestickSeries = chart.addSeries(CandlestickSeries, {
          upColor: '#26a69a',
          downColor: '#ef5350',
          borderDownColor: '#ef5350',
          borderUpColor: '#26a69a',
          wickDownColor: '#ef5350',
          wickUpColor: '#26a69a',
        });
        // 主图蜡烛占顶部75%，底部25%留给成交量
        candlestickSeries.priceScale().applyOptions({
          scaleMargins: { top: 0.05, bottom: 0.3 },
        });

        const volumeSeries = chart.addSeries(HistogramSeries, {
          priceFormat: { type: 'volume' },
          priceScaleId: 'volume',
        });
        chart.priceScale('volume').applyOptions({
          scaleMargins: { top: 0.8, bottom: 0 },
        });

        const maSeries = chart.addSeries(LineSeries, {
          color: '#f5a623',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });

        // 布林带 BB(20, 2)
        const bbUpper = chart.addSeries(LineSeries, {
          color: 'rgba(150, 100, 255, 0.7)',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const bbMiddle = chart.addSeries(LineSeries, {
          color: 'rgba(150, 100, 255, 0.9)',
          lineWidth: 1,
          lineStyle: 2,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const bbLower = chart.addSeries(LineSeries, {
          color: 'rgba(150, 100, 255, 0.7)',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
        });

        if (!mounted) {
          chart.remove();
          return;
        }

        chartRef.current = chart;
        candlestickSeriesRef.current = candlestickSeries;
        volumeSeriesRef.current = volumeSeries;
        maSeriesRef.current = maSeries;
        bbUpperRef.current = bbUpper;
        bbMiddleRef.current = bbMiddle;
        bbLowerRef.current = bbLower;
        setChartReady(true);
        setChartError(null);

        // 响应式
        resizeHandler = () => {
          if (chartContainerRef.current && chart) {
            chart.applyOptions({ width: chartContainerRef.current.clientWidth });
          }
        };
        window.addEventListener('resize', resizeHandler);
      } catch (err: any) {
        console.error('K线图初始化失败:', err);
        if (mounted) {
          setChartError(err.message || 'K线图初始化失败');
        }
      }
    };

    initChart();

    return () => {
      mounted = false;
      if (resizeHandler) {
        window.removeEventListener('resize', resizeHandler);
      }
      if (chart) {
        try { chart.remove(); } catch (_) { /* ignore */ }
      }
      chartRef.current = null;
      candlestickSeriesRef.current = null;
      volumeSeriesRef.current = null;
      maSeriesRef.current = null;
      bbUpperRef.current = null;
      bbMiddleRef.current = null;
      bbLowerRef.current = null;
      setChartReady(false);
    };
  }, [height]);

  // 动态获取交易对列表
  const fetchSymbols = useCallback(async () => {
    try {
      const res = await marketsAPI.getMarkets({
        quote: 'USDT',
        active_only: true,
        exchange: currentExchange,
      });
      const data = res.data?.data || res.data?.markets || [];
      if (Array.isArray(data) && data.length > 0) {
        const symbolList = data.map((m: any) => m.symbol || m).filter(Boolean);
        if (symbolList.length > 0) {
          setSymbols(symbolList);
        }
      }
    } catch (err) {
      console.error('获取交易对列表失败:', err);
      // 失败时保留默认列表
    }
  }, [currentExchange]);

  useEffect(() => {
    fetchSymbols();
  }, [fetchSymbols]);

  // 获取K线数据（先尝试后台API，失败则直连OKX公共REST API）
  const fetchOHLCV = useCallback(async () => {
    setLoading(true);
    let klineData: KLineData[] = [];

    // 1) 先尝试后台 API
    try {
      const res = await ohlcvAPI.getOHLCV({
        symbol: activeSymbol,
        timeframe: activeTimeframe,
        limit: 200,
        exchange: currentExchange,
      });

      const rawData = res.data?.ohlcv || res.data?.data || [];
      if (Array.isArray(rawData) && rawData.length > 0) {
        klineData = rawData.map((item: any) => {
          if (Array.isArray(item)) {
            const rawTs = Number(item[0]);
            const tsSec = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
            return {
              time: tsSec,
              open: Number(item[1]), high: Number(item[2]),
              low: Number(item[3]), close: Number(item[4]),
              volume: Number(item[5]),
            };
          }
          const rawTs = Number(item.timestamp || item.time || 0);
          const tsSec = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
          return {
            time: tsSec,
            open: Number(item.open), high: Number(item.high),
            low: Number(item.low), close: Number(item.close),
            volume: Number(item.volume),
          };
        }).filter((d: KLineData) => d.time > 0 && d.open > 0);
        klineData.sort((a, b) => a.time - b.time);
      }
    } catch (err) {
      console.warn('[KLine] 后台API获取失败，尝试OKX直连:', err);
    }

    // 2) 后台无数据时，直连当前交易所公共REST API（Binance / Bybit / OKX 三选一）
    if (klineData.length === 0) {
      try {
        klineData = await fetchOKXOHLCV(activeSymbol, activeTimeframe, 200);
        console.log('[KLine] OKX直连成功, 获取', klineData.length, '条K线');
      } catch (err) {
        console.warn('[KLine] OKX直连失败，尝试Binance:', err);
        try {
          klineData = await fetchBinanceOHLCV(activeSymbol, activeTimeframe, 200);
          console.log('[KLine] Binance直连成功, 获取', klineData.length, '条K线');
        } catch (e2) {
          console.warn('[KLine] Binance直连失败，尝试Bybit:', e2);
          try {
            klineData = await fetchBybitOHLCV(activeSymbol, activeTimeframe, 200);
            console.log('[KLine] Bybit直连成功, 获取', klineData.length, '条K线');
          } catch (e3) {
            console.error('[KLine] 所有交易所直连均失败:', e3);
          }
        }
      }
    }

    setData(klineData);
    setLoading(false);
  }, [activeSymbol, activeTimeframe, currentExchange]);

  useEffect(() => {
    fetchOHLCV();
  }, [fetchOHLCV]);

  // Socket断开时1秒轮询K线
  const socketConnected = useAppStore((s) => s.socketConnected);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
    if (!socketConnected) {
      console.log('[KLine] Socket断开，启动1秒轮询');
      pollingRef.current = setInterval(() => {
        fetchOHLCV();
      }, 1000);
    }
    return () => {
      if (pollingRef.current) {
        clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };
  }, [socketConnected, fetchOHLCV]);

  // Socket重连时立即刷新K线
  useEffect(() => {
    if (socketConnected) {
      console.log('[KLine] Socket已重连，刷新数据');
      fetchOHLCV();
    }
  }, [socketConnected, fetchOHLCV]);

  // 计算布林带 (默认参数: 周期20, 标准差2)
  const calcBollingerBands = (data: KLineData[]): {
    upper: { time: number; value: number }[];
    middle: { time: number; value: number }[];
    lower: { time: number; value: number }[];
  } => {
    const period = 20;
    const stdDevMult = 2;
    const upper: { time: number; value: number }[] = [];
    const middle: { time: number; value: number }[] = [];
    const lower: { time: number; value: number }[] = [];

    for (let i = period - 1; i < data.length; i++) {
      const slice = data.slice(i - period + 1, i + 1);
      const closes = slice.map(d => d.close);
      const sma = closes.reduce((a, b) => a + b, 0) / period;
      const variance = closes.reduce((sum, c) => sum + (c - sma) ** 2, 0) / period;
      const stdDev = Math.sqrt(variance);

      upper.push({ time: data[i].time, value: sma + stdDevMult * stdDev });
      middle.push({ time: data[i].time, value: sma });
      lower.push({ time: data[i].time, value: sma - stdDevMult * stdDev });
    }
    return { upper, middle, lower };
  };

  // 更新图表数据
  useEffect(() => {
    if (!chartReady || !candlestickSeriesRef.current || !volumeSeriesRef.current || !maSeriesRef.current) return;
    if (data.length === 0) return;

    try {
      candlestickSeriesRef.current.setData(data);

      const volumeData = data.map((d: KLineData) => ({
        time: d.time,
        value: d.volume,
        color: d.close >= d.open ? 'rgba(38, 166, 154, 0.5)' : 'rgba(239, 83, 80, 0.5)',
      }));
      volumeSeriesRef.current.setData(volumeData);

      const maPeriod = 9;
      const maData: { time: number; value: number }[] = [];
      for (let i = maPeriod - 1; i < data.length; i++) {
        let sum = 0;
        for (let j = i - maPeriod + 1; j <= i; j++) {
          sum += data[j].close;
        }
        maData.push({ time: data[i].time, value: sum / maPeriod });
      }
      if (maData.length > 0) {
        maSeriesRef.current.setData(maData);
      }

      // 布林带 (默认参数: 周期20, 标准差2)
      const bb = calcBollingerBands(data);
      if (bbUpperRef.current && bb.upper.length > 0) bbUpperRef.current.setData(bb.upper);
      if (bbMiddleRef.current && bb.middle.length > 0) bbMiddleRef.current.setData(bb.middle);
      if (bbLowerRef.current && bb.lower.length > 0) bbLowerRef.current.setData(bb.lower);

      chartRef.current?.timeScale().fitContent();
    } catch (err) {
      console.error('更新K线数据失败:', err);
    }
  }, [data, chartReady]);

  const handleSymbolChange = (value: string) => {
    setInternalSymbol(value);
    onSymbolChange?.(value);
  };

  const handleTimeframeChange = (value: string) => {
    setInternalTimeframe(value);
    onTimeframeChange?.(value);
  };

  // 实时K线数据更新（接收后端 WebSocket 推送的 realtime_ohlcv 事件）
  useEffect(() => {
    if (!chartReady || !candlestickSeriesRef.current || !volumeSeriesRef.current || !maSeriesRef.current) return;

    const handleRealtimeOHLCV = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;

      // 根据 symbol 或 bar 匹配当前图表的交易对
      const incomingSymbol = detail.symbol || detail.bar;
      if (incomingSymbol !== activeSymbol) return;

      // 归一化时间戳：ms→seconds
      const rawTs = detail.t || detail.time || Date.now() / 1000;
      const tsSec = Number(rawTs) > 1e12 ? Math.floor(Number(rawTs) / 1000) : Math.floor(Number(rawTs));

      const newBar = {
        time: tsSec,
        open: parseFloat(detail.open),
        high: parseFloat(detail.high),
        low: parseFloat(detail.low),
        close: parseFloat(detail.close),
        volume: parseFloat(detail.volume),
      };

      // 过滤无效数据和极端离群值（high > close*2 视为异常）
      if (!newBar.time || !newBar.open || !newBar.high || !newBar.low || !newBar.close) return;
      if (newBar.high > newBar.close * 2 || newBar.low < newBar.close * 0.5) {
        console.warn('[KLine] 忽略异常K线:', newBar);
        return;
      }

      try {
        setData(prev => {
          const current = prev;
          if (!current || current.length === 0) return current;
          const idx = current.findIndex(c => c.time === newBar.time);
          let updated: KLineData[];
          if (idx >= 0) {
            updated = [...current];
            updated[idx] = newBar;
          } else {
            updated = [...current, newBar];
          }
          // 限制最大 500 条
          if (updated.length > 500) updated = updated.slice(-500);

          // 更新 K 线图表
          candlestickSeriesRef.current!.setData(updated);
          const volumeData = updated.map((d) => ({
            time: d.time,
            value: d.volume,
            color: d.close >= d.open ? 'rgba(38, 166, 154, 0.5)' : 'rgba(239, 83, 80, 0.5)',
          }));
          volumeSeriesRef.current!.setData(volumeData);

          // 更新 MA9
          const maPeriod = 9;
          const maData: { time: number; value: number }[] = [];
          for (let i = maPeriod - 1; i < updated.length; i++) {
            let sum = 0;
            for (let j = i - maPeriod + 1; j <= i; j++) sum += updated[j].close;
            maData.push({ time: updated[i].time, value: sum / maPeriod });
          }
          if (maData.length > 0) maSeriesRef.current!.setData(maData);

          return updated;
        });
      } catch (err) {
        console.error('[KLineChart] 更新实时K线失败:', err);
      }
    };

    window.addEventListener('realtime_ohlcv', handleRealtimeOHLCV);
    return () => window.removeEventListener('realtime_ohlcv', handleRealtimeOHLCV);
  }, [chartReady, activeSymbol]);

  if (chartError) {
    return (
      <div>
        <Alert
          message="K线图加载失败"
          description={chartError}
          type="warning"
          showIcon
          action={<Button size="small" onClick={() => setChartError(null)}>重试</Button>}
        />
      </div>
    );
  }

  return (
    <div>
      {showControls && (
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
          <Space>
            <Select
              value={activeSymbol}
              onChange={handleSymbolChange}
              style={{ width: 140 }}
              size="small"
              showSearch
              optionFilterProp="label"
              options={symbols.map(s => ({ value: s, label: s }))}
            />
            <Select
              value={activeTimeframe}
              onChange={handleTimeframeChange}
              style={{ width: 110 }}
              size="small"
              options={TIMEFRAMES.map(t => ({ value: t.value, label: t.label }))}
            />
          </Space>
          <Space>
            <Tooltip title="刷新">
              <Button size="small" icon={<ReloadOutlined />} onClick={fetchOHLCV} loading={loading} />
            </Tooltip>
          </Space>
        </div>
      )}
      <div style={{ position: 'relative' }}>
        <div
          ref={chartContainerRef}
          style={{
            width: '100%',
            height,
            borderRadius: 8,
            overflow: 'hidden',
          }}
        />
        {loading && data.length === 0 && (
          <div style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(26, 35, 50, 0.7)', borderRadius: 8,
          }}>
            <Spin tip="加载K线数据..." />
          </div>
        )}
        {!loading && data.length === 0 && !chartError && (
          <div style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(26, 35, 50, 0.7)', borderRadius: 8,
          }}>
            <Empty description="暂无K线数据" />
          </div>
        )}
      </div>
    </div>
  );
};

export default KLineChart;