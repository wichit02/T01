import { ALL_TRADING_SYMBOLS, type TradingSymbol } from './aoSimulator';
import type {
  LastStochSwitchInfo,
  M30CisdBias,
  StochM1Bar,
  StochSide,
  StochTimeframe,
} from './stochDetector';

export interface LiveStochFeedResponse {
  symbol: TradingSymbol;
  timeframe: StochTimeframe;
  source: string;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  brokerSymbol?: string;
  xmBridgeConnected?: boolean;
  cfdWsConnected?: boolean;
  marketState: string;
  fetchedAt: string;
  bars: StochM1Bar[];
  currentSide: StochSide | null;
  serverLastSide: StochSide | null;
  serverLastAlertBarIso: string | null;
  latestStochK: number | null;
  latestClosedStochK: number | null;
  lastSwitchInfo: LastStochSwitchInfo | null;
  m30CisdTrend?: M30CisdBias;
  m30CisdLevel?: number | null;
  m30CisdBarIso?: string | null;
}

export interface LiveTickResponse {
  symbol: TradingSymbol;
  price: number;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  marketState: string;
  fetchedAt: string;
}

const STOCH_SESSION_PREFIX = 'nbg-stoch-v2:';
const stochMemoryCache = new Map<
  string,
  { data: LiveStochFeedResponse; cachedAtMs: number }
>();
const inFlightStoch = new Map<string, Promise<LiveStochFeedResponse>>();

const tickMemoryCache = new Map<
  TradingSymbol,
  { data: LiveTickResponse; cachedAtMs: number }
>();
const inFlightTick = new Map<TradingSymbol, Promise<LiveTickResponse>>();

const statusMemoryCache = new Map<
  string,
  { data: Record<string, any>; cachedAtMs: number }
>();
const inFlightStatus = new Map<string, Promise<Record<string, any>>>();

let prefetchTimerId: number | null = null;

function stochKey(symbol: TradingSymbol, timeframe: StochTimeframe): string {
  return `${symbol}:${timeframe}`;
}

function readSessionStoch(key: string): LiveStochFeedResponse | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(STOCH_SESSION_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      data?: LiveStochFeedResponse;
      cachedAtMs?: number;
    };
    if (!parsed?.data || !Array.isArray(parsed.data.bars) || parsed.data.bars.length === 0) {
      return null;
    }
    if (
      typeof parsed.cachedAtMs === 'number' &&
      Date.now() - parsed.cachedAtMs > 6 * 3600 * 1000
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeSessionStoch(key: string, data: LiveStochFeedResponse): void {
  if (typeof window === 'undefined') return;
  try {
    const slimData: LiveStochFeedResponse = {
      ...data,
      bars: data.bars.length > 220 ? data.bars.slice(-220) : data.bars,
    };
    window.sessionStorage.setItem(
      STOCH_SESSION_PREFIX + key,
      JSON.stringify({ cachedAtMs: Date.now(), data: slimData })
    );
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export function getCachedStochFeed(
  symbol: TradingSymbol,
  timeframe: StochTimeframe,
  maxAgeMs?: number
): LiveStochFeedResponse | null {
  const key = stochKey(symbol, timeframe);
  const mem = stochMemoryCache.get(key);
  if (mem) {
    if (maxAgeMs === undefined || Date.now() - mem.cachedAtMs <= maxAgeMs) {
      return mem.data;
    }
  }
  if (maxAgeMs === undefined) {
    const fromSession = readSessionStoch(key);
    if (fromSession) {
      stochMemoryCache.set(key, { data: fromSession, cachedAtMs: 0 });
      return fromSession;
    }
  }
  return null;
}

export function setCachedStochFeed(
  symbol: TradingSymbol,
  timeframe: StochTimeframe,
  data: LiveStochFeedResponse
): void {
  const key = stochKey(symbol, timeframe);
  stochMemoryCache.set(key, { data, cachedAtMs: Date.now() });
  writeSessionStoch(key, data);
}

export async function fetchSharedStochFeed(
  symbol: TradingSymbol,
  timeframe: StochTimeframe,
  options?: { fresh?: boolean }
): Promise<LiveStochFeedResponse> {
  const fresh = Boolean(options?.fresh);
  const key = stochKey(symbol, timeframe);

  if (!fresh) {
    const mem = stochMemoryCache.get(key);
    if (mem && mem.cachedAtMs > 0 && Date.now() - mem.cachedAtMs < 1400) {
      return mem.data;
    }
  }

  const reqKey = fresh ? `${key}:fresh` : key;
  const existing = inFlightStoch.get(reqKey);
  if (existing) return existing;

  const promise = (async () => {
    const freshParam = fresh ? '&fresh=1' : '';
    const res = await fetch(
      `/api/market/stoch?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(
        timeframe
      )}&bars=300${freshParam}`
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || `ดึงข้อมูลกราฟจริง ${timeframe} WPR(14) ไม่สำเร็จ`
      );
    }
    const data = (await res.json()) as LiveStochFeedResponse;
    setCachedStochFeed(symbol, timeframe, data);
    return data;
  })().finally(() => {
    inFlightStoch.delete(reqKey);
  });

  inFlightStoch.set(reqKey, promise);
  return promise;
}

export function prefetchSymbolsForTimeframes(
  activeSymbol: TradingSymbol,
  timeframes: StochTimeframe[]
): void {
  if (typeof window === 'undefined' || timeframes.length === 0) return;
  if (prefetchTimerId !== null) {
    window.clearTimeout(prefetchTimerId);
  }

  const otherSymbols = ALL_TRADING_SYMBOLS.filter((s) => s !== activeSymbol);
  const queue: Array<{ symbol: TradingSymbol; timeframe: StochTimeframe }> = [];
  for (const sym of otherSymbols) {
    for (const tf of timeframes) {
      const mem = stochMemoryCache.get(stochKey(sym, tf));
      if (!mem || mem.cachedAtMs === 0 || Date.now() - mem.cachedAtMs > 12000) {
        queue.push({ symbol: sym, timeframe: tf });
      }
    }
  }
  if (queue.length === 0) return;

  prefetchTimerId = window.setTimeout(() => {
    prefetchTimerId = null;
    void (async () => {
      for (const item of queue) {
        try {
          await fetchSharedStochFeed(item.symbol, item.timeframe);
        } catch {
          // Best-effort background warmup only
        }
      }
    })();
  }, 180);
}

export async function fetchSharedMarketTick(
  symbol: TradingSymbol
): Promise<LiveTickResponse> {
  const mem = tickMemoryCache.get(symbol);
  if (mem && Date.now() - mem.cachedAtMs < 900) {
    return mem.data;
  }

  const existing = inFlightTick.get(symbol);
  if (existing) return existing;

  const promise = (async () => {
    const res = await fetch(
      `/api/market/tick?symbol=${encodeURIComponent(symbol)}`
    );
    if (!res.ok) {
      throw new Error('ดึงราคาเรียลไทม์ไม่สำเร็จ');
    }
    const data = (await res.json()) as LiveTickResponse;
    tickMemoryCache.set(symbol, { data, cachedAtMs: Date.now() });
    return data;
  })().finally(() => {
    inFlightTick.delete(symbol);
  });

  inFlightTick.set(symbol, promise);
  return promise;
}

export async function fetchSharedMonitorStatus(
  symbol: TradingSymbol
): Promise<Record<string, any>> {
  const mem = statusMemoryCache.get(symbol);
  if (mem && Date.now() - mem.cachedAtMs < 3500) {
    return mem.data;
  }

  const existing = inFlightStatus.get(symbol);
  if (existing) return existing;

  const promise = (async () => {
    const res = await fetch(
      `/api/monitor/status?symbol=${encodeURIComponent(symbol)}`
    );
    if (!res.ok) {
      throw new Error('ดึงสถานะระบบแจ้งเตือนไม่สำเร็จ');
    }
    const data = (await res.json()) as Record<string, any>;
    statusMemoryCache.set(symbol, { data, cachedAtMs: Date.now() });
    return data;
  })().finally(() => {
    inFlightStatus.delete(symbol);
  });

  inFlightStatus.set(symbol, promise);
  return promise;
}

export function invalidateSharedMonitorStatusCache(): void {
  statusMemoryCache.clear();
}

export interface WprTimeframeStatusItem {
  timeframe: StochTimeframe;
  ok: boolean;
  status: 'UP' | 'DOWN' | 'NEUTRAL';
  currentPrice: number;
  closedClose: number | null;
  ma20: number | null;
  wpr14: number | null;
  closedWpr14: number | null;
  wprSide: StochSide | null;
  lastSwitchInfo: LastStochSwitchInfo | null;
  alertsEnabled: boolean;
  marketState: string;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  fetchedAt: string;
  error?: string;
}

export interface WprMultiTimeframeStatusResponse {
  symbol: TradingSymbol;
  alertsAllowedForSymbol: boolean;
  timeframes: WprTimeframeStatusItem[];
  fetchedAt: string;
}

const WPR_STATUS_SESSION_PREFIX = 'nbg-wpr-status-v1:';
const wprStatusMemoryCache = new Map<
  TradingSymbol,
  { data: WprMultiTimeframeStatusResponse; cachedAtMs: number }
>();
const inFlightWprStatus = new Map<
  TradingSymbol,
  Promise<WprMultiTimeframeStatusResponse>
>();

export function getCachedWprStatus(
  symbol: TradingSymbol
): WprMultiTimeframeStatusResponse | null {
  const mem = wprStatusMemoryCache.get(symbol);
  if (mem) return mem.data;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(WPR_STATUS_SESSION_PREFIX + symbol);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      data?: WprMultiTimeframeStatusResponse;
      cachedAtMs?: number;
    };
    if (!parsed?.data || !Array.isArray(parsed.data.timeframes)) return null;
    if (
      typeof parsed.cachedAtMs === 'number' &&
      Date.now() - parsed.cachedAtMs > 6 * 3600 * 1000
    ) {
      return null;
    }
    wprStatusMemoryCache.set(symbol, { data: parsed.data, cachedAtMs: 0 });
    return parsed.data;
  } catch {
    return null;
  }
}

export async function fetchSharedWprStatus(
  symbol: TradingSymbol,
  force = false
): Promise<WprMultiTimeframeStatusResponse> {
  if (!force) {
    const mem = wprStatusMemoryCache.get(symbol);
    if (mem && mem.cachedAtMs > 0 && Date.now() - mem.cachedAtMs < 1500) {
      return mem.data;
    }
  }

  const existing = inFlightWprStatus.get(symbol);
  if (existing) return existing;

  const promise = (async () => {
    const res = await fetch(
      `/api/market/wpr-status?symbol=${encodeURIComponent(symbol)}`
    );
    if (!res.ok) {
      throw new Error('ดึงสถานะ H4 – M1 ไม่สำเร็จ');
    }
    const data = (await res.json()) as WprMultiTimeframeStatusResponse;
    wprStatusMemoryCache.set(symbol, { data, cachedAtMs: Date.now() });
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(
          WPR_STATUS_SESSION_PREFIX + symbol,
          JSON.stringify({ cachedAtMs: Date.now(), data })
        );
      } catch {
        // Ignore quota errors
      }
    }
    return data;
  })().finally(() => {
    inFlightWprStatus.delete(symbol);
  });

  inFlightWprStatus.set(symbol, promise);
  return promise;
}

export function prefetchWprStatusForOthers(activeSymbol: TradingSymbol): void {
  if (typeof window === 'undefined') return;
  const others = ALL_TRADING_SYMBOLS.filter((s) => s !== activeSymbol);
  window.setTimeout(() => {
    void (async () => {
      for (const sym of others) {
        const mem = wprStatusMemoryCache.get(sym);
        if (!mem || mem.cachedAtMs === 0 || Date.now() - mem.cachedAtMs > 12000) {
          try {
            await fetchSharedWprStatus(sym);
          } catch {
            // Best-effort prefetch
          }
        }
      }
    })();
  }, 150);
}

