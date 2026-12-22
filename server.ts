import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import type webpushTypes from 'web-push';
import { renderAssetLogoPng, renderSignalCardPng } from './src/lib/signalCardPng.ts';
import {
  detectStochOnBars,
  stepWpr8020FlipBar,
  type M30CisdBias,
  type StochSignalMode,
} from './src/lib/stochDetector.ts';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type TradingSymbol = 'US100' | 'BTCUSD' | 'XAUUSD';

interface M5Candle {
  index: number;
  timeLabel: string;
  timestampIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  median: number;
  ao: number;
  aoRising: boolean;
  signal: 'BUY' | 'SELL' | null;
}

interface MarketFeedResult {
  symbol: TradingSymbol;
  source: string;
  marketState: string;
  fetchedAt: string;
  bars: M5Candle[];
}

type AoTimeframe = 'M5';
const AO_TIMEFRAME_ORDER: AoTimeframe[] = ['M5'];

type CisdTimeframe = 'M30' | 'H4';
const CISD_TIMEFRAME_ORDER: CisdTimeframe[] = ['M30'];
const CISD_CHART_TIMEFRAMES: CisdTimeframe[] = ['H4', 'M30'];

type StochSide = 'ABOVE_50' | 'BELOW_50';

interface StochM1Candle {
  index: number;
  timeLabel: string;
  timestampIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  ma20: number | null;
  m30Bias?: M30CisdBias;
  stochK: number | null;
  wpr42?: number | null;
  stochD: number | null;
  stochSwitchSide: StochSide | null;
  stochSignal: 'BUY' | 'SELL' | null;
}

interface LastStochSwitchInfo {
  side: StochSide;
  signal: 'BUY' | 'SELL';
  stochK: number;
  price: number;
  timeLabel: string;
  timestampIso: string;
  m30Bias?: M30CisdBias;
}

export interface T01StateSnapshot {
  activeBias: 'BUY' | 'SELL' | null;
  biasBarIso: string | null;
  biasCloseIso: string | null;
  biasCisdLevel: number | null;
  waitingReset: boolean;
  roundCount: number;
  lastAlertBarIso: string | null;
  m15StandaloneAlerts: boolean;
}

type StochTimeframe = 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1';

const STOCH_CHART_TIMEFRAMES: readonly StochTimeframe[] = [
  'H4',
  'H1',
  'M30',
  'M15',
  'M5',
  'M1',
];

function getStochBucketMinutes(tf: StochTimeframe): number {
  switch (tf) {
    case 'H4':
      return 240;
    case 'H1':
      return 60;
    case 'M30':
      return 30;
    case 'M15':
      return 15;
    case 'M5':
      return 5;
    case 'M1':
      return 1;
  }
}

interface StochM1FeedResult {
  symbol: TradingSymbol;
  timeframe: StochTimeframe;
  source: string;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  brokerSymbol?: string;
  xmBridgeConnected?: boolean;
  cfdWsConnected?: boolean;
  marketState: string;
  fetchedAt: string;
  bars: StochM1Candle[];
  currentSide: StochSide | null;
  serverLastSide: StochSide | null;
  serverLastAlertBarIso: string | null;
  latestStochK: number | null;
  latestClosedStochK: number | null;
  lastSwitchInfo: LastStochSwitchInfo | null;
  m30CisdTrend?: M30CisdBias;
  m30CisdLevel?: number | null;
  m30CisdBarIso?: string | null;
  t01State?: T01StateSnapshot;
}

interface MonitorAlertEvent {
  id: string;
  timestamp: string;
  symbol: TradingSymbol;
  timeframe?: string;
  strategy?: 'AO' | 'CISD' | 'STOCH';
  signal: 'BUY' | 'SELL';
  aoPrev: number;
  aoCurr: number;
  cisdLevel?: number | null;
  stochK?: number | null;
  stochSide?: StochSide | null;
  t01Round?: number | null;
  t01BiasBarIso?: string | null;
  price: number;
  deliveredToNtfy: boolean;
  deliveredToTelegram: boolean;
  deliveredWebPushCount: number;
  telegramError?: string;
}

interface M15CisdCandle {
  index: number;
  timeLabel: string;
  timestampIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  cisdSignal: 'BUY' | 'SELL' | null;
  cisdLevel: number | null;
  closedBelowCisd: boolean;
  closedAboveCisd: boolean;
  activeBearCisdLevel: number | null;
  activeBullCisdLevel: number | null;
}

interface M15CisdSegment {
  id: string;
  kind: 'bearish_break' | 'bullish_break';
  level: number;
  originIndex: number;
  originTimeLabel: string;
  endIndex: number;
  triggeredIndex: number | null;
  triggeredDirection: 'BUY' | 'SELL' | null;
}

interface LastCisdSignalInfo {
  signal: 'BUY' | 'SELL';
  level: number;
  price: number;
  timeLabel: string;
  timestampIso: string;
}

interface M15MarketFeedResult {
  symbol: TradingSymbol;
  timeframe: CisdTimeframe;
  source: string;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  brokerSymbol?: string;
  xmBridgeConnected?: boolean;
  cfdWsConnected?: boolean;
  marketState: string;
  fetchedAt: string;
  bars: M15CisdCandle[];
  segments: M15CisdSegment[];
  latestBearCisdLevel: number | null;
  latestBullCisdLevel: number | null;
  currentTrend: 'BUY' | 'SELL' | null;
  lastSignalInfo: LastCisdSignalInfo | null;
}

interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

interface SymbolT01PersistedState {
  stochM1LastSide: StochSide | null;
  stochM1LastAlertBarIso: string | null;
  wprSellArmed: boolean;
  wprSellCooldownNeedsBelow20: boolean;
  wprBuyArmed: boolean;
  wprBuyCooldownNeedsAbove80: boolean;
  m30LastAlertBarIso: string | null;
  m30LastProcessedBarIso: string | null;
  m30SeededV10: boolean;
  m30LastTrend: 'BUY' | 'SELL' | null;
  wprM30BuyArmed: boolean;
  wprM30SellArmed: boolean;
  wprM30LastBias: 'BUY' | 'SELL' | null;
  t01ActiveBias: 'BUY' | 'SELL' | null;
  t01BiasBarIso: string | null;
  t01BiasCloseIso: string | null;
  t01BiasCisdLevel: number | null;
  t01BiasFeedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback' | null;
  t01WaitingReset: boolean;
  t01RoundCount: number;
  t01LastAlertBarIso: string | null;
  t01LastProcessedM1BarIso: string | null;
  t01SeededHistoryForBiasIso: string | null;
  m1LastSide: StochSide | null;
  m1LastAlertBarIso: string | null;
  m1LastProcessedBarIso: string | null;
  m1SeededVersion: string | null;
  m1WprBuyArmed: boolean;
  m1WprSellArmed: boolean;
  m1WprLastBias: 'BUY' | 'SELL' | null;
  m15LastSide: StochSide | null;
  m15LastAlertBarIso: string | null;
  m15LastProcessedBarIso: string | null;
  m15SeededVersion: string | null;
}

interface PersistedServerState {
  vapidKeys: { publicKey: string; privateKey: string };
  enabled: boolean;
  m15Enabled: boolean;
  m15StandaloneAlerts: boolean;
  m30CisdEnabled: boolean;
  m15StandaloneDefaultedV2?: boolean;
  multiAssetDefaultedV3?: boolean;
  us100AlertOnlyV4?: boolean;
  githubSyncSignalsOffV5?: boolean;
  wpr70MigratedV6?: boolean;
  wpr14M5MigratedV7?: boolean;
  us100XauAlertDefaultedV9?: boolean;
  m30CisdPullbackMigratedV10?: boolean;
  m1AlertMigratedV11?: boolean;
  wpr8020M5M15MigratedV12?: boolean;
  us100XauOnlyV13?: boolean;
  allThreeSymbolsV14?: boolean;
  wpr42M5OnlyMigratedV15?: boolean;
  stochM1Enabled: boolean;
  m15WprEnabled: boolean;
  m1AlertEnabled: boolean;
  stochM1Direction: 'both' | 'below50_only' | 'above50_only';
  t01BySymbol: Record<TradingSymbol, SymbolT01PersistedState>;
  symbols: TradingSymbol[];
  ntfyTopic: string;
  telegramBotToken: string;
  telegramChatId: string;
  telegramMode: 'fallback' | 'always';
  telegramSenderEnabled: boolean;
  telegramSenderExplicitlySet?: boolean;
  direction: 'both' | 'buy_only' | 'sell_only';
  m15Direction: 'both' | 'buy_only' | 'sell_only';
  aoImmediateCross: boolean;
  aoTimeframes: AoTimeframe[];
  cisdTimeframes: CisdTimeframe[];
  subscriptions: StoredPushSubscription[];
  events: MonitorAlertEvent[];
  dispatchedKeys: string[];
  githubToken: string;
  githubOwner: string;
  githubRepo: string;
  githubBranch: string;
  githubPrivate: boolean;
  githubUploadAllowed: boolean;
  githubAutoSyncCode: boolean;
  githubSyncSignals: boolean;
  githubLastSyncedHash: string;
  githubLastSyncAt: string | null;
  githubLastCommitUrl: string | null;
  githubLastError: string | null;
}

const YAHOO_SYMBOL_MAP: Record<
  TradingSymbol,
  { ticker: string; digits: number; brokerLabel: string; label: string }
> = {
  US100: { ticker: 'NQ=F', digits: 2, brokerLabel: 'US100Cash#', label: 'US 100 Index Cash' },
  BTCUSD: { ticker: 'BTC-USD', digits: 2, brokerLabel: 'BTCUSD#', label: 'Bitcoin (BTC/USD)' },
  XAUUSD: { ticker: 'GC=F', digits: 2, brokerLabel: 'XAUUSD#', label: 'Gold Spot (XAU/USD)' },
};

const ALL_SYMBOLS: TradingSymbol[] = ['US100', 'BTCUSD', 'XAUUSD'];
const ALLOWED_ALERT_SYMBOLS: readonly TradingSymbol[] = ['US100', 'BTCUSD', 'XAUUSD'];
const DEFAULT_ALERT_SYMBOLS: TradingSymbol[] = ['US100', 'BTCUSD', 'XAUUSD'];

function sanitizeAlertSymbols(raw: unknown): TradingSymbol[] {
  if (!Array.isArray(raw)) return [...DEFAULT_ALERT_SYMBOLS];
  const valid = Array.from(
    new Set(
      raw
        .map((s) => String(s).toUpperCase())
        .filter((s): s is TradingSymbol =>
          ALLOWED_ALERT_SYMBOLS.includes(s as TradingSymbol)
        )
    )
  );
  return valid.length > 0 ? valid : [...DEFAULT_ALERT_SYMBOLS];
}

const STATE_DIR = path.resolve(__dirname, '.data');
const STATE_FILE = path.join(STATE_DIR, 'ao-server-state.json');

interface MarketTickResult {
  symbol: TradingSymbol;
  price: number;
  bid?: number;
  ask?: number;
  source?: string;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  xmBridgeConnected?: boolean;
  cfdWsConnected?: boolean;
  marketState: string;
  fetchedAt: string;
}

const feedCache = new Map<string, { expiresAt: number; data: MarketFeedResult }>();
const cisdFeedCache = new Map<
  string,
  { expiresAt: number; fetchedAtMs: number; data: M15MarketFeedResult }
>();
const stochFeedCache = new Map<
  string,
  { expiresAt: number; fetchedAtMs: number; data: StochM1FeedResult }
>();
const stochInFlight = new Map<string, Promise<StochM1FeedResult>>();
const tickCache = new Map<TradingSymbol, { expiresAt: number; data: MarketTickResult }>();

const FIXED_TELEGRAM_CHAT_ID = '8217822307';

type ServerRuntimeRole = 'aistudio_dev' | 'aistudio_shared' | 'render' | 'external';

function getServerRuntimeIdentity(): { role: ServerRuntimeRole; label: string } {
  const kService = process.env.K_SERVICE || '';
  if (kService.startsWith('ais-dev-')) {
    return { role: 'aistudio_dev', label: 'AI Studio (Dev Preview)' };
  }
  if (kService.startsWith('ais-pre-')) {
    return { role: 'aistudio_shared', label: 'AI Studio (Shared Link)' };
  }
  if (process.env.RENDER || process.env.RENDER_SERVICE_NAME) {
    return { role: 'render', label: 'Render 24 ชม.' };
  }
  return { role: 'external', label: 'เซิร์ฟเวอร์หลัก' };
}

function createDefaultSymbolT01State(): SymbolT01PersistedState {
  return {
    stochM1LastSide: null,
    stochM1LastAlertBarIso: null,
    wprSellArmed: false,
    wprSellCooldownNeedsBelow20: false,
    wprBuyArmed: false,
    wprBuyCooldownNeedsAbove80: false,
    m30LastAlertBarIso: null,
    m30LastProcessedBarIso: null,
    m30SeededV10: false,
    m30LastTrend: null,
    wprM30BuyArmed: false,
    wprM30SellArmed: false,
    wprM30LastBias: null,
    t01ActiveBias: null,
    t01BiasBarIso: null,
    t01BiasCloseIso: null,
    t01BiasCisdLevel: null,
    t01BiasFeedProvider: null,
    t01WaitingReset: false,
    t01RoundCount: 0,
    t01LastAlertBarIso: null,
    t01LastProcessedM1BarIso: null,
    t01SeededHistoryForBiasIso: null,
    m1LastSide: null,
    m1LastAlertBarIso: null,
    m1LastProcessedBarIso: null,
    m1SeededVersion: null,
    m1WprBuyArmed: false,
    m1WprSellArmed: false,
    m1WprLastBias: null,
    m15LastSide: null,
    m15LastAlertBarIso: null,
    m15LastProcessedBarIso: null,
    m15SeededVersion: null,
  };
}

function sanitizeSymbolT01State(raw: any): SymbolT01PersistedState {
  if (!raw || typeof raw !== 'object') return createDefaultSymbolT01State();
  return {
    stochM1LastSide:
      raw.stochM1LastSide === 'ABOVE_50' || raw.stochM1LastSide === 'BELOW_50'
        ? raw.stochM1LastSide
        : null,
    stochM1LastAlertBarIso:
      typeof raw.stochM1LastAlertBarIso === 'string' ? raw.stochM1LastAlertBarIso : null,
    wprSellArmed: typeof raw.wprSellArmed === 'boolean' ? raw.wprSellArmed : false,
    wprSellCooldownNeedsBelow20:
      typeof raw.wprSellCooldownNeedsBelow20 === 'boolean'
        ? raw.wprSellCooldownNeedsBelow20
        : false,
    wprBuyArmed: typeof raw.wprBuyArmed === 'boolean' ? raw.wprBuyArmed : false,
    wprBuyCooldownNeedsAbove80:
      typeof raw.wprBuyCooldownNeedsAbove80 === 'boolean'
        ? raw.wprBuyCooldownNeedsAbove80
        : false,
    m30LastAlertBarIso:
      typeof raw.m30LastAlertBarIso === 'string' ? raw.m30LastAlertBarIso : null,
    m30LastProcessedBarIso:
      typeof raw.m30LastProcessedBarIso === 'string' ? raw.m30LastProcessedBarIso : null,
    m30SeededV10: typeof raw.m30SeededV10 === 'boolean' ? raw.m30SeededV10 : false,
    m30LastTrend:
      raw.m30LastTrend === 'BUY' || raw.m30LastTrend === 'SELL' ? raw.m30LastTrend : null,
    wprM30BuyArmed: typeof raw.wprM30BuyArmed === 'boolean' ? raw.wprM30BuyArmed : false,
    wprM30SellArmed: typeof raw.wprM30SellArmed === 'boolean' ? raw.wprM30SellArmed : false,
    wprM30LastBias:
      raw.wprM30LastBias === 'BUY' || raw.wprM30LastBias === 'SELL' ? raw.wprM30LastBias : null,
    t01ActiveBias:
      raw.t01ActiveBias === 'BUY' || raw.t01ActiveBias === 'SELL' ? raw.t01ActiveBias : null,
    t01BiasBarIso: typeof raw.t01BiasBarIso === 'string' ? raw.t01BiasBarIso : null,
    t01BiasCloseIso: typeof raw.t01BiasCloseIso === 'string' ? raw.t01BiasCloseIso : null,
    t01BiasCisdLevel:
      typeof raw.t01BiasCisdLevel === 'number' && Number.isFinite(raw.t01BiasCisdLevel)
        ? raw.t01BiasCisdLevel
        : null,
    t01BiasFeedProvider:
      raw.t01BiasFeedProvider === 'xm_bridge' ||
      raw.t01BiasFeedProvider === 'cfd_ws' ||
      raw.t01BiasFeedProvider === 'yahoo_fallback'
        ? raw.t01BiasFeedProvider
        : null,
    t01WaitingReset: typeof raw.t01WaitingReset === 'boolean' ? raw.t01WaitingReset : false,
    t01RoundCount:
      typeof raw.t01RoundCount === 'number' && Number.isFinite(raw.t01RoundCount)
        ? raw.t01RoundCount
        : 0,
    t01LastAlertBarIso: typeof raw.t01LastAlertBarIso === 'string' ? raw.t01LastAlertBarIso : null,
    t01LastProcessedM1BarIso:
      typeof raw.t01LastProcessedM1BarIso === 'string' ? raw.t01LastProcessedM1BarIso : null,
    t01SeededHistoryForBiasIso:
      typeof raw.t01SeededHistoryForBiasIso === 'string' ? raw.t01SeededHistoryForBiasIso : null,
    m1LastSide:
      raw.m1LastSide === 'ABOVE_50' || raw.m1LastSide === 'BELOW_50' ? raw.m1LastSide : null,
    m1LastAlertBarIso: typeof raw.m1LastAlertBarIso === 'string' ? raw.m1LastAlertBarIso : null,
    m1LastProcessedBarIso:
      typeof raw.m1LastProcessedBarIso === 'string' ? raw.m1LastProcessedBarIso : null,
    m1SeededVersion: typeof raw.m1SeededVersion === 'string' ? raw.m1SeededVersion : null,
    m1WprBuyArmed: typeof raw.m1WprBuyArmed === 'boolean' ? raw.m1WprBuyArmed : false,
    m1WprSellArmed: typeof raw.m1WprSellArmed === 'boolean' ? raw.m1WprSellArmed : false,
    m1WprLastBias:
      raw.m1WprLastBias === 'BUY' || raw.m1WprLastBias === 'SELL' ? raw.m1WprLastBias : null,
    m15LastSide:
      raw.m15LastSide === 'ABOVE_50' || raw.m15LastSide === 'BELOW_50' ? raw.m15LastSide : null,
    m15LastAlertBarIso: typeof raw.m15LastAlertBarIso === 'string' ? raw.m15LastAlertBarIso : null,
    m15LastProcessedBarIso:
      typeof raw.m15LastProcessedBarIso === 'string' ? raw.m15LastProcessedBarIso : null,
    m15SeededVersion: typeof raw.m15SeededVersion === 'string' ? raw.m15SeededVersion : null,
  };
}

function loadPersistedState(): PersistedServerState {
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  const envTgToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const envTgChatId = FIXED_TELEGRAM_CHAT_ID;
  const envTgMode = process.env.TELEGRAM_MODE?.trim() === 'fallback' ? 'fallback' : 'always';
  const envNtfy = process.env.NTFY_TOPIC?.trim() || '';
  const envGithubToken = process.env.GITHUB_TOKEN?.trim() || '';
  const envGithubOwner = process.env.GITHUB_OWNER?.trim() || '';
  const envGithubRepo = process.env.GITHUB_REPO?.trim() || 'ao-signal-studio';
  const envGithubBranch = process.env.GITHUB_BRANCH?.trim() || 'main';

  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Partial<
        PersistedServerState & SymbolT01PersistedState
      >;
      const vapidKeys =
        envPublic && envPrivate
          ? { publicKey: envPublic, privateKey: envPrivate }
          : parsed.vapidKeys?.publicKey && parsed.vapidKeys?.privateKey
          ? parsed.vapidKeys
          : webpush.generateVAPIDKeys();

      const t01BySymbol: Record<TradingSymbol, SymbolT01PersistedState> = {
        US100: parsed.t01BySymbol?.US100
          ? sanitizeSymbolT01State(parsed.t01BySymbol.US100)
          : sanitizeSymbolT01State(parsed),
        BTCUSD: parsed.t01BySymbol?.BTCUSD
          ? sanitizeSymbolT01State(parsed.t01BySymbol.BTCUSD)
          : createDefaultSymbolT01State(),
        XAUUSD: parsed.t01BySymbol?.XAUUSD
          ? sanitizeSymbolT01State(parsed.t01BySymbol.XAUUSD)
          : createDefaultSymbolT01State(),
      };
      if (
        parsed.wpr14M5MigratedV7 !== true ||
        parsed.m30CisdPullbackMigratedV10 !== true ||
        parsed.wpr8020M5M15MigratedV12 !== true ||
        parsed.wpr42M5OnlyMigratedV15 !== true
      ) {
        for (const sym of ALL_SYMBOLS) {
          t01BySymbol[sym] = createDefaultSymbolT01State();
        }
      }

      const symbols: TradingSymbol[] =
        parsed.allThreeSymbolsV14 === true
          ? sanitizeAlertSymbols(parsed.symbols)
          : [...DEFAULT_ALERT_SYMBOLS];

      const rawStochDir = String(parsed.stochM1Direction || '');
      const normalizedStochDirection: 'both' | 'below50_only' | 'above50_only' =
        rawStochDir === 'below50_only' || rawStochDir === 'over80_only'
          ? 'below50_only'
          : rawStochDir === 'above50_only' || rawStochDir === 'under20_only'
          ? 'above50_only'
          : 'both';

      const migratedState: PersistedServerState = {
        vapidKeys,
        enabled: false,
        m15Enabled: false,
        m15StandaloneAlerts: false,
        m30CisdEnabled: false,
        m15StandaloneDefaultedV2: true,
        multiAssetDefaultedV3: true,
        us100AlertOnlyV4: true,
        githubSyncSignalsOffV5: true,
        wpr70MigratedV6: true,
        wpr14M5MigratedV7: true,
        us100XauAlertDefaultedV9: true,
        m30CisdPullbackMigratedV10: true,
        m1AlertMigratedV11: true,
        wpr8020M5M15MigratedV12: true,
        us100XauOnlyV13: true,
        allThreeSymbolsV14: true,
        wpr42M5OnlyMigratedV15: true,
        stochM1Enabled:
          parsed.wpr42M5OnlyMigratedV15 === true && typeof parsed.stochM1Enabled === 'boolean'
            ? parsed.stochM1Enabled
            : true,
        m15WprEnabled: false,
        m1AlertEnabled: false,
        stochM1Direction: normalizedStochDirection,
        t01BySymbol,
        symbols,
        ntfyTopic:
          typeof parsed.ntfyTopic === 'string' && parsed.ntfyTopic
            ? parsed.ntfyTopic
            : envNtfy,
        telegramBotToken:
          typeof parsed.telegramBotToken === 'string' && parsed.telegramBotToken
            ? parsed.telegramBotToken
            : envTgToken,
        telegramChatId: FIXED_TELEGRAM_CHAT_ID,
        telegramMode:
          parsed.telegramMode === 'fallback' || parsed.telegramMode === 'always'
            ? parsed.telegramMode
            : envTgMode,
        telegramSenderEnabled: (() => {
          if (parsed.telegramSenderExplicitlySet === true && typeof parsed.telegramSenderEnabled === 'boolean') {
            return parsed.telegramSenderEnabled;
          }
          return typeof parsed.telegramSenderEnabled === 'boolean'
            ? parsed.telegramSenderEnabled
            : true;
        })(),
        telegramSenderExplicitlySet: parsed.telegramSenderExplicitlySet === true,
        direction:
          parsed.direction === 'buy_only' || parsed.direction === 'sell_only'
            ? parsed.direction
            : 'both',
        m15Direction:
          parsed.m15Direction === 'buy_only' || parsed.m15Direction === 'sell_only'
            ? parsed.m15Direction
            : 'both',
        aoImmediateCross:
          typeof parsed.aoImmediateCross === 'boolean' ? parsed.aoImmediateCross : true,
        aoTimeframes: ['M5'],
        cisdTimeframes: ['M30'],
        subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        events: Array.isArray(parsed.events) ? parsed.events.slice(0, 30) : [],
        dispatchedKeys: Array.isArray(parsed.dispatchedKeys)
          ? parsed.dispatchedKeys.filter((k): k is string => typeof k === 'string').slice(-300)
          : [],
        githubToken:
          typeof parsed.githubToken === 'string' && parsed.githubToken
            ? parsed.githubToken
            : envGithubToken,
        githubOwner:
          typeof parsed.githubOwner === 'string' && parsed.githubOwner
            ? parsed.githubOwner
            : envGithubOwner,
        githubRepo:
          typeof parsed.githubRepo === 'string' && parsed.githubRepo
            ? parsed.githubRepo
            : envGithubRepo,
        githubBranch:
          typeof parsed.githubBranch === 'string' && parsed.githubBranch
            ? parsed.githubBranch
            : envGithubBranch,
        githubPrivate: typeof parsed.githubPrivate === 'boolean' ? parsed.githubPrivate : true,
        githubUploadAllowed:
          typeof parsed.githubUploadAllowed === 'boolean' ? parsed.githubUploadAllowed : false,
        githubAutoSyncCode:
          typeof parsed.githubAutoSyncCode === 'boolean' ? parsed.githubAutoSyncCode : true,
        githubSyncSignals:
          parsed.githubSyncSignalsOffV5 === true &&
          typeof parsed.githubSyncSignals === 'boolean'
            ? parsed.githubSyncSignals
            : false,
        githubLastSyncedHash:
          typeof parsed.githubLastSyncedHash === 'string' ? parsed.githubLastSyncedHash : '',
        githubLastSyncAt:
          typeof parsed.githubLastSyncAt === 'string' ? parsed.githubLastSyncAt : null,
        githubLastCommitUrl:
          typeof parsed.githubLastCommitUrl === 'string' ? parsed.githubLastCommitUrl : null,
        githubLastError:
          typeof parsed.githubLastError === 'string' ? parsed.githubLastError : null,
      };
      if (
        parsed.m15StandaloneDefaultedV2 !== true ||
        parsed.multiAssetDefaultedV3 !== true ||
        parsed.us100AlertOnlyV4 !== true ||
        parsed.githubSyncSignalsOffV5 !== true ||
        parsed.wpr70MigratedV6 !== true ||
        parsed.wpr14M5MigratedV7 !== true ||
        parsed.us100XauAlertDefaultedV9 !== true ||
        parsed.m30CisdPullbackMigratedV10 !== true ||
        parsed.m1AlertMigratedV11 !== true ||
        parsed.wpr8020M5M15MigratedV12 !== true ||
        parsed.us100XauOnlyV13 !== true ||
        parsed.allThreeSymbolsV14 !== true ||
        parsed.wpr42M5OnlyMigratedV15 !== true
      ) {
        savePersistedState(migratedState);
      }
      return migratedState;
    }
  } catch {
    // Fall back to fresh default state
  }

  const vapidKeys =
    envPublic && envPrivate
      ? { publicKey: envPublic, privateKey: envPrivate }
      : webpush.generateVAPIDKeys();

  const initial: PersistedServerState = {
    vapidKeys,
    enabled: false,
    m15Enabled: false,
    m15StandaloneAlerts: false,
    m30CisdEnabled: false,
    m15StandaloneDefaultedV2: true,
    multiAssetDefaultedV3: true,
    us100AlertOnlyV4: true,
    githubSyncSignalsOffV5: true,
    wpr70MigratedV6: true,
    wpr14M5MigratedV7: true,
    us100XauAlertDefaultedV9: true,
    m30CisdPullbackMigratedV10: true,
    m1AlertMigratedV11: true,
    wpr8020M5M15MigratedV12: true,
    us100XauOnlyV13: true,
    allThreeSymbolsV14: true,
    wpr42M5OnlyMigratedV15: true,
    stochM1Enabled: true,
    m15WprEnabled: false,
    m1AlertEnabled: false,
    stochM1Direction: 'both',
    t01BySymbol: {
      US100: createDefaultSymbolT01State(),
      BTCUSD: createDefaultSymbolT01State(),
      XAUUSD: createDefaultSymbolT01State(),
    },
    symbols: [...DEFAULT_ALERT_SYMBOLS],
    ntfyTopic: envNtfy,
    telegramBotToken: envTgToken,
    telegramChatId: envTgChatId,
    telegramMode: envTgMode,
    telegramSenderEnabled: true,
    telegramSenderExplicitlySet: false,
    direction: 'both',
    m15Direction: 'both',
    aoImmediateCross: true,
    aoTimeframes: ['M5'],
    cisdTimeframes: ['M30'],
    subscriptions: [],
    events: [],
    dispatchedKeys: [],
    githubToken: envGithubToken,
    githubOwner: envGithubOwner,
    githubRepo: envGithubRepo,
    githubBranch: envGithubBranch,
    githubPrivate: true,
    githubUploadAllowed: false,
    githubAutoSyncCode: true,
    githubSyncSignals: false,
    githubLastSyncedHash: '',
    githubLastSyncAt: null,
    githubLastCommitUrl: null,
    githubLastError: null,
  };
  savePersistedState(initial);
  return initial;
}

function savePersistedState(state: PersistedServerState): void {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // Ignore read-only filesystem errors
  }
}

const persisted = loadPersistedState();

webpush.setVapidDetails(
  'mailto:alerts@aosignal.local',
  persisted.vapidKeys.publicKey,
  persisted.vapidKeys.privateKey
);

const monitorRuntime = {
  serverBootMs: Date.now(),
  lastCheckedAt: null as string | null,
  lastCheckedMs: 0,
  isRunningCycle: false,
  cycleStartedMs: 0,
  lastBarBySymbol: {} as Partial<Record<TradingSymbol, string>>,
  lastM15BarBySymbol: {} as Partial<Record<TradingSymbol, string>>,
  dispatchedLiveSignalKeys: new Set<string>(),
};

interface PendingTelegramRetry {
  eventId: string;
  symbol: TradingSymbol;
  timeframe: 'M5';
  signal: 'BUY' | 'SELL';
  wpr42: number;
  timestampIso: string;
  dedupeKey: string;
  attempts: number;
  nextAttemptMs: number;
}

const pendingTelegramRetries: PendingTelegramRetry[] = [];

function isPermanentTelegramError(err?: string): boolean {
  if (!err) return false;
  const lower = err.toLowerCase();
  return (
    lower.includes('401') ||
    lower.includes('unauthorized') ||
    lower.includes('token ไม่ถูกต้อง') ||
    lower.includes('chat not found') ||
    lower.includes('blocked') ||
    lower.includes('kicked') ||
    lower.includes('deactivated')
  );
}

function normalizeLiveBarBucketIso(
  strategy: 'AO' | 'CISD' | 'STOCH' | 'MS',
  timeframe: string,
  timestampIso: string
): string {
  const ms = new Date(timestampIso).getTime();
  if (!Number.isFinite(ms)) return timestampIso;
  const tf = timeframe.toUpperCase();
  if (tf === 'H4') {
    const bucket = Math.floor(ms / (240 * 60000)) * (240 * 60000);
    return new Date(bucket).toISOString();
  }
  if (tf === 'M30' || (strategy === 'CISD' && tf !== 'M15')) {
    const bucket = Math.floor(ms / (30 * 60000)) * (30 * 60000);
    return new Date(bucket).toISOString();
  }
  if (tf === 'M15') {
    const bucket = Math.floor(ms / (15 * 60000)) * (15 * 60000);
    return new Date(bucket).toISOString();
  }
  if (tf === 'M1') {
    const bucket = Math.floor(ms / 60000) * 60000;
    return new Date(bucket).toISOString();
  }
  if (tf === 'M5' || strategy === 'STOCH') {
    const bucket = Math.floor(ms / (5 * 60000)) * (5 * 60000);
    return new Date(bucket).toISOString();
  }
  return new Date(ms).toISOString();
}

function getCanonicalLiveSignalKey(
  strategy: 'AO' | 'CISD' | 'STOCH' | 'MS',
  timeframe: string,
  symbol: string,
  timestampIso: string,
  signal: 'BUY' | 'SELL'
): string {
  const tf = timeframe.toUpperCase();
  const sym = symbol.toUpperCase();
  const normalizedIso = normalizeLiveBarBucketIso(strategy, tf, timestampIso);
  if (strategy === 'STOCH') {
    return `live-${tf}-${tf === 'M5' ? 'WPR42' : 'WPR50'}-${sym}-${normalizedIso}-${signal}`;
  }
  return `live-${tf}-${strategy}-${sym}-${normalizedIso}-${signal}`;
}

function markLiveSignalDispatched(key: string, persistState = true) {
  monitorRuntime.dispatchedLiveSignalKeys.add(key);
  if (monitorRuntime.dispatchedLiveSignalKeys.size > 300) {
    const first = monitorRuntime.dispatchedLiveSignalKeys.values().next().value;
    if (first) monitorRuntime.dispatchedLiveSignalKeys.delete(first);
  }
  if (!persisted.dispatchedKeys.includes(key)) {
    persisted.dispatchedKeys.push(key);
    if (persisted.dispatchedKeys.length > 300) {
      persisted.dispatchedKeys = persisted.dispatchedKeys.slice(-300);
    }
    if (persistState) {
      savePersistedState(persisted);
    }
  }
}

for (const key of persisted.dispatchedKeys) {
  monitorRuntime.dispatchedLiveSignalKeys.add(key);
}
for (const ev of persisted.events) {
  if (ev.id) {
    markLiveSignalDispatched(`live-${ev.id}`, false);
    const wprMatch = ev.id.match(/^(M5|M1)-WPR-([A-Z0-9]+)-(.+)-(BUY|SELL)$/);
    if (wprMatch) {
      markLiveSignalDispatched(
        getCanonicalLiveSignalKey(
          'STOCH',
          wprMatch[1],
          wprMatch[2],
          wprMatch[3],
          wprMatch[4] as 'BUY' | 'SELL'
        ),
        false
      );
    }
  }
}

function maskTelegramToken(token: string): string {
  const clean = sanitizeTelegramToken(token);
  if (!clean) return '';
  if (clean.length <= 14) return `${clean.slice(0, 4)}••••${clean.slice(-3)}`;
  const colonIdx = clean.indexOf(':');
  if (colonIdx > 0 && clean.length - colonIdx > 10) {
    return `${clean.slice(0, colonIdx + 1)}••••••${clean.slice(-5)}`;
  }
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

function syncPersistence() {
  savePersistedState(persisted);
}

function getOrCreateT01State(symbol: TradingSymbol = 'US100'): SymbolT01PersistedState {
  if (!persisted.t01BySymbol[symbol]) {
    persisted.t01BySymbol[symbol] = createDefaultSymbolT01State();
  }
  return persisted.t01BySymbol[symbol];
}

function getT01StateSnapshot(symbol: TradingSymbol = 'US100'): T01StateSnapshot {
  const s = getOrCreateT01State(symbol);
  return {
    activeBias: s.t01ActiveBias,
    biasBarIso: s.t01BiasBarIso,
    biasCloseIso: s.t01BiasCloseIso,
    biasCisdLevel: s.t01BiasCisdLevel,
    waitingReset: s.t01WaitingReset,
    roundCount: s.t01RoundCount,
    lastAlertBarIso: s.t01LastAlertBarIso,
    m15StandaloneAlerts: persisted.m15StandaloneAlerts,
  };
}

function getAllT01StateSnapshots(): Record<TradingSymbol, T01StateSnapshot> {
  return {
    US100: getT01StateSnapshot('US100'),
    BTCUSD: getT01StateSnapshot('BTCUSD'),
    XAUUSD: getT01StateSnapshot('XAUUSD'),
  };
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectDeployableFiles(rootDir: string): string[] {
  const skipDirs = new Set(['node_modules', '.git', '.data', 'dist', '.vite']);
  const skipFilePrefixes = ['.env'];
  const skipExactFiles = new Set(['.env', '.env.local']);
  const results: string[] = [];

  const walk = (dir: string, relBase: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        if (relPath === 'public/assets/aistudio') continue;
        walk(path.join(dir, entry.name), relPath);
      } else if (entry.isFile()) {
        if (skipExactFiles.has(entry.name)) continue;
        if (skipFilePrefixes.some((p) => entry.name.startsWith(p) && entry.name !== '.env.example')) {
          continue;
        }
        if (entry.name.endsWith('.zip')) continue;
        results.push(relPath);
      }
    }
  };

  walk(rootDir, '');
  return results.sort();
}

function buildZipBuffer(rootDir: string, relPaths: string[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const relPath of relPaths) {
    const fullPath = path.join(rootDir, relPath);
    const raw = fs.readFileSync(fullPath);
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const nameBuf = Buffer.from(`ao-signal-studio/${relPath}`, 'utf-8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(relPaths.length, 8);
  eocd.writeUInt16LE(relPaths.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const githubRuntime = {
  isSyncing: false,
  pendingResync: false,
  debounceTimer: null as NodeJS.Timeout | null,
};

function sanitizeGithubRepoName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/github\.com\/[^/]+\//i, '')
    .replace(/\.git$/i, '')
    .replace(/[^A-Za-z0-9._-]/g, '-');
  return cleaned || 'ao-signal-studio';
}

function buildSignalsSnapshotJson(): Buffer {
  const payload = {
    app: 'Cisd เตือน (M15)',
    monitoredSymbols: persisted.symbols,
    direction: persisted.direction,
    totalCapturedSignals: persisted.events.length,
    latestSignalAt: persisted.events[0]?.timestamp || null,
    events: persisted.events.map((ev) => ({
      id: ev.id,
      timestamp: ev.timestamp,
      symbol: ev.symbol,
      signal: ev.signal,
      aoPrev: ev.aoPrev,
      aoCurr: ev.aoCurr,
      price: ev.price,
      deliveredToTelegram: ev.deliveredToTelegram,
      deliveredToNtfy: ev.deliveredToNtfy,
      deliveredWebPushCount: ev.deliveredWebPushCount,
    })),
  };
  return Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf-8');
}

function computeWorkspaceSnapshot(): {
  entries: Array<{ path: string; buffer: Buffer }>;
  hash: string;
} {
  const relFiles = collectDeployableFiles(__dirname);
  const hasher = crypto.createHash('sha256');
  const entries: Array<{ path: string; buffer: Buffer }> = [];

  for (const relPath of relFiles) {
    try {
      const buf = fs.readFileSync(path.join(__dirname, relPath));
      entries.push({ path: relPath, buffer: buf });
      hasher.update(relPath);
      hasher.update('\0');
      hasher.update(buf);
      hasher.update('\0');
    } catch {
      // Skip file if deleted mid-scan
    }
  }

  if (persisted.githubSyncSignals) {
    const signalsBuf = buildSignalsSnapshotJson();
    entries.push({ path: 'data/signals-log.json', buffer: signalsBuf });
    hasher.update('data/signals-log.json');
    hasher.update('\0');
    hasher.update(signalsBuf);
    hasher.update('\0');
  }

  return {
    entries,
    hash: hasher.digest('hex'),
  };
}

async function githubApiRequest<T = any>(
  token: string,
  method: string,
  endpointPath: string,
  body?: unknown
): Promise<{ status: number; ok: boolean; data: T; errorMessage?: string }> {
  const url = endpointPath.startsWith('https://')
    ? endpointPath
    : `https://api.github.com${endpointPath}`;

  const res = await fetch(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Cisd-Alert-App',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });

  const text = await res.text();
  let parsed: any = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { message: text };
  }

  return {
    status: res.status,
    ok: res.ok,
    data: parsed as T,
    errorMessage: !res.ok ? parsed?.message || `GitHub HTTP ${res.status}` : undefined,
  };
}

async function fetchGithubAuthenticatedUser(token: string): Promise<{
  ok: boolean;
  login?: string;
  name?: string;
  error?: string;
}> {
  const clean = token.trim();
  if (!clean) return { ok: false, error: 'กรุณากรอก GitHub Personal Access Token' };
  try {
    const res = await githubApiRequest<{ login?: string; name?: string }>(
      clean,
      'GET',
      '/user'
    );
    if (!res.ok || !res.data?.login) {
      return {
        ok: false,
        error:
          res.status === 401
            ? 'GitHub Token ไม่ถูกต้องหรือหมดอายุ กรุณาสร้าง Token ที่มีสิทธิ์ repo ใหม่'
            : res.errorMessage || 'ตรวจสอบบัญชี GitHub ไม่สำเร็จ',
      };
    }
    return { ok: true, login: res.data.login, name: res.data.name };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'เชื่อมต่อ GitHub.com ไม่สำเร็จ' };
  }
}

async function ensureGithubRepoAndBranch(params: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  isPrivate: boolean;
  authenticatedLogin: string;
}): Promise<{ parentCommitSha: string }> {
  const { token, owner, repo, branch, isPrivate, authenticatedLogin } = params;
  const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let repoRes = await githubApiRequest<{ default_branch?: string }>(token, 'GET', repoPath);

  if (repoRes.status === 404) {
    if (owner.toLowerCase() !== authenticatedLogin.toLowerCase()) {
      throw new Error(
        `ไม่พบ Repository "${owner}/${repo}" หรือ Token ไม่มีสิทธิ์สร้างภายใต้ชื่อ ${owner}`
      );
    }
    const createRes = await githubApiRequest<{ default_branch?: string }>(
      token,
      'POST',
      '/user/repos',
      {
        name: repo,
        private: isPrivate,
        auto_init: true,
        description:
          'Cisd เตือน — Real-Time US100 M15 CISD Monitor & Alert System',
      }
    );
    if (!createRes.ok) {
      throw new Error(createRes.errorMessage || `สร้าง Repository "${repo}" บน GitHub ไม่สำเร็จ`);
    }
    repoRes = createRes;
    await new Promise((r) => setTimeout(r, 900));
  } else if (!repoRes.ok) {
    throw new Error(repoRes.errorMessage || 'ไม่สามารถเข้าถึง Repository บน GitHub ได้');
  }

  const refPath = `${repoPath}/git/ref/heads/${encodeURIComponent(branch)}`;
  const refRes = await githubApiRequest<{ object?: { sha?: string } }>(token, 'GET', refPath);
  if (refRes.ok && refRes.data?.object?.sha) {
    return { parentCommitSha: refRes.data.object.sha };
  }

  // Try seeding empty repo or branching off default_branch
  const defaultBranch = repoRes.data?.default_branch;
  if (defaultBranch && defaultBranch !== branch) {
    const defRefRes = await githubApiRequest<{ object?: { sha?: string } }>(
      token,
      'GET',
      `${repoPath}/git/ref/heads/${encodeURIComponent(defaultBranch)}`
    );
    if (defRefRes.ok && defRefRes.data?.object?.sha) {
      const createBranchRes = await githubApiRequest<{ object?: { sha?: string } }>(
        token,
        'POST',
        `${repoPath}/git/refs`,
        {
          ref: `refs/heads/${branch}`,
          sha: defRefRes.data.object.sha,
        }
      );
      if (createBranchRes.ok && createBranchRes.data?.object?.sha) {
        return { parentCommitSha: createBranchRes.data.object.sha };
      }
    }
  }

  // Repo is completely empty (404/409 on git/refs) -> bootstrap README via Contents API
  const initContent = Buffer.from(
    '# Cisd เตือน\n\nInitializing real-time US100 M15 workspace sync...\n',
    'utf-8'
  ).toString('base64');
  const seedRes = await githubApiRequest<{ commit?: { sha?: string } }>(
    token,
    'PUT',
    `${repoPath}/contents/README.md`,
    {
      message: 'chore: initialize repository',
      content: initContent,
      branch,
    }
  );
  if (!seedRes.ok || !seedRes.data?.commit?.sha) {
    throw new Error(
      seedRes.errorMessage || `ไม่สามารถสร้าง Branch "${branch}" ใน Repository ได้`
    );
  }
  return { parentCommitSha: seedRes.data.commit.sha };
}

async function syncWorkspaceToGithub(options?: {
  force?: boolean;
  reason?: string;
  approved?: boolean;
}): Promise<{
  ok: boolean;
  committed: boolean;
  syncedFilesCount: number;
  commitUrl?: string;
  error?: string;
}> {
  const token = persisted.githubToken.trim();
  const repo = sanitizeGithubRepoName(persisted.githubRepo);
  const branch = persisted.githubBranch.trim() || 'main';
  if (!token || !repo) {
    return { ok: false, committed: false, syncedFilesCount: 0, error: 'ยังไม่ได้ตั้งค่า GitHub' };
  }
  if (!persisted.githubUploadAllowed && !options?.approved) {
    return {
      ok: false,
      committed: false,
      syncedFilesCount: 0,
      error: 'ยังไม่อนุญาตให้อัปโหลดขึ้น GitHub (กรุณากดปุ่มอนุญาตอัปโหลดก่อน)',
    };
  }

  if (githubRuntime.isSyncing) {
    githubRuntime.pendingResync = true;
    return {
      ok: true,
      committed: false,
      syncedFilesCount: 0,
    };
  }

  const snapshot = computeWorkspaceSnapshot();
  if (!options?.force && snapshot.hash === persisted.githubLastSyncedHash) {
    return {
      ok: true,
      committed: false,
      syncedFilesCount: snapshot.entries.length,
      commitUrl: persisted.githubLastCommitUrl || undefined,
    };
  }

  githubRuntime.isSyncing = true;
  try {
    const userRes = await fetchGithubAuthenticatedUser(token);
    if (!userRes.ok || !userRes.login) {
      throw new Error(userRes.error || 'ตรวจสอบ GitHub Token ไม่สำเร็จ');
    }

    const owner = persisted.githubOwner.trim() || userRes.login;
    if (persisted.githubOwner !== owner) {
      persisted.githubOwner = owner;
    }

    const { parentCommitSha } = await ensureGithubRepoAndBranch({
      token,
      owner,
      repo,
      branch,
      isPrivate: persisted.githubPrivate,
      authenticatedLogin: userRes.login,
    });

    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const treeItems: Array<{
      path: string;
      mode: '100644';
      type: 'blob';
      sha: string;
    }> = [];

    // Upload file blobs in small parallel batches to stay fast without hitting secondary limits
    const BATCH_SIZE = 8;
    for (let i = 0; i < snapshot.entries.length; i += BATCH_SIZE) {
      const batch = snapshot.entries.slice(i, i + BATCH_SIZE);
      const uploaded = await Promise.all(
        batch.map(async (item) => {
          const blobRes = await githubApiRequest<{ sha?: string }>(
            token,
            'POST',
            `${repoPath}/git/blobs`,
            {
              content: item.buffer.toString('base64'),
              encoding: 'base64',
            }
          );
          if (!blobRes.ok || !blobRes.data?.sha) {
            throw new Error(
              `อัปโหลดไฟล์ ${item.path} ไม่สำเร็จ: ${blobRes.errorMessage || 'Blob error'}`
            );
          }
          return {
            path: item.path,
            mode: '100644' as const,
            type: 'blob' as const,
            sha: blobRes.data.sha,
          };
        })
      );
      treeItems.push(...uploaded);
    }

    const treeRes = await githubApiRequest<{ sha?: string }>(
      token,
      'POST',
      `${repoPath}/git/trees`,
      { tree: treeItems }
    );
    if (!treeRes.ok || !treeRes.data?.sha) {
      throw new Error(treeRes.errorMessage || 'สร้าง Git Tree บน GitHub ไม่สำเร็จ');
    }

    const timestampBkk = new Date().toLocaleString('th-TH', {
      timeZone: 'Asia/Bangkok',
      hour12: false,
    });
    const reasonTag = options?.reason || 'realtime-sync';
    const commitMsg = `sync(${reasonTag}): update ${snapshot.entries.length} files [${timestampBkk}]`;

    const commitRes = await githubApiRequest<{ sha?: string; html_url?: string }>(
      token,
      'POST',
      `${repoPath}/git/commits`,
      {
        message: commitMsg,
        tree: treeRes.data.sha,
        parents: [parentCommitSha],
      }
    );
    if (!commitRes.ok || !commitRes.data?.sha) {
      throw new Error(commitRes.errorMessage || 'สร้าง Commit บน GitHub ไม่สำเร็จ');
    }

    const patchRefRes = await githubApiRequest(
      token,
      'PATCH',
      `${repoPath}/git/refs/heads/${encodeURIComponent(branch)}`,
      {
        sha: commitRes.data.sha,
        force: false,
      }
    );
    if (!patchRefRes.ok) {
      throw new Error(patchRefRes.errorMessage || 'อัปเดต Branch บน GitHub ไม่สำเร็จ');
    }

    const commitUrl =
      commitRes.data.html_url || `https://github.com/${owner}/${repo}/commit/${commitRes.data.sha}`;

    persisted.githubLastSyncedHash = snapshot.hash;
    persisted.githubLastSyncAt = new Date().toISOString();
    persisted.githubLastCommitUrl = commitUrl;
    persisted.githubLastError = null;
    syncPersistence();

    return {
      ok: true,
      committed: true,
      syncedFilesCount: snapshot.entries.length,
      commitUrl,
    };
  } catch (err: any) {
    const errMsg = err?.message || 'ซิงค์ขึ้น GitHub ไม่สำเร็จ';
    persisted.githubLastError = errMsg;
    syncPersistence();
    return {
      ok: false,
      committed: false,
      syncedFilesCount: 0,
      error: errMsg,
    };
  } finally {
    githubRuntime.isSyncing = false;
    if (githubRuntime.pendingResync) {
      githubRuntime.pendingResync = false;
      scheduleGithubAutoSync('pending-change', 1200);
    }
  }
}

function scheduleGithubAutoSync(reason: string, delayMs = 2500) {
  if (!persisted.githubUploadAllowed) return;
  if (!persisted.githubToken || !persisted.githubRepo) return;
  if (reason === 'signal-event' && !persisted.githubSyncSignals) return;
  if (reason !== 'signal-event' && !persisted.githubAutoSyncCode) return;

  if (githubRuntime.debounceTimer) {
    clearTimeout(githubRuntime.debounceTimer);
  }
  githubRuntime.debounceTimer = setTimeout(() => {
    githubRuntime.debounceTimer = null;
    void syncWorkspaceToGithub({ force: false, reason });
  }, delayMs);
}

function startGithubWorkspaceWatchers() {
  const watchTargets = [
    'src',
    'public',
    'server.ts',
    'package.json',
    'index.html',
    'Dockerfile',
    'render.yaml',
    'README.md',
  ];

  for (const target of watchTargets) {
    const fullPath = path.join(__dirname, target);
    if (!fs.existsSync(fullPath)) continue;
    try {
      fs.watch(fullPath, { recursive: fs.statSync(fullPath).isDirectory() }, (_event, fname) => {
        const name = String(fname || '');
        if (name.includes('.data') || name.includes('node_modules') || name.endsWith('.zip')) {
          return;
        }
        scheduleGithubAutoSync('file-watch', 2500);
      });
    } catch {
      // Fallback polling interval covers filesystems where recursive watch isn't supported
    }
  }

  setInterval(() => {
    if (
      persisted.githubUploadAllowed &&
      persisted.githubToken &&
      persisted.githubRepo &&
      persisted.githubAutoSyncCode
    ) {
      void syncWorkspaceToGithub({ force: false, reason: 'auto-poll' });
    }
  }, 15000);
}

function buildGithubStatusResponse() {
  const owner = persisted.githubOwner.trim();
  const repo = sanitizeGithubRepoName(persisted.githubRepo);
  const snapshot = computeWorkspaceSnapshot();
  return {
    hasToken: Boolean(persisted.githubToken),
    connected: Boolean(persisted.githubToken && owner && repo),
    owner,
    repo,
    branch: persisted.githubBranch || 'main',
    privateRepo: persisted.githubPrivate,
    uploadAllowed: persisted.githubUploadAllowed,
    autoSyncCode: persisted.githubAutoSyncCode,
    syncSignals: persisted.githubSyncSignals,
    lastSyncAt: persisted.githubLastSyncAt,
    lastCommitUrl: persisted.githubLastCommitUrl,
    lastError: persisted.githubLastError,
    isSyncing: githubRuntime.isSyncing,
    fileCount: snapshot.entries.length,
    workspaceChanged: Boolean(
      persisted.githubToken && snapshot.hash !== persisted.githubLastSyncedHash
    ),
    repoUrl: owner && repo ? `https://github.com/${owner}/${repo}` : null,
  };
}

function roundTo(val: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

function formatTimeLabel(date: Date): string {
  return date.toLocaleTimeString('th-TH', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Bangkok',
  });
}

function computeAwesomeOscillator(
  rawBars: Array<Omit<M5Candle, 'ao' | 'aoRising' | 'signal'>>
): M5Candle[] {
  const out: M5Candle[] = [];
  for (let i = 0; i < rawBars.length; i++) {
    const bar = rawBars[i];
    let ao = 0;
    // Standard MT5 Awesome Oscillator: SMA(Median, 5) - SMA(Median, 34), PLOT_DRAW_BEGIN = 33
    if (i >= 33) {
      let sum5 = 0;
      for (let k = i - 4; k <= i; k++) sum5 += rawBars[k].median;
      let sum34 = 0;
      for (let k = i - 33; k <= i; k++) sum34 += rawBars[k].median;
      ao = sum5 / 5 - sum34 / 34;
    }

    const prev = out[i - 1];
    const aoRising = i > 33 && prev ? ao >= prev.ao : true;
    let signal: 'BUY' | 'SELL' | null = null;
    if (i >= 34 && prev) {
      if (prev.ao <= 0 && ao > 0) signal = 'BUY';
      else if (prev.ao >= 0 && ao < 0) signal = 'SELL';
    }

    out.push({ ...bar, ao, aoRising, signal });
  }
  return out;
}

let cachedMarketCalibration: { cashBasis: number; qqqRatio: number; expiresAt: number } = {
  cashBasis: 0,
  qqqRatio: 0,
  expiresAt: 0,
};
const nyOffsetCache = new Map<number, number>();

function getXmServerOffsetSeconds(unixSec: number): number {
  // Cache per 6-hour block since NY DST only flips twice a year
  const cacheKey = Math.floor(unixSec / 21600);
  const cached = nyOffsetCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const dt = new Date(unixSec * 1000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    timeZoneName: 'shortOffset',
  }).formatToParts(dt);
  const tzStr = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT-5';
  const match = tzStr.match(/GMT([+-]\d+)/);
  const nyOffsetHrs = match ? parseInt(match[1], 10) : -5;
  // XM MT5 Server Time = NY Close (17:00 NY = 00:00 Server) -> NY + 7h = EET (+2) / EEST (+3)
  const xmOffsetSec = (nyOffsetHrs + 7) * 3600;
  nyOffsetCache.set(cacheKey, xmOffsetSec);
  return xmOffsetSec;
}

const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
  Accept: 'application/json',
};

async function getLiveMarketCalibration(): Promise<{ cashBasis: number; qqqRatio: number }> {
  if (cachedMarketCalibration.expiresAt > Date.now()) {
    return {
      cashBasis: cachedMarketCalibration.cashBasis,
      qqqRatio: cachedMarketCalibration.qqqRatio,
    };
  }
  let nextCashBasis = cachedMarketCalibration.cashBasis;
  let nextQqqRatio = cachedMarketCalibration.qqqRatio;

  try {
    const [futRes, cashRes, qqqRes] = await Promise.all([
      fetch(
        'https://query1.finance.yahoo.com/v8/finance/chart/NQ%3DF?interval=15m&range=5d&includePrePost=true',
        { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(5000) }
      ),
      fetch(
        'https://query1.finance.yahoo.com/v8/finance/chart/%5ENDX?interval=15m&range=5d&includePrePost=true',
        { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(5000) }
      ),
      fetch(
        'https://query1.finance.yahoo.com/v8/finance/chart/QQQ?interval=15m&range=5d&includePrePost=true',
        { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(5000) }
      ),
    ]);

    const [futJson, cashJson, qqqJson] = await Promise.all([
      futRes.ok ? futRes.json().catch(() => null) : null,
      cashRes.ok ? cashRes.json().catch(() => null) : null,
      qqqRes.ok ? qqqRes.json().catch(() => null) : null,
    ]);

    const cashResult = cashJson?.chart?.result?.[0];
    const cashTs: number[] = cashResult?.timestamp || [];
    const cashCloses: Array<number | null> = cashResult?.indicators?.quote?.[0]?.close || [];
    const cashMap = new Map<number, number>();
    for (let i = 0; i < cashTs.length; i++) {
      if (cashCloses[i] != null && Number(cashCloses[i]) > 0) {
        cashMap.set(cashTs[i], Number(cashCloses[i]));
      }
    }

    const futResult = futJson?.chart?.result?.[0];
    const futTs: number[] = futResult?.timestamp || [];
    const futCloses: Array<number | null> = futResult?.indicators?.quote?.[0]?.close || [];
    const diffs: number[] = [];
    for (let i = 0; i < futTs.length; i++) {
      if (futCloses[i] != null && cashMap.has(futTs[i])) {
        diffs.push(Number(futCloses[i]) - (cashMap.get(futTs[i]) as number));
      }
    }
    if (diffs.length >= 3) {
      const recent = diffs.slice(-20).sort((a, b) => a - b);
      const median = recent[Math.floor(recent.length / 2)];
      nextCashBasis = Math.round(median * 4) / 4;
    }

    const qqqResult = qqqJson?.chart?.result?.[0];
    const qqqTs: number[] = qqqResult?.timestamp || [];
    const qqqCloses: Array<number | null> = qqqResult?.indicators?.quote?.[0]?.close || [];
    const exactRatios: number[] = [];
    const futDerivedRatios: number[] = [];
    const futMap = new Map<number, number>();
    for (let i = 0; i < futTs.length; i++) {
      if (futCloses[i] != null && Number(futCloses[i]) > 0) {
        futMap.set(futTs[i], Number(futCloses[i]));
      }
    }
    for (let i = 0; i < qqqTs.length; i++) {
      const qClose = Number(qqqCloses[i]);
      if (!Number.isFinite(qClose) || qClose <= 0) continue;
      const ndxClose = cashMap.get(qqqTs[i]);
      if (ndxClose && ndxClose > 0) {
        exactRatios.push(ndxClose / qClose);
      } else {
        const futClose = futMap.get(qqqTs[i]);
        if (futClose && futClose > 0) {
          futDerivedRatios.push((futClose - nextCashBasis) / qClose);
        }
      }
    }
    const chosenRatios = exactRatios.length >= 3 ? exactRatios : futDerivedRatios;
    if (chosenRatios.length >= 3) {
      const recentRatios = chosenRatios.slice(-16).sort((a, b) => a - b);
      nextQqqRatio = recentRatios[Math.floor(recentRatios.length / 2)];
    }

    if (diffs.length >= 3 || chosenRatios.length >= 3) {
      cachedMarketCalibration = {
        cashBasis: nextCashBasis,
        qqqRatio: nextQqqRatio,
        expiresAt: Date.now() + 60000,
      };
      return { cashBasis: nextCashBasis, qqqRatio: nextQqqRatio };
    }
  } catch {
    // Keep previous cached calibration on transient upstream failure
  }

  cachedMarketCalibration = {
    cashBasis: nextCashBasis,
    qqqRatio: nextQqqRatio,
    expiresAt: Date.now() + 15000,
  };
  return { cashBasis: nextCashBasis, qqqRatio: nextQqqRatio };
}

async function getLiveCashBasis(): Promise<number> {
  const cal = await getLiveMarketCalibration();
  return cal.cashBasis;
}

interface Tail1mBar {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  isExact: boolean;
}

interface RealtimeTailData {
  bars: Tail1mBar[];
  liveMeta: { price: number; timeSec: number; source: 'NDX' | 'QQQ' } | null;
}

async function fetchRealtimeTailData(qqqRatio: number): Promise<RealtimeTailData> {
  const [ndxRes, qqqRes] = await Promise.all([
    fetch(
      'https://query1.finance.yahoo.com/v8/finance/chart/%5ENDX?interval=1m&range=1d&includePrePost=true',
      { headers: YAHOO_HEADERS, cache: 'no-store', signal: AbortSignal.timeout(4500) }
    ).catch(() => null),
    qqqRatio > 0
      ? fetch(
          'https://query1.finance.yahoo.com/v8/finance/chart/QQQ?interval=1m&range=1d&includePrePost=true',
          { headers: YAHOO_HEADERS, cache: 'no-store', signal: AbortSignal.timeout(4500) }
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  const [ndxJson, qqqJson] = await Promise.all([
    ndxRes && ndxRes.ok ? ndxRes.json().catch(() => null) : null,
    qqqRes && qqqRes.ok ? qqqRes.json().catch(() => null) : null,
  ]);

  const byTs = new Map<number, Tail1mBar>();

  const qqqResult = qqqJson?.chart?.result?.[0];
  if (qqqResult && qqqRatio > 0) {
    const tsArr: number[] = qqqResult.timestamp || [];
    const quote = qqqResult.indicators?.quote?.[0] || {};
    const oArr: Array<number | null> = quote.open || [];
    const hArr: Array<number | null> = quote.high || [];
    const lArr: Array<number | null> = quote.low || [];
    const cArr: Array<number | null> = quote.close || [];
    for (let i = 0; i < tsArr.length; i++) {
      const o = oArr[i];
      const h = hArr[i];
      const l = lArr[i];
      const c = cArr[i];
      if (o == null || h == null || l == null || c == null) continue;
      byTs.set(tsArr[i], {
        ts: tsArr[i],
        o: Number(o) * qqqRatio,
        h: Number(h) * qqqRatio,
        l: Number(l) * qqqRatio,
        c: Number(c) * qqqRatio,
        isExact: false,
      });
    }
  }

  const ndxResult = ndxJson?.chart?.result?.[0];
  if (ndxResult) {
    const tsArr: number[] = ndxResult.timestamp || [];
    const quote = ndxResult.indicators?.quote?.[0] || {};
    const oArr: Array<number | null> = quote.open || [];
    const hArr: Array<number | null> = quote.high || [];
    const lArr: Array<number | null> = quote.low || [];
    const cArr: Array<number | null> = quote.close || [];
    for (let i = 0; i < tsArr.length; i++) {
      const o = oArr[i];
      const h = hArr[i];
      const l = lArr[i];
      const c = cArr[i];
      if (o == null || h == null || l == null || c == null) continue;
      byTs.set(tsArr[i], {
        ts: tsArr[i],
        o: Number(o),
        h: Number(h),
        l: Number(l),
        c: Number(c),
        isExact: true,
      });
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ndxMetaPrice = Number(ndxResult?.meta?.regularMarketPrice);
  const ndxMetaTime = Math.floor(Number(ndxResult?.meta?.regularMarketTime) || 0);
  const qqqMetaPrice = Number(qqqResult?.meta?.regularMarketPrice);
  const qqqMetaTime = Math.floor(Number(qqqResult?.meta?.regularMarketTime) || 0);

  const ndxMetaLive =
    Number.isFinite(ndxMetaPrice) && ndxMetaPrice > 0 && nowSec - ndxMetaTime <= 180;
  const qqqMetaLive =
    qqqRatio > 0 &&
    Number.isFinite(qqqMetaPrice) &&
    qqqMetaPrice > 0 &&
    nowSec - qqqMetaTime <= 180;

  let liveMeta: { price: number; timeSec: number; source: 'NDX' | 'QQQ' } | null = null;
  if (ndxMetaLive && (!qqqMetaLive || ndxMetaTime >= qqqMetaTime - 60)) {
    liveMeta = { price: ndxMetaPrice, timeSec: ndxMetaTime, source: 'NDX' };
  } else if (qqqMetaLive) {
    liveMeta = { price: qqqMetaPrice * qqqRatio, timeSec: qqqMetaTime, source: 'QQQ' };
  }

  const bars = [...byTs.values()].sort((a, b) => a.ts - b.ts);
  return { bars, liveMeta };
}

const YAHOO_AO_PARAMS: Record<
  AoTimeframe,
  { interval: string; range: string; maxAgeMinutes: number; cacheMs: number }
> = {
  M5: { interval: '5m', range: '5d', maxAgeMinutes: 20, cacheMs: 3000 },
};

async function fetchYahooAo(
  symbol: TradingSymbol,
  timeframe: AoTimeframe = 'M5'
): Promise<MarketFeedResult> {
  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const cfg = YAHOO_AO_PARAMS[timeframe];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    mapping.ticker
  )}?interval=${encodeURIComponent(cfg.interval)}&range=${encodeURIComponent(
    cfg.range
  )}&includePrePost=true`;

  const [res, cashBasis] = await Promise.all([
    fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    }),
    symbol === 'US100' ? getLiveCashBasis() : Promise.resolve(0),
  ]);

  if (!res.ok) {
    throw new Error(`Market feed ${timeframe} HTTP ${res.status}`);
  }

  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  const metaPrice = Number(result?.meta?.regularMarketPrice) - cashBasis;
  const timestamps: number[] = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0] || {};
  const opens: Array<number | null> = quote.open || [];
  const highs: Array<number | null> = quote.high || [];
  const lows: Array<number | null> = quote.low || [];
  const closes: Array<number | null> = quote.close || [];

  const cleaned: Array<Omit<M5Candle, 'ao' | 'aoRising' | 'signal'>> = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    const dt = new Date(timestamps[i] * 1000);
    const open = roundTo(o - cashBasis, mapping.digits);
    const high = roundTo(h - cashBasis, mapping.digits);
    const low = roundTo(l - cashBasis, mapping.digits);
    const close = roundTo(c - cashBasis, mapping.digits);
    cleaned.push({
      index: cleaned.length,
      timeLabel: formatTimeLabel(dt),
      timestampIso: dt.toISOString(),
      open,
      high,
      low,
      close,
      median: (high + low) / 2,
    });
  }

  if (cleaned.length > 0 && Number.isFinite(metaPrice) && metaPrice > 0) {
    const last = cleaned[cleaned.length - 1];
    const ageMin = (Date.now() - new Date(last.timestampIso).getTime()) / 60000;
    if (ageMin <= cfg.maxAgeMinutes) {
      const liveClose = roundTo(metaPrice, mapping.digits);
      last.close = liveClose;
      last.high = Math.max(last.high, liveClose);
      last.low = Math.min(last.low, liveClose);
      last.median = (last.high + last.low) / 2;
    }
  }

  const warmupSlice = cleaned.slice(-180).map((b, idx) => ({ ...b, index: idx }));
  if (warmupSlice.length < 36) {
    throw new Error(`ข้อมูล ${timeframe} ไม่เพียงพอสำหรับคำนวณ AO`);
  }

  const bars = computeAwesomeOscillator(warmupSlice)
    .slice(-90)
    .map((b, idx) => ({ ...b, index: idx }));

  const latestBarTs = new Date(bars[bars.length - 1].timestampIso).getTime();
  const ageMinutes = (Date.now() - latestBarTs) / 60000;
  const marketState = ageMinutes <= cfg.maxAgeMinutes ? 'LIVE' : 'MARKET CLOSED';

  return {
    symbol,
    source: `XM ${mapping.brokerLabel} ${timeframe}`,
    marketState,
    fetchedAt: new Date().toISOString(),
    bars,
  };
}

async function getLiveAoFeed(
  symbol: TradingSymbol,
  timeframe: AoTimeframe = 'M5'
): Promise<MarketFeedResult> {
  const cacheKey = `${symbol}:${timeframe}`;
  const cached = feedCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const data = await fetchYahooAo(symbol, timeframe);

  feedCache.set(cacheKey, {
    expiresAt: Date.now() + YAHOO_AO_PARAMS[timeframe].cacheMs,
    data,
  });
  return data;
}

async function getLiveM5Feed(symbol: TradingSymbol): Promise<MarketFeedResult> {
  return getLiveAoFeed(symbol, 'M5');
}

function detectCisdServer(
  rawBars: Array<{
    index: number;
    timeLabel: string;
    timestampIso: string;
    open: number;
    high: number;
    low: number;
    close: number;
  }>
): {
  bars: M15CisdCandle[];
  segments: M15CisdSegment[];
  latestBearCisdLevel: number | null;
  latestBullCisdLevel: number | null;
  currentTrend: 'BUY' | 'SELL' | null;
  lastSignalInfo: LastCisdSignalInfo | null;
} {
  const n = rawBars.length;
  if (n === 0) {
    return {
      bars: [],
      segments: [],
      latestBearCisdLevel: null,
      latestBullCisdLevel: null,
      currentTrend: null,
      lastSignalInfo: null,
    };
  }

  const bodies = rawBars.map((b) => Math.abs(b.close - b.open));
  const bars: M15CisdCandle[] = [];
  const segments: M15CisdSegment[] = [];

  let bullLeg: {
    originIndex: number;
    originTimeLabel: string;
    open: number;
    extremeHigh: number;
    extremeLow: number;
    candles: number;
    bodySum: number;
  } | null = null;
  let bearLeg: {
    originIndex: number;
    originTimeLabel: string;
    open: number;
    extremeHigh: number;
    extremeLow: number;
    candles: number;
    bodySum: number;
  } | null = null;

  let activeBearCisd: {
    level: number;
    triggered: boolean;
    segmentIndex: number;
  } | null = null;
  let activeBullCisd: {
    level: number;
    triggered: boolean;
    segmentIndex: number;
  } | null = null;
  let currentTrend: 'BUY' | 'SELL' | null = null;

  const avgBodyAt = (idx: number): number => {
    const start = Math.max(0, idx - 14);
    let sum = 0;
    let count = 0;
    for (let k = start; k < idx; k++) {
      sum += bodies[k];
      count++;
    }
    return count > 0 ? sum / count : bodies[idx] || 1;
  };

  const recentHighBefore = (idx: number): number => {
    const start = Math.max(0, idx - 4);
    let maxH = -Infinity;
    for (let k = start; k < idx; k++) {
      if (rawBars[k].high > maxH) maxH = rawBars[k].high;
    }
    return maxH;
  };

  const recentLowBefore = (idx: number): number => {
    const start = Math.max(0, idx - 4);
    let minL = Infinity;
    for (let k = start; k < idx; k++) {
      if (rawBars[k].low < minL) minL = rawBars[k].low;
    }
    return minL;
  };

  for (let i = 0; i < n; i++) {
    const bar = rawBars[i];
    if (i === n - 1) {
      bars.push({
        ...bar,
        index: i,
        cisdSignal: null,
        cisdLevel: null,
        closedBelowCisd: false,
        closedAboveCisd: false,
        activeBearCisdLevel:
          currentTrend !== 'SELL' && activeBearCisd && !activeBearCisd.triggered
            ? activeBearCisd.level
            : null,
        activeBullCisdLevel:
          currentTrend !== 'BUY' && activeBullCisd && !activeBullCisd.triggered
            ? activeBullCisd.level
            : null,
      });
      continue;
    }

    const isBull = bar.close > bar.open;
    const isBear = bar.close < bar.open;
    const body = Math.abs(bar.close - bar.open);
    const avgBody = avgBodyAt(i);

    if (isBear && bullLeg) {
      const isValidLeg =
        bullLeg.candles >= 2 ||
        bullLeg.extremeHigh >= recentHighBefore(bullLeg.originIndex) ||
        bullLeg.bodySum >= avgBody * 0.45;
      if (isValidLeg) {
        const segIdx = segments.length;
        segments.push({
          id: `bear-cisd-${bullLeg.originIndex}-${bar.index}`,
          kind: 'bearish_break',
          level: bullLeg.open,
          originIndex: bullLeg.originIndex,
          originTimeLabel: bullLeg.originTimeLabel,
          endIndex: i,
          triggeredIndex: null,
          triggeredDirection: null,
        });
        activeBearCisd = { level: bullLeg.open, triggered: false, segmentIndex: segIdx };
      }
      bullLeg = null;
    }

    if (isBull && bearLeg) {
      const isValidLeg =
        bearLeg.candles >= 2 ||
        bearLeg.extremeLow <= recentLowBefore(bearLeg.originIndex) ||
        bearLeg.bodySum >= avgBody * 0.45;
      if (isValidLeg) {
        const segIdx = segments.length;
        segments.push({
          id: `bull-cisd-${bearLeg.originIndex}-${bar.index}`,
          kind: 'bullish_break',
          level: bearLeg.open,
          originIndex: bearLeg.originIndex,
          originTimeLabel: bearLeg.originTimeLabel,
          endIndex: i,
          triggeredIndex: null,
          triggeredDirection: null,
        });
        activeBullCisd = { level: bearLeg.open, triggered: false, segmentIndex: segIdx };
      }
      bearLeg = null;
    }

    if (isBull) {
      if (!bullLeg) {
        bullLeg = {
          originIndex: i,
          originTimeLabel: bar.timeLabel,
          open: bar.open,
          extremeHigh: bar.high,
          extremeLow: bar.low,
          candles: 1,
          bodySum: body,
        };
      } else {
        bullLeg.candles += 1;
        bullLeg.bodySum += body;
        bullLeg.extremeHigh = Math.max(bullLeg.extremeHigh, bar.high);
        bullLeg.extremeLow = Math.min(bullLeg.extremeLow, bar.low);
      }
    } else if (isBear) {
      if (!bearLeg) {
        bearLeg = {
          originIndex: i,
          originTimeLabel: bar.timeLabel,
          open: bar.open,
          extremeHigh: bar.high,
          extremeLow: bar.low,
          candles: 1,
          bodySum: body,
        };
      } else {
        bearLeg.candles += 1;
        bearLeg.bodySum += body;
        bearLeg.extremeHigh = Math.max(bearLeg.extremeHigh, bar.high);
        bearLeg.extremeLow = Math.min(bearLeg.extremeLow, bar.low);
      }
    }

    let cisdSignal: 'BUY' | 'SELL' | null = null;
    let cisdLevel: number | null = null;
    let closedBelowCisd = false;
    let closedAboveCisd = false;

    const bearBreached =
      activeBearCisd && !activeBearCisd.triggered && bar.close < activeBearCisd.level;
    const bullBreached =
      activeBullCisd && !activeBullCisd.triggered && bar.close > activeBullCisd.level;

    if (activeBearCisd && !activeBearCisd.triggered) {
      segments[activeBearCisd.segmentIndex].endIndex = i;
      if (bearBreached) {
        activeBearCisd.triggered = true;
        if (currentTrend !== 'SELL') {
          currentTrend = 'SELL';
          segments[activeBearCisd.segmentIndex].triggeredIndex = i;
          segments[activeBearCisd.segmentIndex].triggeredDirection = 'SELL';
          segments[activeBearCisd.segmentIndex].endIndex = i;
          closedBelowCisd = true;
          cisdSignal = 'SELL';
          cisdLevel = activeBearCisd.level;
        }
      }
    }

    if (activeBullCisd && !activeBullCisd.triggered) {
      segments[activeBullCisd.segmentIndex].endIndex = i;
      if (bullBreached) {
        activeBullCisd.triggered = true;
        if (currentTrend !== 'BUY') {
          currentTrend = 'BUY';
          segments[activeBullCisd.segmentIndex].triggeredIndex = i;
          segments[activeBullCisd.segmentIndex].triggeredDirection = 'BUY';
          segments[activeBullCisd.segmentIndex].endIndex = i;
          closedAboveCisd = true;
          if (!cisdSignal || isBull) {
            cisdSignal = 'BUY';
            cisdLevel = activeBullCisd.level;
          }
        }
      }
    }

    bars.push({
      ...bar,
      index: i,
      cisdSignal,
      cisdLevel,
      closedBelowCisd,
      closedAboveCisd,
      activeBearCisdLevel:
        currentTrend !== 'SELL' && activeBearCisd && !activeBearCisd.triggered
          ? activeBearCisd.level
          : null,
      activeBullCisdLevel:
        currentTrend !== 'BUY' && activeBullCisd && !activeBullCisd.triggered
          ? activeBullCisd.level
          : null,
    });
  }

  let lastSignalInfo: LastCisdSignalInfo | null = null;
  for (let k = bars.length - 1; k >= 0; k--) {
    const b = bars[k];
    if (b.cisdSignal && b.cisdLevel !== null) {
      lastSignalInfo = {
        signal: b.cisdSignal,
        level: b.cisdLevel,
        price: b.close,
        timeLabel: b.timeLabel,
        timestampIso: b.timestampIso,
      };
      break;
    }
  }

  const latestBar = bars[bars.length - 1];
  return {
    bars,
    segments,
    latestBearCisdLevel: latestBar?.activeBearCisdLevel ?? null,
    latestBullCisdLevel: latestBar?.activeBullCisdLevel ?? null,
    currentTrend,
    lastSignalInfo,
  };
}

const YAHOO_CISD_PARAMS: Record<
  CisdTimeframe,
  {
    interval: string;
    range: string;
    bucketMinutes: number;
    xmBucketHours?: number;
    maxAgeMinutes: number;
    cacheMs: number;
  }
> = {
  H4: {
    interval: '1h',
    range: '180d',
    bucketMinutes: 240,
    xmBucketHours: 4,
    maxAgeMinutes: 300,
    cacheMs: 3000,
  },
  M30: { interval: '30m', range: '60d', bucketMinutes: 30, maxAgeMinutes: 60, cacheMs: 1500 },
};

function formatCisdTimeLabel(date: Date, timeframe: CisdTimeframe): string {
  if (timeframe === 'H4') {
    const parts = new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Bangkok',
    }).formatToParts(date);
    const day = parts.find((p) => p.type === 'day')?.value || '';
    const month = parts.find((p) => p.type === 'month')?.value || '';
    const hour = parts.find((p) => p.type === 'hour')?.value || '';
    const minute = parts.find((p) => p.type === 'minute')?.value || '';
    return `${day}/${month} ${hour}:${minute}`;
  }
  return formatTimeLabel(date);
}

function detectStochServer(
  rawBars: Array<{
    index: number;
    timeLabel: string;
    timestampIso: string;
    open: number;
    high: number;
    low: number;
    close: number;
  }>,
  initialSide: StochSide | null = null,
  signalMode: StochSignalMode = 'wpr_m30_pullback',
  m30BiasByBar?: M30CisdBias[],
  fixedM30Bias?: M30CisdBias
): {
  bars: StochM1Candle[];
  currentSide: StochSide | null;
  latestStochK: number | null;
  latestClosedStochK: number | null;
  lastSwitchInfo: LastStochSwitchInfo | null;
} {
  const res = detectStochOnBars(rawBars, {
    excludeLastBar: true,
    initialSide,
    signalMode,
    signalPeriod: signalMode === 'wpr_80_20_flip' ? 42 : 14,
    includeWpr42: signalMode === 'wpr_80_20_flip',
    m30BiasByBar,
    fixedM30Bias,
  });
  return {
    bars: res.bars,
    currentSide: res.currentSide,
    latestStochK: res.latestStochK,
    latestClosedStochK: res.latestClosedStochK,
    lastSwitchInfo: res.lastSwitchInfo,
  };
}

async function fetchYahooCisd(
  symbol: TradingSymbol,
  timeframe: CisdTimeframe = 'M30'
): Promise<M15MarketFeedResult> {
  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const tfCfg = YAHOO_CISD_PARAMS[timeframe];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    mapping.ticker
  )}?interval=${encodeURIComponent(tfCfg.interval)}&range=${encodeURIComponent(
    tfCfg.range
  )}&includePrePost=true`;

  const calibration =
    symbol === 'US100'
      ? await getLiveMarketCalibration()
      : { cashBasis: 0, qqqRatio: 0 };
  const { cashBasis, qqqRatio } = calibration;

  const [res, tailData] = await Promise.all([
    fetch(url, {
      headers: YAHOO_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    }),
    symbol === 'US100'
      ? fetchRealtimeTailData(qqqRatio)
      : Promise.resolve<RealtimeTailData>({ bars: [], liveMeta: null }),
  ]);

  if (!res.ok) {
    throw new Error(`Market feed ${timeframe} HTTP ${res.status}`);
  }

  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  const rawNqMetaPrice = Number(result?.meta?.regularMarketPrice);
  const rawNqMetaTime = Number(result?.meta?.regularMarketTime);
  const nqMetaPrice =
    Number.isFinite(rawNqMetaPrice) && rawNqMetaPrice > 0 ? rawNqMetaPrice - cashBasis : NaN;
  const nqMetaTimeSec =
    Number.isFinite(rawNqMetaTime) && rawNqMetaTime > 0 ? Math.floor(rawNqMetaTime) : 0;
  const timestamps: number[] = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0] || {};
  const opens: Array<number | null> = quote.open || [];
  const highs: Array<number | null> = quote.high || [];
  const lows: Array<number | null> = quote.low || [];
  const closes: Array<number | null> = quote.close || [];

  // Bucket ALL M15 (900s) timestamps cleanly onto XM MT5 server grid so Yahoo's
  // unaligned trailing regularMarketTime point folds into the currently forming bar instead of
  // shifting the forming bar to bars[n-2] and dropping newly closed candles to bars[n-3].
  const bucketSec = tfCfg.xmBucketHours
    ? tfCfg.xmBucketHours * 3600
    : tfCfg.bucketMinutes * 60;
  const buckets = new Map<
    number,
    {
      utcTs: number;
      xmTs: number;
      open: number;
      high: number;
      low: number;
      close: number;
    }
  >();

  let lastNqBucketXmTs = 0;
  let lastNqBucketUtcTs = 0;
  let lastNqRawTs = 0;

  for (let i = 0; i < timestamps.length; i++) {
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    const xmOffsetSec = getXmServerOffsetSeconds(timestamps[i]);
    const xmTs = timestamps[i] + xmOffsetSec;
    const bucketXmTs = Math.floor(xmTs / bucketSec) * bucketSec;
    const bucketUtcTs = bucketXmTs - xmOffsetSec;
    if (bucketXmTs > lastNqBucketXmTs) {
      lastNqBucketXmTs = bucketXmTs;
      lastNqBucketUtcTs = bucketUtcTs;
    }
    if (timestamps[i] > lastNqRawTs) {
      lastNqRawTs = timestamps[i];
    }
    const existing = buckets.get(bucketXmTs);
    if (!existing) {
      buckets.set(bucketXmTs, {
        utcTs: bucketUtcTs,
        xmTs: bucketXmTs,
        open: o - cashBasis,
        high: h - cashBasis,
        low: l - cashBasis,
        close: c - cashBasis,
      });
    } else {
      existing.high = Math.max(existing.high, h - cashBasis);
      existing.low = Math.min(existing.low, l - cashBasis);
      existing.close = c - cashBasis;
    }
  }

  // Stitch zero-delay 1m ^NDX (1:1 exact cash) and QQQ * ratio bars to eliminate Yahoo's
  // ~10-minute exchange delay on NQ=F CME futures so candle closes match MT5 immediately.
  if (tailData.bars.length > 0 && lastNqBucketXmTs > 0) {
    const nqLatestEffectiveTs = Math.max(lastNqRawTs, nqMetaTimeSec);
    const nqTailCutoffTs =
      nqLatestEffectiveTs >= lastNqBucketUtcTs && nqLatestEffectiveTs < lastNqBucketUtcTs + bucketSec
        ? nqLatestEffectiveTs
        : lastNqBucketUtcTs;

    for (const bar of tailData.bars) {
      const xmOffsetSec = getXmServerOffsetSeconds(bar.ts);
      const xmTs = bar.ts + xmOffsetSec;
      const bucketXmTs = Math.floor(xmTs / bucketSec) * bucketSec;
      if (bucketXmTs < lastNqBucketXmTs) continue;
      const bucketUtcTs = bucketXmTs - xmOffsetSec;
      const existing = buckets.get(bucketXmTs);
      if (!existing) {
        buckets.set(bucketXmTs, {
          utcTs: bucketUtcTs,
          xmTs: bucketXmTs,
          open: bar.o,
          high: bar.h,
          low: bar.l,
          close: bar.c,
        });
      } else {
        existing.high = Math.max(existing.high, bar.h);
        existing.low = Math.min(existing.low, bar.l);
        if (bucketXmTs > lastNqBucketXmTs || bar.ts + 60 >= nqTailCutoffTs || bar.isExact) {
          existing.close = bar.c;
        }
      }
    }
  }

  const sortedBuckets = [...buckets.values()].sort((a, b) => a.xmTs - b.xmTs);

  const chosenMetaPrice = tailData.liveMeta ? tailData.liveMeta.price : nqMetaPrice;
  const chosenMetaTimeSec = tailData.liveMeta ? tailData.liveMeta.timeSec : nqMetaTimeSec;

  if (sortedBuckets.length > 0 && Number.isFinite(chosenMetaPrice) && chosenMetaPrice > 0) {
    const lastBucket = sortedBuckets[sortedBuckets.length - 1];
    const nowSec = Math.floor(Date.now() / 1000);
    if (chosenMetaTimeSec > 0) {
      const metaXmOffsetSec = getXmServerOffsetSeconds(chosenMetaTimeSec);
      const metaXmTs = chosenMetaTimeSec + metaXmOffsetSec;
      const metaBucketXmTs = Math.floor(metaXmTs / bucketSec) * bucketSec;
      const metaBucketUtcTs = metaBucketXmTs - metaXmOffsetSec;
      const isLiveMeta = nowSec - chosenMetaTimeSec <= 180;

      if (metaBucketXmTs === lastBucket.xmTs && isLiveMeta) {
        lastBucket.close = chosenMetaPrice;
        lastBucket.high = Math.max(lastBucket.high, chosenMetaPrice);
        lastBucket.low = Math.min(lastBucket.low, chosenMetaPrice);
      } else if (metaBucketXmTs === lastBucket.xmTs + bucketSec && isLiveMeta) {
        // Candle boundary just rolled over; open the new forming bar cleanly so the
        // just-closed bar immediately sits at bars[n-2] for zero-delay CISD detection.
        sortedBuckets.push({
          utcTs: metaBucketUtcTs,
          xmTs: metaBucketXmTs,
          open: lastBucket.close,
          high: Math.max(lastBucket.close, chosenMetaPrice),
          low: Math.min(lastBucket.close, chosenMetaPrice),
          close: chosenMetaPrice,
        });
      }
    } else {
      const ageMin = (Date.now() - lastBucket.utcTs * 1000) / 60000;
      if (ageMin <= tfCfg.maxAgeMinutes) {
        lastBucket.close = chosenMetaPrice;
        lastBucket.high = Math.max(lastBucket.high, chosenMetaPrice);
        lastBucket.low = Math.min(lastBucket.low, chosenMetaPrice);
      }
    }
  }

  const cleaned = sortedBuckets.map((b, idx) => {
    const dt = new Date(b.utcTs * 1000);
    return {
      index: idx,
      timeLabel: formatCisdTimeLabel(dt, timeframe),
      timestampIso: dt.toISOString(),
      open: roundTo(b.open, mapping.digits),
      high: roundTo(b.high, mapping.digits),
      low: roundTo(b.low, mapping.digits),
      close: roundTo(b.close, mapping.digits),
    };
  });

  const recentSlice = cleaned.slice(-720).map((b, idx) => ({ ...b, index: idx }));
  if (recentSlice.length < 15) {
    throw new Error(`ข้อมูล ${timeframe} ไม่เพียงพอสำหรับตรวจจับระดับ CISD`);
  }

  const detected = detectCisdServer(recentSlice);
  const latestBarTs = new Date(
    detected.bars[detected.bars.length - 1].timestampIso
  ).getTime();
  const ageMinutes = (Date.now() - latestBarTs) / 60000;
  const marketState = ageMinutes <= tfCfg.maxAgeMinutes ? 'LIVE' : 'MARKET CLOSED';

  return {
    symbol,
    timeframe,
    source: `XM ${mapping.brokerLabel} ${timeframe}`,
    marketState,
    fetchedAt: new Date().toISOString(),
    bars: detected.bars,
    segments: detected.segments,
    latestBearCisdLevel: detected.latestBearCisdLevel,
    latestBullCisdLevel: detected.latestBullCisdLevel,
    currentTrend: detected.currentTrend,
    lastSignalInfo: detected.lastSignalInfo,
  };
}

interface StreamOhlcBar {
  tsSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const XM_BRIDGE_STALE_MS = 15000;

interface XmBridgeSymbolState {
  lastPushMs: number;
  broker: string;
  account: string;
  symbol: string;
  bid: number;
  ask: number;
  barsByTf: { M1: StreamOhlcBar[]; M5: StreamOhlcBar[]; M15: StreamOhlcBar[]; M30: StreamOhlcBar[] };
}

function resolveIncomingBridgeSymbol(rawSymbol: string): TradingSymbol {
  const upper = rawSymbol.trim().toUpperCase();
  if (upper.includes('BTC')) return 'BTCUSD';
  if (upper.includes('XAU') || upper.includes('GOLD')) return 'XAUUSD';
  return 'US100';
}

const xmBridgeBySymbol: Record<TradingSymbol, XmBridgeSymbolState> = {
  US100: {
    lastPushMs: 0,
    broker: 'XM Global MT5',
    account: '',
    symbol: 'US100Cash#',
    bid: 0,
    ask: 0,
    barsByTf: { M1: [], M5: [], M15: [], M30: [] },
  },
  BTCUSD: {
    lastPushMs: 0,
    broker: 'XM Global MT5',
    account: '',
    symbol: 'BTCUSD#',
    bid: 0,
    ask: 0,
    barsByTf: { M1: [], M5: [], M15: [], M30: [] },
  },
  XAUUSD: {
    lastPushMs: 0,
    broker: 'XM Global MT5',
    account: '',
    symbol: 'XAUUSD#',
    bid: 0,
    ask: 0,
    barsByTf: { M1: [], M5: [], M15: [], M30: [] },
  },
};

function isXmBridgeActive(symbol: TradingSymbol = 'US100'): boolean {
  const st = xmBridgeBySymbol[symbol];
  return (
    st.lastPushMs > 0 &&
    Date.now() - st.lastPushMs <= XM_BRIDGE_STALE_MS &&
    (st.barsByTf.M30.length >= 15 ||
      st.barsByTf.M15.length >= 15 ||
      st.barsByTf.M5.length >= 14 ||
      st.barsByTf.M1.length >= 20)
  );
}

function getXmBridgeStatusSnapshot(symbol: TradingSymbol = 'US100') {
  const st = xmBridgeBySymbol[symbol];
  const now = Date.now();
  const connected = isXmBridgeActive(symbol);
  const ageSeconds =
    st.lastPushMs > 0 ? Math.max(0, Math.round((now - st.lastPushMs) / 1000)) : null;
  return {
    connected,
    lastPushAt: st.lastPushMs > 0 ? new Date(st.lastPushMs).toISOString() : null,
    ageSeconds,
    broker: st.broker,
    account: st.account,
    symbol: st.symbol,
    bid: st.bid,
    ask: st.ask,
    hasM1: st.barsByTf.M1.length >= 20,
    hasM5: st.barsByTf.M5.length >= 14 || st.barsByTf.M1.length >= 70,
    hasM15: st.barsByTf.M15.length >= 15,
    hasM30: st.barsByTf.M30.length >= 15 || st.barsByTf.M15.length >= 30,
  };
}

function buildCisdFeedFromBars(params: {
  symbol: TradingSymbol;
  timeframe: CisdTimeframe;
  rawBars: StreamOhlcBar[];
  source: string;
  feedProvider: 'xm_bridge' | 'cfd_ws';
  brokerSymbol?: string;
  livePrice?: number;
  livePriceTsSec?: number;
}): M15MarketFeedResult | null {
  const { symbol, timeframe, rawBars, source, feedProvider, brokerSymbol, livePrice, livePriceTsSec } =
    params;
  if (rawBars.length < 15) return null;

  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const tfCfg = YAHOO_CISD_PARAMS[timeframe];
  const bucketSec = tfCfg.bucketMinutes * 60;

  const byBucket = new Map<number, StreamOhlcBar>();
  for (const b of rawBars) {
    if (
      !Number.isFinite(b.tsSec) ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }
    const xmOffsetSec = getXmServerOffsetSeconds(b.tsSec);
    const xmTs = b.tsSec + xmOffsetSec;
    const bucketXmTs = Math.floor(xmTs / bucketSec) * bucketSec;
    const bucketUtcTs = bucketXmTs - xmOffsetSec;
    const existing = byBucket.get(bucketUtcTs);
    if (!existing) {
      byBucket.set(bucketUtcTs, {
        tsSec: bucketUtcTs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
    }
  }

  const sorted = [...byBucket.values()].sort((a, b) => a.tsSec - b.tsSec);
  if (sorted.length < 15) return null;

  // Fold live tick price onto current forming candle or open the newly rolled candle on boundary
  if (livePrice && Number.isFinite(livePrice) && livePrice > 0) {
    const tickSec = livePriceTsSec && livePriceTsSec > 0 ? livePriceTsSec : Math.floor(Date.now() / 1000);
    const xmOffsetSec = getXmServerOffsetSeconds(tickSec);
    const tickXmTs = tickSec + xmOffsetSec;
    const tickBucketXmTs = Math.floor(tickXmTs / bucketSec) * bucketSec;
    const tickBucketUtcTs = tickBucketXmTs - xmOffsetSec;
    const lastBar = sorted[sorted.length - 1];
    const lastXmTs = lastBar.tsSec + getXmServerOffsetSeconds(lastBar.tsSec);
    const lastBucketXmTs = Math.floor(lastXmTs / bucketSec) * bucketSec;

    if (tickBucketXmTs === lastBucketXmTs) {
      lastBar.close = livePrice;
      lastBar.high = Math.max(lastBar.high, livePrice);
      lastBar.low = Math.min(lastBar.low, livePrice);
    } else if (tickBucketXmTs > lastBucketXmTs && tickBucketXmTs - lastBucketXmTs <= bucketSec * 2) {
      sorted.push({
        tsSec: tickBucketUtcTs,
        open: lastBar.close,
        high: Math.max(lastBar.close, livePrice),
        low: Math.min(lastBar.close, livePrice),
        close: livePrice,
      });
    }
  }

  const recentSlice = sorted.slice(-720).map((b, idx) => {
    const dt = new Date(b.tsSec * 1000);
    return {
      index: idx,
      timeLabel: formatCisdTimeLabel(dt, timeframe),
      timestampIso: dt.toISOString(),
      open: roundTo(b.open, mapping.digits),
      high: roundTo(b.high, mapping.digits),
      low: roundTo(b.low, mapping.digits),
      close: roundTo(b.close, mapping.digits),
    };
  });

  if (recentSlice.length < 15) return null;

  const detected = detectCisdServer(recentSlice);
  const latestBarTs = new Date(detected.bars[detected.bars.length - 1].timestampIso).getTime();
  const ageMinutes = (Date.now() - latestBarTs) / 60000;
  const marketState =
    feedProvider === 'xm_bridge' || ageMinutes <= tfCfg.maxAgeMinutes ? 'LIVE' : 'MARKET CLOSED';

  return {
    symbol,
    timeframe,
    source,
    feedProvider,
    brokerSymbol,
    xmBridgeConnected: isXmBridgeActive(symbol),
    cfdWsConnected: cfdStreamBySymbol[symbol].connected,
    marketState,
    fetchedAt: new Date().toISOString(),
    bars: detected.bars,
    segments: detected.segments,
    latestBearCisdLevel: detected.latestBearCisdLevel,
    latestBullCisdLevel: detected.latestBullCisdLevel,
    currentTrend: detected.currentTrend,
    lastSignalInfo: detected.lastSignalInfo,
  };
}

// Persistent Real-Time MT5 Forex CFD WebSocket Streams (per asset, zero Futures delay)
const CFD_BROKER_SYMBOLS_BY_SYMBOL: Record<TradingSymbol, readonly string[]> = {
  US100: ['PEPPERSTONE:NAS100', 'BLACKBULL:NAS100', 'FOREXCOM:NAS100'],
  BTCUSD: ['COINBASE:BTCUSD', 'BITSTAMP:BTCUSD', 'BINANCE:BTCUSDT', 'OANDA:BTCUSD'],
  XAUUSD: ['OANDA:XAUUSD', 'PEPPERSTONE:XAUUSD', 'FOREXCOM:XAUUSD', 'BLACKBULL:XAUUSD'],
};

interface CfdSymbolStreamState {
  connected: boolean;
  connectedAtMs: number;
  brokerIndex: number;
  activeBrokerSymbol: string;
  lastMessageMs: number;
  lastTickMs: number;
  lastLpTimeSec: number;
  lastPrice: number;
  lastBid: number;
  lastAsk: number;
  lastTickSec: number;
  barsM1: Map<number, StreamOhlcBar>;
  barsM5: Map<number, StreamOhlcBar>;
  barsM15: Map<number, StreamOhlcBar>;
  barsM30: Map<number, StreamOhlcBar>;
  barsH1: Map<number, StreamOhlcBar>;
  barsH4: Map<number, StreamOhlcBar>;
  ws: any;
  reconnectTimer: NodeJS.Timeout | null;
}

function createCfdStreamState(sym: TradingSymbol): CfdSymbolStreamState {
  return {
    connected: false,
    connectedAtMs: 0,
    brokerIndex: 0,
    activeBrokerSymbol: CFD_BROKER_SYMBOLS_BY_SYMBOL[sym][0],
    lastMessageMs: 0,
    lastTickMs: 0,
    lastLpTimeSec: 0,
    lastPrice: 0,
    lastBid: 0,
    lastAsk: 0,
    lastTickSec: 0,
    barsM1: new Map(),
    barsM5: new Map(),
    barsM15: new Map(),
    barsM30: new Map(),
    barsH1: new Map(),
    barsH4: new Map(),
    ws: null,
    reconnectTimer: null,
  };
}

const cfdStreamBySymbol: Record<TradingSymbol, CfdSymbolStreamState> = {
  US100: createCfdStreamState('US100'),
  BTCUSD: createCfdStreamState('BTCUSD'),
  XAUUSD: createCfdStreamState('XAUUSD'),
};

function packTvMessage(msg: string): string {
  return `~m~${msg.length}~m~${msg}`;
}

function sendTvPacket(ws: any, m: string, p: unknown[]) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(packTvMessage(JSON.stringify({ m, p })));
  } catch {
    // Ignore write failure while closing
  }
}

function applyTvSeriesUpdate(targetMap: Map<number, StreamOhlcBar>, items: any[]) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    const v = item?.v;
    if (!Array.isArray(v) || v.length < 5) continue;
    const tsSec = Math.floor(Number(v[0]));
    const open = Number(v[1]);
    const high = Number(v[2]);
    const low = Number(v[3]);
    const close = Number(v[4]);
    if (
      !Number.isFinite(tsSec) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }
    targetMap.set(tsSec, { tsSec, open, high, low, close });
  }
  if (targetMap.size > 1500) {
    const sortedKeys = [...targetMap.keys()].sort((a, b) => a - b);
    const removeCount = sortedKeys.length - 1350;
    for (let i = 0; i < removeCount; i++) {
      targetMap.delete(sortedKeys[i]);
    }
  }
}

function scheduleCfdReconnect(symbol: TradingSymbol, delayMs = 1500, advanceBroker = false) {
  const st = cfdStreamBySymbol[symbol];
  const brokerList = CFD_BROKER_SYMBOLS_BY_SYMBOL[symbol];
  if (st.reconnectTimer) {
    clearTimeout(st.reconnectTimer);
  }
  if (advanceBroker) {
    st.brokerIndex = (st.brokerIndex + 1) % brokerList.length;
  }
  st.reconnectTimer = setTimeout(() => {
    st.reconnectTimer = null;
    connectCfdWebSocket(symbol);
  }, delayMs);
}

function connectCfdWebSocket(symbol: TradingSymbol) {
  const NodeWebSocket = (globalThis as any).WebSocket;
  if (typeof NodeWebSocket !== 'function') return;

  const st = cfdStreamBySymbol[symbol];
  const brokerList = CFD_BROKER_SYMBOLS_BY_SYMBOL[symbol];

  if (st.ws) {
    try {
      st.ws.close();
    } catch {
      // Ignore cleanup error
    }
    st.ws = null;
  }

  const brokerSym = brokerList[st.brokerIndex] || brokerList[0];
  st.activeBrokerSymbol = brokerSym;
  st.connectedAtMs = 0;
  st.lastTickMs = 0;
  st.lastLpTimeSec = 0;
  st.lastTickSec = 0;
  st.lastPrice = 0;
  st.lastBid = 0;
  st.lastAsk = 0;
  st.barsM1.clear();
  st.barsM5.clear();
  st.barsM15.clear();
  st.barsM30.clear();
  st.barsH1.clear();
  st.barsH4.clear();

  let ws: any;
  try {
    ws = new NodeWebSocket('wss://data.tradingview.com/socket.io/websocket?from=chart%2F', {
      headers: {
        Origin: 'https://www.tradingview.com',
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
      },
    });
  } catch {
    scheduleCfdReconnect(symbol, 3000, true);
    return;
  }

  st.ws = ws;
  const suffix = Math.random().toString(36).slice(2, 8);
  const qs = `qs_${suffix}`;
  const cs1 = `cs1_${suffix}`;
  const cs5 = `cs5_${suffix}`;
  const cs15 = `cs15_${suffix}`;
  const cs30 = `cs30_${suffix}`;
  const cs60 = `cs60_${suffix}`;
  const cs240 = `cs240_${suffix}`;

  ws.onopen = () => {
    st.connected = true;
    st.connectedAtMs = Date.now();
    st.lastMessageMs = Date.now();
    sendTvPacket(ws, 'set_auth_token', ['unauthorized_user_token']);
    sendTvPacket(ws, 'quote_create_session', [qs]);
    sendTvPacket(ws, 'quote_add_symbols', [qs, brokerSym]);

    const resolvedSpec = `=${JSON.stringify({ symbol: brokerSym, adjustment: 'splits' })}`;
    sendTvPacket(ws, 'chart_create_session', [cs1, '']);
    sendTvPacket(ws, 'resolve_symbol', [cs1, 'sds_sym_1', resolvedSpec]);
    sendTvPacket(ws, 'create_series', [cs1, 'sds_1', 's1', 'sds_sym_1', '1', 1000, '']);

    sendTvPacket(ws, 'chart_create_session', [cs5, '']);
    sendTvPacket(ws, 'resolve_symbol', [cs5, 'sds_sym_5', resolvedSpec]);
    sendTvPacket(ws, 'create_series', [cs5, 'sds_5', 's1', 'sds_sym_5', '5', 800, '']);

    sendTvPacket(ws, 'chart_create_session', [cs15, '']);
    sendTvPacket(ws, 'resolve_symbol', [cs15, 'sds_sym_15', resolvedSpec]);
    sendTvPacket(ws, 'create_series', [cs15, 'sds_15', 's1', 'sds_sym_15', '15', 800, '']);

    sendTvPacket(ws, 'chart_create_session', [cs30, '']);
    sendTvPacket(ws, 'resolve_symbol', [cs30, 'sds_sym_30', resolvedSpec]);
    sendTvPacket(ws, 'create_series', [cs30, 'sds_30', 's1', 'sds_sym_30', '30', 800, '']);

    sendTvPacket(ws, 'chart_create_session', [cs60, '']);
    sendTvPacket(ws, 'resolve_symbol', [cs60, 'sds_sym_60', resolvedSpec]);
    sendTvPacket(ws, 'create_series', [cs60, 'sds_60', 's1', 'sds_sym_60', '60', 600, '']);

    sendTvPacket(ws, 'chart_create_session', [cs240, '']);
    sendTvPacket(ws, 'resolve_symbol', [cs240, 'sds_sym_240', resolvedSpec]);
    sendTvPacket(ws, 'create_series', [cs240, 'sds_240', 's1', 'sds_sym_240', '240', 600, '']);
  };

  ws.onmessage = (ev: any) => {
    const raw = String(ev?.data || '');
    st.lastMessageMs = Date.now();

    let pos = 0;
    while (pos < raw.length) {
      if (!raw.startsWith('~m~', pos)) break;
      const mEnd = raw.indexOf('~m~', pos + 3);
      if (mEnd < 0) break;
      const len = parseInt(raw.slice(pos + 3, mEnd), 10);
      if (!Number.isFinite(len) || len <= 0) break;
      const bodyStart = mEnd + 3;
      const body = raw.slice(bodyStart, bodyStart + len);
      pos = bodyStart + len;

      if (body.startsWith('~h~')) {
        try {
          ws.send(packTvMessage(body));
        } catch {
          // Ignore echo failure
        }
        continue;
      }

      try {
        const msg = JSON.parse(body) as { m?: string; p?: any[] };
        if (msg.m === 'qsd' && Array.isArray(msg.p) && msg.p[1]?.v) {
          const v = msg.p[1].v as { lp?: number; bid?: number; ask?: number; lp_time?: number };
          const nextBid = Number(v.bid);
          const nextAsk = Number(v.ask);
          const nextLp = Number(v.lp);
          if (Number.isFinite(nextBid) && nextBid > 0) st.lastBid = nextBid;
          if (Number.isFinite(nextAsk) && nextAsk > 0) st.lastAsk = nextAsk;
          const chosen =
            Number.isFinite(nextBid) && nextBid > 0
              ? nextBid
              : Number.isFinite(nextLp) && nextLp > 0
              ? nextLp
              : 0;
          if (chosen > 0) {
            const nowSec = Math.floor(Date.now() / 1000);
            const hasExplicitLpTime =
              Number.isFinite(Number(v.lp_time)) && Number(v.lp_time) > 0;
            const rawLpTime = hasExplicitLpTime ? Math.floor(Number(v.lp_time)) : 0;
            if (rawLpTime > 0) {
              st.lastLpTimeSec = rawLpTime;
            }
            const lpTimeIsFresh = rawLpTime > 0 && nowSec - rawLpTime <= 300;
            const deltaPacketIsLive =
              !hasExplicitLpTime &&
              (st.lastLpTimeSec === 0 || nowSec - st.lastLpTimeSec <= 300);
            st.lastPrice = chosen;
            if (lpTimeIsFresh || deltaPacketIsLive) {
              st.lastTickMs = Date.now();
              st.lastTickSec = lpTimeIsFresh ? Math.max(rawLpTime, nowSec) : nowSec;
            } else if (st.lastTickSec === 0 && rawLpTime > 0) {
              st.lastTickSec = rawLpTime;
            }
          }
        } else if ((msg.m === 'timescale_update' || msg.m === 'du') && Array.isArray(msg.p)) {
          const payload = msg.p[1] || {};
          if (payload.sds_1?.s) {
            applyTvSeriesUpdate(st.barsM1, payload.sds_1.s);
          }
          if (payload.sds_5?.s) {
            applyTvSeriesUpdate(st.barsM5, payload.sds_5.s);
          }
          if (payload.sds_15?.s) {
            applyTvSeriesUpdate(st.barsM15, payload.sds_15.s);
          }
          if (payload.sds_30?.s) {
            applyTvSeriesUpdate(st.barsM30, payload.sds_30.s);
          }
          if (payload.sds_60?.s) {
            applyTvSeriesUpdate(st.barsH1, payload.sds_60.s);
          }
          if (payload.sds_240?.s) {
            applyTvSeriesUpdate(st.barsH4, payload.sds_240.s);
          }
        } else if (msg.m === 'symbol_error' || msg.m === 'series_error') {
          scheduleCfdReconnect(symbol, 1500, true);
          return;
        }
      } catch {
        // Ignore non-JSON control payloads
      }
    }
  };

  ws.onerror = () => {
    st.connected = false;
  };

  ws.onclose = () => {
    st.connected = false;
    if (st.ws === ws) {
      st.ws = null;
      scheduleCfdReconnect(symbol, 2000, false);
    }
  };
}

for (const sym of ALL_SYMBOLS) {
  connectCfdWebSocket(sym);
}

setInterval(() => {
  const now = Date.now();
  const utcDay = new Date(now).getUTCDay();
  const isLikelyOpenTradFi = utcDay >= 1 && utcDay <= 5;
  for (const sym of ALL_SYMBOLS) {
    const st = cfdStreamBySymbol[sym];
    if (!st.connected) continue;
    const messageTimedOut = now - st.lastMessageMs > 30000;
    const btcFeedStale =
      sym === 'BTCUSD' &&
      st.connectedAtMs > 0 &&
      now - st.connectedAtMs > 15000 &&
      (st.lastTickMs === 0 || now - st.lastTickMs > 45000);
    const tradFiFeedStale =
      sym !== 'BTCUSD' &&
      isLikelyOpenTradFi &&
      st.connectedAtMs > 0 &&
      now - st.connectedAtMs > 120000 &&
      (st.lastTickMs === 0 || now - st.lastTickMs > 180000);
    if (messageTimedOut || btcFeedStale || tradFiFeedStale) {
      st.connected = false;
      scheduleCfdReconnect(sym, 1000, true);
    }
  }
}, 10000);

function getCfdStreamBars(symbol: TradingSymbol, timeframe: CisdTimeframe): StreamOhlcBar[] {
  const st = cfdStreamBySymbol[symbol];
  if (timeframe === 'H4') {
    return [...st.barsH4.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  if (st.barsM30.size >= 20) {
    return [...st.barsM30.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  return [...st.barsM15.values()].sort((a, b) => a.tsSec - b.tsSec);
}

function getCfdStreamM5Bars(symbol: TradingSymbol): StreamOhlcBar[] {
  const st = cfdStreamBySymbol[symbol];
  if (st.barsM5.size >= 42) {
    return [...st.barsM5.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  return [...st.barsM1.values()].sort((a, b) => a.tsSec - b.tsSec);
}

function getCfdStreamWprBars(symbol: TradingSymbol, timeframe: StochTimeframe): StreamOhlcBar[] {
  const st = cfdStreamBySymbol[symbol];
  if (timeframe === 'H4') {
    return [...st.barsH4.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  if (timeframe === 'H1') {
    if (st.barsH1.size >= 14) {
      return [...st.barsH1.values()].sort((a, b) => a.tsSec - b.tsSec);
    }
    return [...st.barsM30.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  if (timeframe === 'M30') {
    if (st.barsM30.size >= 14) {
      return [...st.barsM30.values()].sort((a, b) => a.tsSec - b.tsSec);
    }
    return [...st.barsM15.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  if (timeframe === 'M15') {
    if (st.barsM15.size >= 14) {
      return [...st.barsM15.values()].sort((a, b) => a.tsSec - b.tsSec);
    }
    return [...st.barsM5.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  if (timeframe === 'M1') {
    return [...st.barsM1.values()].sort((a, b) => a.tsSec - b.tsSec);
  }
  return getCfdStreamM5Bars(symbol);
}

async function getLiveCisdFeed(
  symbol: TradingSymbol,
  timeframe: CisdTimeframe = 'M30',
  forceFresh = false
): Promise<M15MarketFeedResult> {
  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const xmBridge = xmBridgeBySymbol[symbol];
  const cfdStream = cfdStreamBySymbol[symbol];

  // Priority 1: XM MT5 Live Bridge EA (100% matching XM broker M30/M15 bars & Bid price)
  if (timeframe === 'M30' && isXmBridgeActive(symbol)) {
    const rawBridgeBars =
      xmBridge.barsByTf.M30.length >= 15
        ? xmBridge.barsByTf.M30
        : xmBridge.barsByTf.M15;

    const bridgeFeed = buildCisdFeedFromBars({
      symbol,
      timeframe,
      rawBars: rawBridgeBars,
      source: `XM MT5 Live Bridge (${xmBridge.symbol})`,
      feedProvider: 'xm_bridge',
      brokerSymbol: xmBridge.symbol,
      livePrice: xmBridge.bid > 0 ? xmBridge.bid : undefined,
      livePriceTsSec: Math.floor(xmBridge.lastPushMs / 1000),
    });
    if (bridgeFeed) {
      return bridgeFeed;
    }
  }

  // Priority 2: Real-Time Forex/MT5 CFD WebSocket Stream (zero Futures delay)
  const cfdRawBars = getCfdStreamBars(symbol, timeframe);
  const latestCisdBarSec = cfdRawBars.length > 0 ? cfdRawBars[cfdRawBars.length - 1].tsSec : 0;
  const btcCisdCfdStale =
    symbol === 'BTCUSD' &&
    Math.floor(Date.now() / 1000) - latestCisdBarSec > 2400 &&
    Date.now() - cfdStream.lastTickMs > 60000;
  if (cfdRawBars.length >= 20 && !btcCisdCfdStale) {
    const cfdLivePrice = cfdStream.lastBid > 0 ? cfdStream.lastBid : cfdStream.lastPrice;
    const cfdFeed = buildCisdFeedFromBars({
      symbol,
      timeframe,
      rawBars: cfdRawBars,
      source: `MT5 Forex CFD · ${mapping.label} (${cfdStream.activeBrokerSymbol})`,
      feedProvider: 'cfd_ws',
      brokerSymbol: cfdStream.activeBrokerSymbol,
      livePrice:
        cfdLivePrice > 0 && Date.now() - cfdStream.lastTickMs <= 120000
          ? cfdLivePrice
          : undefined,
      livePriceTsSec: cfdStream.lastTickSec,
    });
    if (cfdFeed) {
      return cfdFeed;
    }
  }

  // Priority 3: Yahoo calibrated fallback
  const cacheKey = `${symbol}:${timeframe}`;
  const bucketMs = YAHOO_CISD_PARAMS[timeframe].bucketMinutes * 60 * 1000;
  const nowMs = Date.now();
  const cached = cisdFeedCache.get(cacheKey);
  if (
    !forceFresh &&
    cached &&
    cached.expiresAt > nowMs &&
    Math.floor(cached.fetchedAtMs / bucketMs) === Math.floor(nowMs / bucketMs)
  ) {
    return cached.data;
  }

  const data = await fetchYahooCisd(symbol, timeframe);
  const enriched: M15MarketFeedResult = {
    ...data,
    feedProvider: 'yahoo_fallback',
    xmBridgeConnected: isXmBridgeActive(symbol),
    cfdWsConnected: cfdStream.connected,
  };
  const fetchedAtMs = Date.now();
  cisdFeedCache.set(cacheKey, {
    expiresAt: fetchedAtMs + YAHOO_CISD_PARAMS[timeframe].cacheMs,
    fetchedAtMs,
    data: enriched,
  });
  return enriched;
}

async function getLiveM30Feed(symbol: TradingSymbol): Promise<M15MarketFeedResult> {
  return getLiveCisdFeed(symbol, 'M30');
}

function buildM30BiasByBar(
  recentSlice: Array<{ timestampIso: string }>,
  m30Feed: M15MarketFeedResult | null,
  barDurationMinutes = 5
): {
  m30BiasByBar: M30CisdBias[];
  m30CisdTrend: M30CisdBias;
  m30CisdLevel: number | null;
  m30CisdBarIso: string | null;
} {
  if (!m30Feed || m30Feed.bars.length === 0) {
    return {
      m30BiasByBar: recentSlice.map(() => null),
      m30CisdTrend: null,
      m30CisdLevel: null,
      m30CisdBarIso: null,
    };
  }

  let runningTrend: M30CisdBias = null;
  const timeline: Array<{ closeMs: number; trend: M30CisdBias }> = [];
  for (const cb of m30Feed.bars) {
    if (cb.cisdSignal) {
      runningTrend = cb.cisdSignal;
    }
    timeline.push({
      closeMs: new Date(cb.timestampIso).getTime() + 30 * 60000,
      trend: runningTrend,
    });
  }

  const m30BiasByBar: M30CisdBias[] = [];
  let ptr = 0;
  for (const b of recentSlice) {
    const barCloseMs = new Date(b.timestampIso).getTime() + barDurationMinutes * 60000;
    while (ptr + 1 < timeline.length && timeline[ptr + 1].closeMs <= barCloseMs) {
      ptr++;
    }
    if (timeline[ptr] && timeline[ptr].closeMs <= barCloseMs) {
      m30BiasByBar.push(timeline[ptr].trend);
    } else {
      m30BiasByBar.push(null);
    }
  }

  const currentTrend = m30Feed.currentTrend ?? runningTrend;
  return {
    m30BiasByBar,
    m30CisdTrend: currentTrend,
    m30CisdLevel:
      m30Feed.lastSignalInfo?.level ??
      (currentTrend === 'SELL' ? m30Feed.latestBearCisdLevel : m30Feed.latestBullCisdLevel) ??
      null,
    m30CisdBarIso: m30Feed.lastSignalInfo?.timestampIso ?? null,
  };
}

const YAHOO_STOCH_PARAMS: Record<
  StochTimeframe,
  { interval: string; range: string; bucketMinutes: number; maxAgeMinutes: number }
> = {
  H4: { interval: '1h', range: '180d', bucketMinutes: 240, maxAgeMinutes: 300 },
  H1: { interval: '1h', range: '60d', bucketMinutes: 60, maxAgeMinutes: 90 },
  M30: { interval: '30m', range: '60d', bucketMinutes: 30, maxAgeMinutes: 60 },
  M15: { interval: '15m', range: '14d', bucketMinutes: 15, maxAgeMinutes: 30 },
  M5: { interval: '5m', range: '5d', bucketMinutes: 5, maxAgeMinutes: 15 },
  M1: { interval: '1m', range: '2d', bucketMinutes: 1, maxAgeMinutes: 15 },
};

function formatStochTimeLabel(date: Date, timeframe: StochTimeframe): string {
  if (timeframe === 'H4' || timeframe === 'H1') {
    return formatCisdTimeLabel(date, 'H4');
  }
  return formatTimeLabel(date);
}

function buildStochM1FeedFromBars(params: {
  symbol: TradingSymbol;
  timeframe?: StochTimeframe;
  rawBars: StreamOhlcBar[];
  source: string;
  feedProvider: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  brokerSymbol?: string;
  livePrice?: number;
  livePriceTsSec?: number;
  m30Feed?: M15MarketFeedResult | null;
}): StochM1FeedResult | null {
  const {
    symbol,
    timeframe = 'M5',
    rawBars,
    source,
    feedProvider,
    brokerSymbol,
    livePrice,
    livePriceTsSec,
    m30Feed = null,
  } = params;
  if (rawBars.length < 14) return null;

  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const bucketMinutes = getStochBucketMinutes(timeframe);
  const bucketSec = bucketMinutes * 60;

  const byBucket = new Map<number, StreamOhlcBar>();
  for (const b of rawBars) {
    if (
      !Number.isFinite(b.tsSec) ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }
    const xmOffsetSec = getXmServerOffsetSeconds(b.tsSec);
    const xmTs = b.tsSec + xmOffsetSec;
    const bucketXmTs = Math.floor(xmTs / bucketSec) * bucketSec;
    const bucketUtcTs = bucketXmTs - xmOffsetSec;
    const existing = byBucket.get(bucketUtcTs);
    if (!existing) {
      byBucket.set(bucketUtcTs, {
        tsSec: bucketUtcTs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
    }
  }

  const sorted = [...byBucket.values()].sort((a, b) => a.tsSec - b.tsSec);
  if (sorted.length < 14) return null;

  if (livePrice && Number.isFinite(livePrice) && livePrice > 0) {
    const tickSec = livePriceTsSec && livePriceTsSec > 0 ? livePriceTsSec : Math.floor(Date.now() / 1000);
    const xmOffsetSec = getXmServerOffsetSeconds(tickSec);
    const tickXmTs = tickSec + xmOffsetSec;
    const tickBucketXmTs = Math.floor(tickXmTs / bucketSec) * bucketSec;
    const tickBucketUtcTs = tickBucketXmTs - xmOffsetSec;
    const lastBar = sorted[sorted.length - 1];
    const lastXmTs = lastBar.tsSec + getXmServerOffsetSeconds(lastBar.tsSec);
    const lastBucketXmTs = Math.floor(lastXmTs / bucketSec) * bucketSec;

    if (tickBucketXmTs === lastBucketXmTs) {
      lastBar.close = livePrice;
      lastBar.high = Math.max(lastBar.high, livePrice);
      lastBar.low = Math.min(lastBar.low, livePrice);
    } else if (tickBucketXmTs > lastBucketXmTs && tickBucketXmTs - lastBucketXmTs <= bucketSec * 2) {
      sorted.push({
        tsSec: tickBucketUtcTs,
        open: lastBar.close,
        high: Math.max(lastBar.close, livePrice),
        low: Math.min(lastBar.close, livePrice),
        close: livePrice,
      });
    }
  }

  const recentSlice = sorted.slice(-500).map((b, idx) => {
    const dt = new Date(b.tsSec * 1000);
    return {
      index: idx,
      timeLabel: formatStochTimeLabel(dt, timeframe),
      timestampIso: dt.toISOString(),
      open: roundTo(b.open, mapping.digits),
      high: roundTo(b.high, mapping.digits),
      low: roundTo(b.low, mapping.digits),
      close: roundTo(b.close, mapping.digits),
    };
  });

  if (recentSlice.length < 14) return null;

  const sigMode: StochSignalMode =
    timeframe === 'M5' ? 'wpr_80_20_flip' : 'wpr_50_cross';
  const m30Timeline = {
    m30BiasByBar: undefined,
    m30CisdTrend: null as M30CisdBias,
    m30CisdLevel: null as number | null,
    m30CisdBarIso: null as string | null,
  };

  const detected = detectStochServer(
    recentSlice,
    null,
    sigMode,
    m30Timeline.m30BiasByBar,
    m30Timeline.m30CisdTrend
  );
  const latestBarTs = new Date(detected.bars[detected.bars.length - 1].timestampIso).getTime();
  const ageMinutes = (Date.now() - latestBarTs) / 60000;
  const maxAgeMinutes = YAHOO_STOCH_PARAMS[timeframe].maxAgeMinutes;
  const marketState =
    feedProvider === 'xm_bridge' || ageMinutes <= maxAgeMinutes
      ? 'LIVE'
      : 'MARKET CLOSED';

  const symState = getOrCreateT01State(symbol);

  return {
    symbol,
    timeframe,
    source,
    feedProvider,
    brokerSymbol,
    xmBridgeConnected: isXmBridgeActive(symbol),
    cfdWsConnected: cfdStreamBySymbol[symbol].connected,
    marketState,
    fetchedAt: new Date().toISOString(),
    bars: detected.bars,
    currentSide: detected.currentSide,
    serverLastSide: timeframe === 'M5' ? symState.stochM1LastSide : null,
    serverLastAlertBarIso: timeframe === 'M5' ? symState.stochM1LastAlertBarIso : null,
    latestStochK: detected.latestStochK,
    latestClosedStochK: detected.latestClosedStochK,
    lastSwitchInfo: detected.lastSwitchInfo,
    m30CisdTrend: m30Timeline.m30CisdTrend,
    m30CisdLevel: m30Timeline.m30CisdLevel,
    m30CisdBarIso: m30Timeline.m30CisdBarIso,
    t01State: getT01StateSnapshot(symbol),
  };
}

async function fetchYahooStochM1(
  symbol: TradingSymbol,
  timeframe: StochTimeframe = 'M5',
  m30Feed: M15MarketFeedResult | null = null
): Promise<StochM1FeedResult> {
  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const tfCfg = YAHOO_STOCH_PARAMS[timeframe];
  const yahooInterval = tfCfg.interval;
  const yahooRange = tfCfg.range;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    mapping.ticker
  )}?interval=${yahooInterval}&range=${yahooRange}&includePrePost=true`;

  const calibration =
    symbol === 'US100'
      ? await getLiveMarketCalibration()
      : { cashBasis: 0, qqqRatio: 0 };
  const { cashBasis, qqqRatio } = calibration;

  const [res, tailData] = await Promise.all([
    fetch(url, {
      headers: YAHOO_HEADERS,
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    }),
    symbol === 'US100'
      ? fetchRealtimeTailData(qqqRatio)
      : Promise.resolve<RealtimeTailData>({ bars: [], liveMeta: null }),
  ]);

  if (!res.ok) {
    throw new Error(`Market feed ${timeframe} HTTP ${res.status}`);
  }

  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  const rawNqMetaPrice = Number(result?.meta?.regularMarketPrice);
  const rawNqMetaTime = Number(result?.meta?.regularMarketTime);
  const nqMetaPrice =
    Number.isFinite(rawNqMetaPrice) && rawNqMetaPrice > 0 ? rawNqMetaPrice - cashBasis : NaN;
  const nqMetaTimeSec =
    Number.isFinite(rawNqMetaTime) && rawNqMetaTime > 0 ? Math.floor(rawNqMetaTime) : 0;
  const timestamps: number[] = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0] || {};
  const opens: Array<number | null> = quote.open || [];
  const highs: Array<number | null> = quote.high || [];
  const lows: Array<number | null> = quote.low || [];
  const closes: Array<number | null> = quote.close || [];

  const bucketSec = tfCfg.bucketMinutes * 60;
  const buckets = new Map<
    number,
    { utcTs: number; xmTs: number; open: number; high: number; low: number; close: number }
  >();
  let lastNqBucketXmTs = 0;
  let lastNqBucketUtcTs = 0;
  let lastNqRawTs = 0;

  for (let i = 0; i < timestamps.length; i++) {
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    const xmOffsetSec = getXmServerOffsetSeconds(timestamps[i]);
    const xmTs = timestamps[i] + xmOffsetSec;
    const bucketXmTs = Math.floor(xmTs / bucketSec) * bucketSec;
    const bucketUtcTs = bucketXmTs - xmOffsetSec;
    if (bucketXmTs > lastNqBucketXmTs) {
      lastNqBucketXmTs = bucketXmTs;
      lastNqBucketUtcTs = bucketUtcTs;
    }
    if (timestamps[i] > lastNqRawTs) {
      lastNqRawTs = timestamps[i];
    }
    const existing = buckets.get(bucketXmTs);
    if (!existing) {
      buckets.set(bucketXmTs, {
        utcTs: bucketUtcTs,
        xmTs: bucketXmTs,
        open: o - cashBasis,
        high: h - cashBasis,
        low: l - cashBasis,
        close: c - cashBasis,
      });
    } else {
      existing.high = Math.max(existing.high, h - cashBasis);
      existing.low = Math.min(existing.low, l - cashBasis);
      existing.close = c - cashBasis;
    }
  }

  if (tailData.bars.length > 0 && lastNqBucketXmTs > 0) {
    const nqLatestEffectiveTs = Math.max(lastNqRawTs, nqMetaTimeSec);
    const nqTailCutoffTs =
      nqLatestEffectiveTs >= lastNqBucketUtcTs && nqLatestEffectiveTs < lastNqBucketUtcTs + bucketSec
        ? nqLatestEffectiveTs
        : lastNqBucketUtcTs;

    for (const bar of tailData.bars) {
      const xmOffsetSec = getXmServerOffsetSeconds(bar.ts);
      const xmTs = bar.ts + xmOffsetSec;
      const bucketXmTs = Math.floor(xmTs / bucketSec) * bucketSec;
      if (bucketXmTs < lastNqBucketXmTs) continue;
      const bucketUtcTs = bucketXmTs - xmOffsetSec;
      const existing = buckets.get(bucketXmTs);
      if (!existing) {
        buckets.set(bucketXmTs, {
          utcTs: bucketUtcTs,
          xmTs: bucketXmTs,
          open: bar.o,
          high: bar.h,
          low: bar.l,
          close: bar.c,
        });
      } else {
        existing.high = Math.max(existing.high, bar.h);
        existing.low = Math.min(existing.low, bar.l);
        if (bucketXmTs > lastNqBucketXmTs || bar.ts + 60 >= nqTailCutoffTs || bar.isExact) {
          existing.close = bar.c;
        }
      }
    }
  }

  const sorted: StreamOhlcBar[] = [...buckets.values()]
    .sort((a, b) => a.xmTs - b.xmTs)
    .map((b) => ({
      tsSec: b.utcTs,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    }));

  const livePrice = tailData.liveMeta
    ? tailData.liveMeta.price
    : Number.isFinite(nqMetaPrice) && nqMetaPrice > 0
    ? nqMetaPrice
    : undefined;
  const livePriceTsSec = tailData.liveMeta
    ? tailData.liveMeta.timeSec
    : nqMetaTimeSec > 0
    ? nqMetaTimeSec
    : undefined;

  const built = buildStochM1FeedFromBars({
    symbol,
    timeframe,
    rawBars: sorted,
    source: `XM ${mapping.brokerLabel} ${timeframe} Fallback`,
    feedProvider: 'yahoo_fallback',
    livePrice,
    livePriceTsSec,
    m30Feed,
  });

  if (!built) {
    throw new Error(`ข้อมูล ${timeframe} ไม่เพียงพอสำหรับคำนวณ Williams %R (14)`);
  }
  return built;
}

async function getLiveStochM1Feed(
  symbol: TradingSymbol,
  forceFresh = false,
  timeframe: StochTimeframe = 'M5'
): Promise<StochM1FeedResult> {
  const cacheKey = `${symbol}:${timeframe}`;
  const bucketMs = getStochBucketMinutes(timeframe) * 60 * 1000;
  const nowMs = Date.now();
  const cached = stochFeedCache.get(cacheKey);
  if (
    !forceFresh &&
    cached &&
    cached.expiresAt > nowMs &&
    Math.floor(cached.fetchedAtMs / bucketMs) === Math.floor(nowMs / bucketMs)
  ) {
    const symState = getOrCreateT01State(symbol);
    return {
      ...cached.data,
      serverLastSide: timeframe === 'M5' ? symState.stochM1LastSide : null,
      serverLastAlertBarIso: timeframe === 'M5' ? symState.stochM1LastAlertBarIso : null,
      t01State: getT01StateSnapshot(symbol),
    };
  }

  const flightKey = forceFresh ? `${cacheKey}:fresh` : cacheKey;
  const existingFlight = stochInFlight.get(flightKey);
  if (existingFlight) {
    const result = await existingFlight;
    const symState = getOrCreateT01State(symbol);
    return {
      ...result,
      serverLastSide: timeframe === 'M5' ? symState.stochM1LastSide : null,
      serverLastAlertBarIso: timeframe === 'M5' ? symState.stochM1LastAlertBarIso : null,
      t01State: getT01StateSnapshot(symbol),
    };
  }

  const runPromise = (async (): Promise<StochM1FeedResult> => {
    const mapping = YAHOO_SYMBOL_MAP[symbol];
    const xmBridge = xmBridgeBySymbol[symbol];
    const cfdStream = cfdStreamBySymbol[symbol];
    const m30Feed: M15MarketFeedResult | null = null;

    if (isXmBridgeActive(symbol)) {
      let rawBridgeBars: StreamOhlcBar[] = [];
      if (timeframe === 'M1') {
        rawBridgeBars = xmBridge.barsByTf.M1.length >= 14 ? xmBridge.barsByTf.M1 : [];
      } else if (timeframe === 'M5') {
        rawBridgeBars =
          xmBridge.barsByTf.M5.length >= 42
            ? xmBridge.barsByTf.M5
            : xmBridge.barsByTf.M1.length >= 210
            ? xmBridge.barsByTf.M1
            : [];
      } else if (timeframe === 'M15') {
        rawBridgeBars =
          xmBridge.barsByTf.M15.length >= 14
            ? xmBridge.barsByTf.M15
            : xmBridge.barsByTf.M5.length >= 42
            ? xmBridge.barsByTf.M5
            : [];
      } else if (timeframe === 'M30') {
        rawBridgeBars =
          xmBridge.barsByTf.M30.length >= 14
            ? xmBridge.barsByTf.M30
            : xmBridge.barsByTf.M15.length >= 28
            ? xmBridge.barsByTf.M15
            : [];
      } else if (timeframe === 'H1') {
        rawBridgeBars = xmBridge.barsByTf.M30.length >= 28 ? xmBridge.barsByTf.M30 : [];
      }

      if (rawBridgeBars.length > 0) {
        const bridgeFeed = buildStochM1FeedFromBars({
          symbol,
          timeframe,
          rawBars: rawBridgeBars,
          source: `XM MT5 Live Bridge (${xmBridge.symbol})`,
          feedProvider: 'xm_bridge',
          brokerSymbol: xmBridge.symbol,
          livePrice: xmBridge.bid > 0 ? xmBridge.bid : undefined,
          livePriceTsSec: Math.floor(xmBridge.lastPushMs / 1000),
          m30Feed,
        });
        if (bridgeFeed) {
          const ts = Date.now();
          stochFeedCache.set(cacheKey, { expiresAt: ts + 1200, fetchedAtMs: ts, data: bridgeFeed });
          return bridgeFeed;
        }
      }
    }

    const cfdBars = getCfdStreamWprBars(symbol, timeframe);
    const latestCfdBarSec = cfdBars.length > 0 ? cfdBars[cfdBars.length - 1].tsSec : 0;
    const cfdMaxAgeSec = YAHOO_STOCH_PARAMS[timeframe].maxAgeMinutes * 60;
    const btcCfdBarsStale =
      symbol === 'BTCUSD' &&
      Math.floor(Date.now() / 1000) - latestCfdBarSec > cfdMaxAgeSec &&
      Date.now() - cfdStream.lastTickMs > 60000;
    if (cfdBars.length >= 14 && !btcCfdBarsStale) {
      const cfdLivePrice = cfdStream.lastBid > 0 ? cfdStream.lastBid : cfdStream.lastPrice;
      const nowSec = Math.floor(Date.now() / 1000);
      const liveStreamFresh = cfdStream.connected && Date.now() - cfdStream.lastTickMs <= 20000;
      const cfdFeed = buildStochM1FeedFromBars({
        symbol,
        timeframe,
        rawBars: cfdBars,
        source: `MT5 Forex CFD · ${mapping.label} (${cfdStream.activeBrokerSymbol})`,
        feedProvider: 'cfd_ws',
        brokerSymbol: cfdStream.activeBrokerSymbol,
        livePrice:
          cfdLivePrice > 0 && Date.now() - cfdStream.lastTickMs <= 120000
            ? cfdLivePrice
            : undefined,
        livePriceTsSec: liveStreamFresh
          ? Math.max(cfdStream.lastTickSec, nowSec)
          : cfdStream.lastTickSec,
        m30Feed,
      });
      if (cfdFeed) {
        const ts = Date.now();
        stochFeedCache.set(cacheKey, { expiresAt: ts + 1200, fetchedAtMs: ts, data: cfdFeed });
        return cfdFeed;
      }
    }

    const data = await fetchYahooStochM1(symbol, timeframe, m30Feed);
    const fetchedAtMs = Date.now();
    stochFeedCache.set(cacheKey, {
      expiresAt: fetchedAtMs + 2500,
      fetchedAtMs,
      data,
    });
    return data;
  })().finally(() => {
    stochInFlight.delete(flightKey);
  });

  stochInFlight.set(flightKey, runPromise);
  return runPromise;
}

async function getLiveTick(symbol: TradingSymbol): Promise<MarketTickResult> {
  const mapping = YAHOO_SYMBOL_MAP[symbol];
  const xmBridge = xmBridgeBySymbol[symbol];
  const cfdStream = cfdStreamBySymbol[symbol];

  // Priority 1: XM MT5 Live Bridge tick
  if (isXmBridgeActive(symbol) && xmBridge.bid > 0) {
    return {
      symbol,
      price: roundTo(xmBridge.bid, mapping.digits),
      bid: roundTo(xmBridge.bid, mapping.digits),
      ask: xmBridge.ask > 0 ? roundTo(xmBridge.ask, mapping.digits) : undefined,
      source: `XM MT5 Live Bridge (${xmBridge.symbol})`,
      feedProvider: 'xm_bridge',
      xmBridgeConnected: true,
      cfdWsConnected: cfdStream.connected,
      marketState: 'LIVE',
      fetchedAt: new Date().toISOString(),
    };
  }

  // Priority 2: Real-Time Forex/MT5 CFD WebSocket tick
  const cfdPrice = cfdStream.lastBid > 0 ? cfdStream.lastBid : cfdStream.lastPrice;
  if (cfdPrice > 0 && Date.now() - cfdStream.lastTickMs <= 60000) {
    return {
      symbol,
      price: roundTo(cfdPrice, mapping.digits),
      bid: cfdStream.lastBid > 0 ? roundTo(cfdStream.lastBid, mapping.digits) : undefined,
      ask: cfdStream.lastAsk > 0 ? roundTo(cfdStream.lastAsk, mapping.digits) : undefined,
      source: `MT5 Forex CFD · ${mapping.label} (${cfdStream.activeBrokerSymbol})`,
      feedProvider: 'cfd_ws',
      xmBridgeConnected: isXmBridgeActive(symbol),
      cfdWsConnected: cfdStream.connected,
      marketState: 'LIVE',
      fetchedAt: new Date().toISOString(),
    };
  }

  const cached = tickCache.get(symbol);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  let cashBasis = 0;
  if (symbol === 'US100') {
    const cal = await getLiveMarketCalibration();
    cashBasis = cal.cashBasis;
    const tailData = await fetchRealtimeTailData(cal.qqqRatio);
    if (tailData.liveMeta) {
      const tickData: MarketTickResult = {
        symbol,
        price: roundTo(tailData.liveMeta.price, mapping.digits),
        source: `XM ${mapping.brokerLabel} Fallback`,
        feedProvider: 'yahoo_fallback',
        xmBridgeConnected: isXmBridgeActive(symbol),
        cfdWsConnected: cfdStream.connected,
        marketState: 'LIVE',
        fetchedAt: new Date().toISOString(),
      };
      tickCache.set(symbol, {
        expiresAt: Date.now() + 900,
        data: tickData,
      });
      return tickData;
    }
  }

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    mapping.ticker
  )}?interval=1m&range=1d&includePrePost=true`;

  const res = await fetch(url, {
    headers: YAHOO_HEADERS,
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    throw new Error(`Tick feed HTTP ${res.status}`);
  }

  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  const meta = result?.meta || {};
  const timestamps: number[] = result?.timestamp || [];
  const closes: Array<number | null> = result?.indicators?.quote?.[0]?.close || [];

  let lastBarClose: number | null = null;
  for (let i = closes.length - 1; i >= 0; i--) {
    if (closes[i] != null) {
      lastBarClose = Number(closes[i]);
      break;
    }
  }

  const rawPrice = Number(meta.regularMarketPrice ?? lastBarClose ?? 0) - cashBasis;
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    throw new Error('ไม่มีราคาล่าสุดจากตลาดจริง');
  }

  const latestTs = timestamps.length > 0 ? timestamps[timestamps.length - 1] * 1000 : Date.now();
  const ageMin = (Date.now() - latestTs) / 60000;
  const marketState = ageMin <= 20 ? 'LIVE' : 'MARKET CLOSED';

  const tickData: MarketTickResult = {
    symbol,
    price: roundTo(rawPrice, mapping.digits),
    source: `XM ${mapping.brokerLabel} Fallback`,
    feedProvider: 'yahoo_fallback',
    xmBridgeConnected: isXmBridgeActive(symbol),
    cfdWsConnected: cfdStream.connected,
    marketState,
    fetchedAt: new Date().toISOString(),
  };

  tickCache.set(symbol, {
    expiresAt: Date.now() + 900,
    data: tickData,
  });
  return tickData;
}

async function sendNtfyPush(topicOrUrl: string, title: string, body: string): Promise<boolean> {
  const trimmed = topicOrUrl.trim();
  if (!trimmed) return false;
  const endpoint =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://ntfy.sh/${encodeURIComponent(trimmed)}`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Title: title,
        Priority: 'high',
        Tags: 'chart_with_upwards_trend',
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function formatSignedAo(val: number): string {
  const fixed = val.toFixed(3);
  return val > 0 ? `+${fixed}` : fixed;
}

function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatTelegramSignalMessage(params: {
  symbol: string;
  timeframe: string;
  strategy?: 'AO' | 'CISD' | 'STOCH';
  signal: 'BUY' | 'SELL';
  aoPrev: number;
  aoCurr: number;
  price?: number;
  cisdLevel?: number | null;
  stochK?: number | null;
  t01Round?: number | null;
  mode: 'live' | 'sim';
  timestampIso?: string;
}): string {
  const badge = params.signal === 'BUY' ? '🟢 BUY' : '🔴 SELL';
  const modeLabel = params.mode === 'live' ? 'กราฟจริง' : 'แบบจำลอง';
  const timeDate = params.timestampIso ? new Date(params.timestampIso) : new Date();
  const timeText = timeDate.toLocaleTimeString('th-TH', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Bangkok',
  });

  if (params.strategy === 'STOCH') {
    const isSell = params.signal === 'SELL';
    const tf = (params.timeframe || 'M5').toUpperCase() === 'M15' ? 'M15' : 'M5';
    const wprPeriod = tf === 'M5' ? 42 : 14;
    const condShort = isSell ? 'ปิดสูง 80' : 'ปิดต่ำ 20';
    const header = isSell ? `🔴 ${tf} ${condShort}` : `🟢 ${tf} ${condShort}`;
    const conditionLine = isSell
      ? `เงื่อนไข (${tf}): WPR(${wprPeriod}) ปิดสูงกว่า 80 (-20)`
      : `เงื่อนไข (${tf}): WPR(${wprPeriod}) ปิดต่ำกว่า 20 (-80)`;
    const wprText =
      typeof params.stochK === 'number' && Number.isFinite(params.stochK)
        ? params.stochK.toFixed(2)
        : '-';
    const simTag = params.mode === 'sim' ? '[จำลอง] ' : '';

    return [
      `<b>${simTag}${header}  ·  ${escapeTelegramHtml(params.symbol)}</b>`,
      '──────────────',
      escapeTelegramHtml(conditionLine),
      `ค่า WPR(${wprPeriod}): ${escapeTelegramHtml(wprText)}`,
      `เวลาปิดแท่ง : ${escapeTelegramHtml(timeText)} น.`,
    ].join('\n');
  }

  if (params.strategy === 'CISD') {
    const condition =
      params.signal === 'SELL'
        ? 'ราคาปิดต่ำกว่าระดับ CISD'
        : 'ราคาปิดเหนือระดับ CISD';
    const priceText =
      typeof params.price === 'number' && Number.isFinite(params.price)
        ? params.price.toFixed(2)
        : '-';
    const cisdText =
      typeof params.cisdLevel === 'number' && Number.isFinite(params.cisdLevel)
        ? params.cisdLevel.toFixed(2)
        : '-';

    return [
      `<b>${badge} · CISD  |  ${escapeTelegramHtml(params.symbol)} (${escapeTelegramHtml(params.timeframe)})</b>`,
      '──────────────',
      `เงื่อนไข: ${condition}`,
      `ราคาปิดแท่ง: ${priceText}`,
      `ระดับ CISD: ${cisdText}`,
      `โหมด: ${modeLabel}`,
      `เวลาปิดแท่ง: ${timeText} น.`,
    ].join('\n');
  }

  const condition =
    params.signal === 'BUY'
      ? '⚡ AO ตัดเส้น 0 ขึ้น ทันที 🟢⬆️'
      : '⚡ AO ตัดเส้น 0 ลง ทันที 🔴⬇️';
  const priceLine =
    typeof params.price === 'number' && Number.isFinite(params.price) && params.price > 0
      ? `ราคาปัจจุบัน: ${params.price.toFixed(2)}`
      : null;

  return [
    `<b>${badge}  ·  ${escapeTelegramHtml(params.symbol)} (${escapeTelegramHtml(params.timeframe)})</b>`,
    '──────────────',
    `เงื่อนไข: ${condition}`,
    `ค่า AO: ${formatSignedAo(params.aoPrev)} → ${formatSignedAo(params.aoCurr)}`,
    ...(priceLine ? [priceLine] : []),
    `โหมด: ${modeLabel}`,
    `เวลา: ${timeText} น.`,
  ].join('\n');
}

function sanitizeTelegramToken(botToken: string): string {
  return botToken.trim().replace(/[^0-9A-Za-z:_-]/g, '');
}

function isValidTelegramBotTokenFormat(botToken: string): boolean {
  const clean = sanitizeTelegramToken(botToken);
  return /^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(clean);
}

async function fetchTelegramBotInfo(botToken: string): Promise<{
  ok: boolean;
  username?: string;
  botUrl?: string;
  error?: string;
}> {
  const cleanToken = sanitizeTelegramToken(botToken);
  if (!cleanToken) return { ok: false, error: 'กรุณากรอก Bot Token' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${cleanToken}/getMe`, {
      signal: AbortSignal.timeout(6000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { username?: string };
      description?: string;
    };
    if (!res.ok || !json.ok || !json.result?.username) {
      return {
        ok: false,
        error:
          res.status === 401
            ? 'Bot Token ไม่ถูกต้อง กรุณาตรวจสอบ Token จาก @BotFather'
            : json.description || `Telegram HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      username: json.result.username,
      botUrl: `https://t.me/${json.result.username}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'เชื่อมต่อ Telegram API ไม่สำเร็จ' };
  }
}

const recentTelegramSignalCache = new Map<string, number>();

async function sendTelegramPush(
  botToken: string,
  chatId: string,
  text: string,
  parseMode?: 'HTML',
  options?: { dedupeKey?: string; dedupeWindowMs?: number }
): Promise<{
  ok: boolean;
  deduplicated?: boolean;
  error?: string;
  botUrl?: string;
  botUsername?: string;
}> {
  const token = sanitizeTelegramToken(botToken);
  const chat = chatId.trim();
  if (!token || !chat) {
    return { ok: false, error: 'กรุณากรอก Bot Token และ Chat ID ของ Telegram' };
  }

  // Reject obvious bot username mistyped as personal Chat ID
  if (!/^-?\d+$/.test(chat) && !chat.startsWith('@')) {
    const info = await fetchTelegramBotInfo(token);
    return {
      ok: false,
      botUrl: info.botUrl,
      botUsername: info.username,
      error: `Chat ID "${chat}" ไม่ใช่ตัวเลขบัญชีผู้ใช้ (Chat ID ต้องเป็นตัวเลข เช่น 123456789) — กรุณาเปิดแชทบอทใน Telegram กด Start แล้วกดปุ่ม "ดึง Chat ID อัตโนมัติ"`,
    };
  }

  const dedupeWindowMs = options?.dedupeWindowMs ?? 0;
  let signalFingerprint: string | null = null;
  let bodyFingerprint: string | null = null;
  if (dedupeWindowMs > 0) {
    const textHash = crypto.createHash('sha256').update(text).digest('hex');
    const rawKey = options?.dedupeKey
      ? `${chat}|${options.dedupeKey}`
      : `${chat}|${textHash}`;
    const bodyKey = `${chat}|text|${textHash}`;
    const now = Date.now();
    for (const [k, exp] of recentTelegramSignalCache.entries()) {
      if (exp <= now) recentTelegramSignalCache.delete(k);
    }
    const existingExp = recentTelegramSignalCache.get(rawKey);
    const existingBodyExp = recentTelegramSignalCache.get(bodyKey);
    if ((existingExp && existingExp > now) || (existingBodyExp && existingBodyExp > now)) {
      return { ok: true, deduplicated: true };
    }
    signalFingerprint = rawKey;
    bodyFingerprint = bodyKey;
    // Reserve immediately before awaiting network fetch to block concurrent duplicate dispatches
    recentTelegramSignalCache.set(rawKey, now + dedupeWindowMs);
    recentTelegramSignalCache.set(bodyKey, now + Math.min(dedupeWindowMs, 60_000));
  }

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chat,
          text,
          ...(parseMode ? { parse_mode: parseMode } : {}),
        }),
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!res.ok) {
      if (signalFingerprint) {
        recentTelegramSignalCache.delete(signalFingerprint);
      }
      if (bodyFingerprint) {
        recentTelegramSignalCache.delete(bodyFingerprint);
      }
      const errBody = (await res.json().catch(() => ({}))) as { description?: string };
      const rawDesc = errBody.description || `Telegram HTTP ${res.status}`;
      const info = await fetchTelegramBotInfo(token);

      if (rawDesc.toLowerCase().includes('chat not found')) {
        return {
          ok: false,
          botUrl: info.botUrl,
          botUsername: info.username,
          error: `ไม่พบแชท (${chat}) — ต้องเข้าไปกดปุ่ม Start ในแชทบอทก่อน และตรวจสอบว่าเป็น Chat ID ตัวเลขที่ถูกต้อง`,
        };
      }
      if (rawDesc.toLowerCase().includes('blocked')) {
        return {
          ok: false,
          botUrl: info.botUrl,
          botUsername: info.username,
          error: 'บอทถูกบล็อกในแชทนี้ กรุณาปลดบล็อกและกด Start ในแชทบอทอีกครั้ง',
        };
      }
      if (res.status === 401) {
        return {
          ok: false,
          error: 'Bot Token ไม่ถูกต้อง กรุณาคัดลอก Token จาก @BotFather ใหม่อีกครั้ง',
        };
      }
      return {
        ok: false,
        botUrl: info.botUrl,
        botUsername: info.username,
        error: rawDesc,
      };
    }
    return { ok: true };
  } catch (err: any) {
    if (signalFingerprint) {
      recentTelegramSignalCache.delete(signalFingerprint);
    }
    if (bodyFingerprint) {
      recentTelegramSignalCache.delete(bodyFingerprint);
    }
    return { ok: false, error: err?.message || 'เชื่อมต่อ Telegram API ไม่สำเร็จ' };
  }
}

async function sendTelegramPhotoCard(
  botToken: string,
  chatId: string,
  cardParams: {
    symbol: string;
    strategy?: 'CISD' | 'STOCH';
    timeframe?: string;
    signal: 'BUY' | 'SELL';
    stochK: number | null;
    price?: number | null;
    cisdLevel?: number | null;
    m30CisdTrend?: 'BUY' | 'SELL' | null;
    timestampIso?: string;
    mode?: 'live' | 'sim';
    isTest?: boolean;
  },
  fallbackHtml: string,
  options?: { dedupeKey?: string; dedupeWindowMs?: number }
): Promise<{
  ok: boolean;
  deduplicated?: boolean;
  error?: string;
  botUrl?: string;
  botUsername?: string;
}> {
  const token = sanitizeTelegramToken(botToken);
  const chat = chatId.trim();
  if (!token || !chat) {
    return { ok: false, error: 'กรุณากรอก Bot Token และ Chat ID ของ Telegram' };
  }

  if (!/^-?\d+$/.test(chat) && !chat.startsWith('@')) {
    const info = await fetchTelegramBotInfo(token);
    return {
      ok: false,
      botUrl: info.botUrl,
      botUsername: info.username,
      error: `Chat ID "${chat}" ไม่ใช่ตัวเลขบัญชีผู้ใช้ (Chat ID ต้องเป็นตัวเลข เช่น 123456789) — กรุณาเปิดแชทบอทใน Telegram กด Start แล้วกดปุ่ม "ดึง Chat ID อัตโนมัติ"`,
    };
  }

  const dedupeWindowMs = options?.dedupeWindowMs ?? 0;
  let signalFingerprint: string | null = null;
  let bodyFingerprint: string | null = null;
  if (dedupeWindowMs > 0) {
    const textHash = crypto.createHash('sha256').update(fallbackHtml || JSON.stringify(cardParams)).digest('hex');
    const rawKey = options?.dedupeKey
      ? `${chat}|${options.dedupeKey}`
      : `${chat}|${textHash}`;
    const bodyKey = `${chat}|text|${textHash}`;
    const now = Date.now();
    for (const [k, exp] of recentTelegramSignalCache.entries()) {
      if (exp <= now) recentTelegramSignalCache.delete(k);
    }
    const existingExp = recentTelegramSignalCache.get(rawKey);
    const existingBodyExp = recentTelegramSignalCache.get(bodyKey);
    if ((existingExp && existingExp > now) || (existingBodyExp && existingBodyExp > now)) {
      return { ok: true, deduplicated: true };
    }
    signalFingerprint = rawKey;
    bodyFingerprint = bodyKey;
    recentTelegramSignalCache.set(rawKey, now + dedupeWindowMs);
    recentTelegramSignalCache.set(bodyKey, now + Math.min(dedupeWindowMs, 60_000));
  }

  try {
    const pngBuffer = renderSignalCardPng(cardParams);
    const timeDate = cardParams.timestampIso ? new Date(cardParams.timestampIso) : new Date();
    const timeText = Number.isNaN(timeDate.getTime())
      ? '--:--'
      : timeDate.toLocaleTimeString('th-TH', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          timeZone: 'Asia/Bangkok',
        });
    const prefix = cardParams.isTest ? '[ทดสอบ] ' : cardParams.mode === 'sim' ? '[จำลอง] ' : '';
    const badge = cardParams.signal === 'SELL' ? '🔴' : '🟢';
    let caption = '';
    if (cardParams.strategy === 'CISD') {
      const tfLabel = String(cardParams.timeframe || 'M30').toUpperCase();
      const priceTxt =
        typeof cardParams.price === 'number' && Number.isFinite(cardParams.price)
          ? cardParams.price.toFixed(2)
          : '-';
      const cisdTxt =
        typeof cardParams.cisdLevel === 'number' && Number.isFinite(cardParams.cisdLevel)
          ? cardParams.cisdLevel.toFixed(2)
          : '-';
      const condTxt =
        cardParams.signal === 'SELL' ? 'ปิดต่ำกว่าระดับ CISD' : 'ปิดเหนือระดับ CISD';
      caption = `${prefix}${badge} ${tfLabel} CISD ${cardParams.signal} · ${cardParams.symbol} | ${condTxt} | ปิด ${priceTxt} (CISD ${cisdTxt}) | ${timeText} น.`;
    } else {
      const tfLabel = String(cardParams.timeframe || 'M5').toUpperCase() === 'M15' ? 'M15' : 'M5';
      const condHeadline = cardParams.signal === 'SELL' ? 'ปิดสูง 80' : 'ปิดต่ำ 20';
      const wprTxt =
        typeof cardParams.stochK === 'number' && Number.isFinite(cardParams.stochK)
          ? cardParams.stochK.toFixed(2)
          : '-';
      caption = `${prefix}${badge} ${tfLabel} ${condHeadline} · ${cardParams.symbol} | ค่า ${wprTxt} | ${timeText} น.`;
    }
    const photoBytes = new Uint8Array(pngBuffer);

    let lastError = 'ส่งรูปแจ้งเตือนเข้า Telegram ไม่สำเร็จ';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const form = new FormData();
        form.append('chat_id', chat);
        form.append('caption', caption);
        form.append(
          'photo',
          new Blob([photoBytes], { type: 'image/png' }),
          `${cardParams.symbol}-signal.png`
        );

        const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(12000),
        });
        if (res.ok) {
          return { ok: true };
        }

        const errBody = (await res.json().catch(() => ({}))) as { description?: string };
        const rawDesc = errBody.description || `Telegram HTTP ${res.status}`;
        lastError = rawDesc;

        if (
          res.status === 401 ||
          rawDesc.toLowerCase().includes('chat not found') ||
          rawDesc.toLowerCase().includes('blocked')
        ) {
          if (signalFingerprint) recentTelegramSignalCache.delete(signalFingerprint);
          if (bodyFingerprint) recentTelegramSignalCache.delete(bodyFingerprint);
          const info = await fetchTelegramBotInfo(token);
          return {
            ok: false,
            botUrl: info.botUrl,
            botUsername: info.username,
            error:
              res.status === 401
                ? 'Bot Token ไม่ถูกต้อง กรุณาคัดลอก Token จาก @BotFather ใหม่อีกครั้ง'
                : rawDesc,
          };
        }

        if (res.status !== 429 && res.status < 500) {
          break;
        }
      } catch (err: any) {
        lastError = err?.message || 'เชื่อมต่อ Telegram sendPhoto ไม่สำเร็จ';
      }

      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }

    if (signalFingerprint) recentTelegramSignalCache.delete(signalFingerprint);
    if (bodyFingerprint) recentTelegramSignalCache.delete(bodyFingerprint);
    return { ok: false, error: lastError };
  } catch (err: any) {
    if (signalFingerprint) recentTelegramSignalCache.delete(signalFingerprint);
    if (bodyFingerprint) recentTelegramSignalCache.delete(bodyFingerprint);
    return { ok: false, error: err?.message || 'สร้างรูปการ์ดแจ้งเตือนไม่สำเร็จ' };
  }
}

async function broadcastWebPush(payload: {
  title: string;
  body: string;
  tag: string;
  url: string;
  icon?: string;
}): Promise<number> {
  if (persisted.subscriptions.length === 0) return 0;

  let delivered = 0;
  const deadEndpoints = new Set<string>();
  const jsonPayload = JSON.stringify(payload);

  await Promise.all(
    persisted.subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(sub as webpushTypes.PushSubscription, jsonPayload, {
          TTL: 3600,
          urgency: 'high',
          timeout: 8000,
        });
        delivered++;
      } catch (err: any) {
        const status = err?.statusCode;
        if (status === 404 || status === 410) {
          deadEndpoints.add(sub.endpoint);
        }
      }
    })
  );

  if (deadEndpoints.size > 0) {
    persisted.subscriptions = persisted.subscriptions.filter(
      (s) => !deadEndpoints.has(s.endpoint)
    );
    syncPersistence();
  }

  return delivered;
}

async function processPendingTelegramRetries() {
  if (pendingTelegramRetries.length === 0) return;
  const canSendTelegram =
    persisted.telegramSenderEnabled &&
    Boolean(persisted.telegramBotToken && persisted.telegramChatId);
  if (!canSendTelegram) {
    pendingTelegramRetries.length = 0;
    return;
  }
  const now = Date.now();
  for (let i = pendingTelegramRetries.length - 1; i >= 0; i--) {
    const item = pendingTelegramRetries[i];
    if (now < item.nextAttemptMs) continue;
    item.attempts += 1;
    const res = await sendTelegramPhotoCard(
      persisted.telegramBotToken,
      persisted.telegramChatId,
      {
        symbol: item.symbol,
        strategy: 'STOCH',
        timeframe: item.timeframe,
        signal: item.signal,
        stochK: item.wpr42,
        timestampIso: item.timestampIso,
        mode: 'live',
      },
      '',
      { dedupeKey: item.dedupeKey, dedupeWindowMs: 15 * 60 * 1000 }
    );
    const ev = persisted.events.find((e) => e.id === item.eventId);
    if (res.ok) {
      if (ev) {
        ev.deliveredToTelegram = true;
        delete ev.telegramError;
        syncPersistence();
      }
      pendingTelegramRetries.splice(i, 1);
    } else if (isPermanentTelegramError(res.error) || item.attempts >= 3) {
      if (ev && res.error) {
        ev.telegramError = res.error;
        syncPersistence();
      }
      pendingTelegramRetries.splice(i, 1);
    } else {
      item.nextAttemptMs = now + 15000 * item.attempts;
    }
  }
}

async function runBackgroundMonitorCycle() {
  if (!persisted.stochM1Enabled) {
    return;
  }
  // Recover automatically if a prior cycle ever stalled on a dead socket
  if (monitorRuntime.isRunningCycle) {
    if (monitorRuntime.cycleStartedMs > 0 && Date.now() - monitorRuntime.cycleStartedMs > 30000) {
      monitorRuntime.isRunningCycle = false;
    } else {
      return;
    }
  }
  const activeSymbols = sanitizeAlertSymbols(persisted.symbols);
  // Wait briefly on cold boot for real-time TradingView CFD streams so Yahoo futures fallback does not seed mismatched bars
  const waitingForColdStream = activeSymbols.some(
    (s) =>
      !isXmBridgeActive(s) &&
      cfdStreamBySymbol[s].barsM5.size < 45
  );
  if (waitingForColdStream && Date.now() - monitorRuntime.serverBootMs < 6000) {
    return;
  }
  monitorRuntime.isRunningCycle = true;
  monitorRuntime.cycleStartedMs = Date.now();
  monitorRuntime.lastCheckedMs = Date.now();
  monitorRuntime.lastCheckedAt = new Date().toISOString();

  const tf = 'M5' as const;
  const bucketMinutes = 5;
  const maxFeedRelMin = 25;
  const maxCloseAgeMin = 15.0;
  const SEED_VERSION = 'M5_WPR42_80_20_V15';

  try {
    await processPendingTelegramRetries();
    await Promise.all(
      activeSymbols.map(async (sym) => {
        const symState = getOrCreateT01State(sym);

        try {
          const stochFeed = await getLiveStochM1Feed(sym, false, tf);
          const stochBars = stochFeed.bars;
          if (stochBars.length < 45) return;

          const hadPriorSeed = symState.t01SeededHistoryForBiasIso === SEED_VERSION;
          if (!hadPriorSeed) {
            let replaySide: StochSide | null = null;
            let lastSeededIso: string | null = null;
            for (let i = 0; i < stochBars.length - 1; i++) {
              const b = stochBars[i];
              const wpr42 = b.wpr42 ?? null;
              if (wpr42 === null) continue;
              const bCloseMs = new Date(b.timestampIso).getTime() + bucketMinutes * 60000;
              if (
                i === stochBars.length - 2 &&
                bCloseMs >= monitorRuntime.serverBootMs - 60_000 &&
                Date.now() - bCloseMs <= maxCloseAgeMin * 60_000
              ) {
                continue;
              }
              lastSeededIso = b.timestampIso;
              const stepped = stepWpr8020FlipBar(replaySide, wpr42);
              replaySide = stepped.nextSide;
            }

            symState.stochM1LastSide = replaySide;
            if (lastSeededIso) symState.t01LastProcessedM1BarIso = lastSeededIso;
            symState.t01SeededHistoryForBiasIso = SEED_VERSION;
            syncPersistence();
          }

          const latestBarMs = new Date(
            stochBars[stochBars.length - 1].timestampIso
          ).getTime();
          const lastProcIsoInitial = symState.t01LastProcessedM1BarIso;
          const lastProcMsInitial = lastProcIsoInitial
            ? new Date(lastProcIsoInitial).getTime()
            : 0;

          // Replay all closed bars after the persisted cursor so brief restarts/sleep never drop a valid flip
          const closedBarsToScan = stochBars
            .slice(0, stochBars.length - 1)
            .filter((b) => new Date(b.timestampIso).getTime() > lastProcMsInitial);

          for (const closedBar of closedBarsToScan) {
            const closedWpr42 = closedBar?.wpr42 ?? null;
            if (!closedBar || closedWpr42 === null) continue;
            const barMs = new Date(closedBar.timestampIso).getTime();
            const barCloseMs = barMs + bucketMinutes * 60000;
            const feedRelMinutes = (latestBarMs - barMs) / 60000;
            const closeAgeMinutes = (Date.now() - barCloseMs) / 60000;
            if (closeAgeMinutes < -0.05) {
              continue;
            }

            const lastProcIso = symState.t01LastProcessedM1BarIso;
            const lastProcMs = lastProcIso ? new Date(lastProcIso).getTime() : 0;
            if (barMs <= lastProcMs) continue;

            // If this bar is older than the catch-up alert window, advance state silently without spamming stale alerts
            const isFreshEnoughToAlert =
              feedRelMinutes <= maxFeedRelMin &&
              closeAgeMinutes <= maxCloseAgeMin &&
              (hadPriorSeed || barCloseMs >= monitorRuntime.serverBootMs - 60_000);

            symState.t01LastProcessedM1BarIso = closedBar.timestampIso;

            const currentSide = symState.stochM1LastSide;
            const { nextSide, firedSignal } = stepWpr8020FlipBar(
              currentSide,
              closedWpr42
            );

            if (!firedSignal || !nextSide) {
              syncPersistence();
              continue;
            }

            // Strict same-side lock: update side immediately so same-side bars never alert again
            symState.stochM1LastSide = nextSide;

            if (!isFreshEnoughToAlert) {
              syncPersistence();
              continue;
            }

            const signal: 'BUY' | 'SELL' = firedSignal;
            const dedupeKey = getCanonicalLiveSignalKey(
              'STOCH',
              tf,
              sym,
              closedBar.timestampIso,
              signal
            );
            const eventId = `${tf}-WPR-${sym}-${closedBar.timestampIso}-${signal}`;
            const alreadyRecorded = persisted.events.some(
              (e) =>
                e.symbol === sym &&
                e.strategy === 'STOCH' &&
                (e.timeframe || 'M5').toUpperCase() === tf &&
                e.signal === signal &&
                e.id &&
                e.id.includes(closedBar.timestampIso)
            );
            const lastAlertBarIso = symState.stochM1LastAlertBarIso;

            if (
              closedBar.timestampIso === lastAlertBarIso ||
              monitorRuntime.dispatchedLiveSignalKeys.has(dedupeKey) ||
              persisted.dispatchedKeys.includes(dedupeKey) ||
              alreadyRecorded
            ) {
              syncPersistence();
              continue;
            }

            symState.stochM1LastAlertBarIso = closedBar.timestampIso;
            symState.t01LastAlertBarIso = closedBar.timestampIso;
            markLiveSignalDispatched(dedupeKey, false);
            syncPersistence();

            const dirMatch =
              persisted.stochM1Direction === 'both' ||
              (persisted.stochM1Direction === 'below50_only' && signal === 'SELL') ||
              (persisted.stochM1Direction === 'above50_only' && signal === 'BUY');
            if (!dirMatch) {
              continue;
            }

            const condShort = signal === 'SELL' ? 'ปิดสูง 80' : 'ปิดต่ำ 20';
            const title =
              signal === 'SELL'
                ? `🔴 ${tf} ${condShort} · ${sym}`
                : `🟢 ${tf} ${condShort} · ${sym}`;
            const body = `${sym} ${tf}: ${condShort} (WPR42 ${closedWpr42.toFixed(
              2
            )}) | ปิด ${closedBar.close.toFixed(2)}`;

            const canSendTelegram =
              persisted.telegramSenderEnabled &&
              Boolean(persisted.telegramBotToken && persisted.telegramChatId);

            const sendTelegramLogoCard = () =>
              sendTelegramPhotoCard(
                persisted.telegramBotToken,
                persisted.telegramChatId,
                {
                  symbol: sym,
                  strategy: 'STOCH',
                  timeframe: tf,
                  signal,
                  stochK: closedWpr42,
                  timestampIso: closedBar.timestampIso,
                  mode: 'live',
                },
                '',
                { dedupeKey, dedupeWindowMs: 15 * 60 * 1000 }
              );

            let deliveredWebPushCount = 0;
            let deliveredToNtfy = false;
            let tgRes: { ok: boolean; error?: string } = { ok: false, error: undefined };

            if (canSendTelegram && persisted.telegramMode === 'always') {
              const [pushCount, ntfyOk, photoRes] = await Promise.all([
                broadcastWebPush({
                  title,
                  body,
                  tag: `${tf.toLowerCase()}-wpr-${sym}-${closedBar.timestampIso}-${signal}`,
                  url: `/?tab=${tf.toLowerCase()}&symbol=${encodeURIComponent(sym)}`,
                  icon: `/api/assets/logo/${encodeURIComponent(sym)}.png`,
                }),
                persisted.ntfyTopic
                  ? sendNtfyPush(persisted.ntfyTopic, title, body)
                  : Promise.resolve(false),
                sendTelegramLogoCard(),
              ]);
              deliveredWebPushCount = pushCount;
              deliveredToNtfy = ntfyOk;
              tgRes = photoRes;
            } else {
              const [pushCount, ntfyOk] = await Promise.all([
                broadcastWebPush({
                  title,
                  body,
                  tag: `${tf.toLowerCase()}-wpr-${sym}-${closedBar.timestampIso}-${signal}`,
                  url: `/?tab=${tf.toLowerCase()}&symbol=${encodeURIComponent(sym)}`,
                  icon: `/api/assets/logo/${encodeURIComponent(sym)}.png`,
                }),
                persisted.ntfyTopic
                  ? sendNtfyPush(persisted.ntfyTopic, title, body)
                  : Promise.resolve(false),
              ]);
              deliveredWebPushCount = pushCount;
              deliveredToNtfy = ntfyOk;
              if (canSendTelegram && deliveredWebPushCount === 0) {
                tgRes = await sendTelegramLogoCard();
              }
            }

            persisted.events.unshift({
              id: eventId,
              timestamp: new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }),
              symbol: sym,
              timeframe: tf,
              strategy: 'STOCH',
              signal,
              aoPrev: 0,
              aoCurr: 0,
              stochK: closedWpr42,
              stochSide: nextSide,
              price: closedBar.close,
              deliveredToNtfy,
              deliveredToTelegram: tgRes.ok,
              deliveredWebPushCount,
              ...(tgRes.error ? { telegramError: tgRes.error } : {}),
            });
            if (canSendTelegram && !tgRes.ok && !isPermanentTelegramError(tgRes.error)) {
              pendingTelegramRetries.push({
                eventId,
                symbol: sym,
                timeframe: tf,
                signal,
                wpr42: closedWpr42,
                timestampIso: closedBar.timestampIso,
                dedupeKey,
                attempts: 1,
                nextAttemptMs: Date.now() + 15000,
              });
            }

            persisted.events = persisted.events.slice(0, 30);
            syncPersistence();
            scheduleGithubAutoSync('signal-event', 1000);
          }
        } catch {
          // Keep polling WPR on next cycle
        }
      })
    );
  } finally {
    monitorRuntime.isRunningCycle = false;
    monitorRuntime.cycleStartedMs = 0;
  }
}

setInterval(() => {
  void runBackgroundMonitorCycle();
}, 2000);

setTimeout(() => {
  void runBackgroundMonitorCycle();
}, 1200);

setTimeout(() => {
  try {
    renderAssetLogoPng('US100', 192);
    renderAssetLogoPng('XAUUSD', 192);
    renderSignalCardPng({
      symbol: 'US100',
      signal: 'BUY',
      stochK: -45,
      mode: 'live',
    });
  } catch {
    // Non-fatal warmup failure
  }
}, 200);

function generateXmLiveBridgeEaCode(ingestUrl: string): string {
  return `//+------------------------------------------------------------------+
//|                                       XM_MT5_LiveBridge_EA.mq5   |
//|   Real-Time XM US100Cash# / BTCUSD# / XAUUSD# -> 2-Sec Bridge    |
//+------------------------------------------------------------------+
// วิธีติดตั้งบน MetaTrader 5 (XM):
// 1. เปิด MT5 -> Tools -> Options -> Expert Advisors
// 2. ติ๊ก "Allow WebRequest for listed URL:" แล้วเพิ่ม URL นี้:
//    ${ingestUrl}
// 3. นำไฟล์นี้ไปวางใน MQL5\\Experts แล้วลากใส่กราฟ US100Cash#, BTCUSD# หรือ XAUUSD# (TF ใดก็ได้)
// 4. ระบบจะส่งแท่งเทียน M1, M5, M30 และราคา Bid/Ask จาก XM เข้าเว็บทุกๆ 2 วินาที
//+------------------------------------------------------------------+
#property copyright "CISD M30 + WPR M5"
#property version   "1.30"
#property strict

input string InpIngestUrl     = "${ingestUrl}";
input int    InpIntervalSec   = 2;
input int    InpBarsToSend    = 140;

int OnInit()
{
   EventSetTimer(MathMax(1, InpIntervalSec));
   PushMarketSnapshot();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTick()
{
   // Timer handles deterministic 2-second streaming cleanly without flooding
}

void OnTimer()
{
   PushMarketSnapshot();
}

string BuildRatesJson(ENUM_TIMEFRAMES tf, long serverOffsetSec, int count)
{
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = CopyRates(_Symbol, tf, 0, count, rates);
   if(copied <= 0) return "[]";

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   string out = "[";
   for(int i = 0; i < copied; i++)
   {
      if(i > 0) out += ",";
      long utcSec = (long)rates[i].time - serverOffsetSec;
      out += StringFormat(
         "{\\"time\\":%I64d,\\"open\\":%.*f,\\"high\\":%.*f,\\"low\\":%.*f,\\"close\\":%.*f}",
         utcSec,
         digits, rates[i].open,
         digits, rates[i].high,
         digits, rates[i].low,
         digits, rates[i].close
      );
   }
   out += "]";
   return out;
}

void PushMarketSnapshot()
{
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   if(bid <= 0) return;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   long serverOffsetSec = (long)(TimeCurrent() - TimeGMT());
   string broker = AccountInfoString(ACCOUNT_COMPANY);
   string m1Json  = BuildRatesJson(PERIOD_M1,  serverOffsetSec, InpBarsToSend);
   string m5Json  = BuildRatesJson(PERIOD_M5,  serverOffsetSec, InpBarsToSend);
   string m30Json = BuildRatesJson(PERIOD_M30, serverOffsetSec, InpBarsToSend);

   string payload = StringFormat(
      "{\\"broker\\":\\"%s\\",\\"symbol\\":\\"%s\\",\\"bid\\":%.*f,\\"ask\\":%.*f,\\"barsM1\\":%s,\\"barsM5\\":%s,\\"barsM30\\":%s}",
      broker,
      _Symbol,
      digits, bid,
      digits, ask,
      m1Json,
      m5Json,
      m30Json
   );

   char data[];
   char result[];
   string headers = "Content-Type: application/json\\r\\n";
   string resHeaders = "";
   StringToCharArray(payload, data, 0, StringLen(payload), CP_UTF8);
   ResetLastError();
   WebRequest("POST", InpIngestUrl, headers, 1500, data, result, resHeaders);
}
//+------------------------------------------------------------------+
`;
}

function parseBridgeBarsInput(rawList: unknown, serverOffsetSec = 0): StreamOhlcBar[] {
  if (!Array.isArray(rawList)) return [];
  const parsed: StreamOhlcBar[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    let tsSec = Number(rec.time ?? rec.tsSec ?? rec.timestamp);
    if (!Number.isFinite(tsSec) && typeof rec.timestampIso === 'string') {
      tsSec = Math.floor(new Date(rec.timestampIso).getTime() / 1000);
    }
    if (tsSec > 1e12) tsSec = Math.floor(tsSec / 1000);
    tsSec = Math.floor(tsSec - serverOffsetSec);
    const open = Number(rec.open);
    const high = Number(rec.high);
    const low = Number(rec.low);
    const close = Number(rec.close);
    if (
      !Number.isFinite(tsSec) ||
      tsSec <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }
    parsed.push({ tsSec, open, high, low, close });
  }
  return parsed.sort((a, b) => a.tsSec - b.tsSec);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', (req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(acceptEnc)) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      try {
        const jsonStr = JSON.stringify(body);
        if (jsonStr.length >= 1024) {
          const gz = zlib.gzipSync(jsonStr, { level: 6 });
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(gz.length));
          return res.send(gz);
        }
      } catch {
        // Fallback to standard JSON response if compression fails
      }
      return origJson(body);
    }) as typeof res.json;
    next();
  });

  app.get('/api/mt5/bridge-status', (req, res) => {
    const rawSym = String(req.query.symbol || 'US100').toUpperCase();
    const sym: TradingSymbol = rawSym in YAHOO_SYMBOL_MAP ? (rawSym as TradingSymbol) : 'US100';
    const cfd = cfdStreamBySymbol[sym];
    res.json({
      ...getXmBridgeStatusSnapshot(sym),
      cfdStream: {
        connected: cfd.connected,
        brokerSymbol: cfd.activeBrokerSymbol,
        lastTickAt: cfd.lastTickMs > 0 ? new Date(cfd.lastTickMs).toISOString() : null,
        lastPrice: cfd.lastPrice,
      },
      bySymbol: {
        US100: {
          ...getXmBridgeStatusSnapshot('US100'),
          cfdConnected: cfdStreamBySymbol.US100.connected,
          cfdBrokerSymbol: cfdStreamBySymbol.US100.activeBrokerSymbol,
        },
        BTCUSD: {
          ...getXmBridgeStatusSnapshot('BTCUSD'),
          cfdConnected: cfdStreamBySymbol.BTCUSD.connected,
          cfdBrokerSymbol: cfdStreamBySymbol.BTCUSD.activeBrokerSymbol,
        },
        XAUUSD: {
          ...getXmBridgeStatusSnapshot('XAUUSD'),
          cfdConnected: cfdStreamBySymbol.XAUUSD.connected,
          cfdBrokerSymbol: cfdStreamBySymbol.XAUUSD.activeBrokerSymbol,
        },
      },
    });
  });

  app.get('/api/mt5/bridge-ea', (req, res) => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000')
      .split(',')[0]
      .trim();
    const ingestUrl = `${proto}://${host}/api/mt5/ingest`;
    const code = generateXmLiveBridgeEaCode(ingestUrl);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="XM_MT5_LiveBridge_EA.mq5"');
    res.send(code);
  });

  app.post('/api/mt5/ingest', (req, res) => {
    const body = req.body || {};
    const bid = Number(body.bid ?? body.price ?? 0);
    const ask = Number(body.ask ?? 0);
    const serverOffsetSec = Number.isFinite(Number(body.serverOffsetSec))
      ? Number(body.serverOffsetSec)
      : 0;
    const parsedM1 = parseBridgeBarsInput(
      body.barsM1 ?? (String(body.timeframe || '').toUpperCase() === 'M1' ? body.bars : undefined),
      serverOffsetSec
    );
    const parsedM5 = parseBridgeBarsInput(
      body.barsM5 ?? (String(body.timeframe || '').toUpperCase() === 'M5' ? body.bars : undefined),
      serverOffsetSec
    );
    const parsedM15 = parseBridgeBarsInput(
      body.barsM15 ?? (String(body.timeframe || '').toUpperCase() === 'M15' ? body.bars : undefined),
      serverOffsetSec
    );
    const parsedM30 = parseBridgeBarsInput(
      body.barsM30 ?? (String(body.timeframe || '').toUpperCase() === 'M30' ? body.bars : undefined),
      serverOffsetSec
    );

    if (
      (!Number.isFinite(bid) || bid <= 0) &&
      parsedM30.length === 0 &&
      parsedM15.length === 0 &&
      parsedM5.length === 0 &&
      parsedM1.length === 0
    ) {
      res.status(400).json({ error: 'กรุณาส่งข้อมูลราคา bid หรือแท่งเทียนจาก MT5' });
      return;
    }

    const rawBridgeSym = typeof body.symbol === 'string' && body.symbol.trim() ? body.symbol.trim() : 'US100Cash#';
    const targetSym = resolveIncomingBridgeSymbol(rawBridgeSym);
    const xmBridge = xmBridgeBySymbol[targetSym];

    xmBridge.lastPushMs = Date.now();
    if (typeof body.broker === 'string' && body.broker.trim()) {
      xmBridge.broker = body.broker.trim();
    }
    if (typeof body.account === 'string' && body.account.trim()) {
      xmBridge.account = body.account.trim();
    }
    xmBridge.symbol = rawBridgeSym;
    if (Number.isFinite(bid) && bid > 0) xmBridge.bid = bid;
    if (Number.isFinite(ask) && ask > 0) xmBridge.ask = ask;
    if (parsedM1.length >= 20) xmBridge.barsByTf.M1 = parsedM1.slice(-300);
    if (parsedM5.length >= 14) xmBridge.barsByTf.M5 = parsedM5.slice(-300);
    if (parsedM15.length >= 15) xmBridge.barsByTf.M15 = parsedM15.slice(-240);
    if (parsedM30.length >= 15) xmBridge.barsByTf.M30 = parsedM30.slice(-240);

    cisdFeedCache.clear();
    stochFeedCache.clear();
    tickCache.delete(targetSym);

    if (persisted.stochM1Enabled || persisted.m15WprEnabled) {
      void runBackgroundMonitorCycle();
    }

    res.json({
      ok: true,
      connected: true,
      mappedSymbol: targetSym,
      symbol: xmBridge.symbol,
      bid: xmBridge.bid,
      m1Bars: xmBridge.barsByTf.M1.length,
      m5Bars: xmBridge.barsByTf.M5.length,
      m15Bars: xmBridge.barsByTf.M15.length,
      m30Bars: xmBridge.barsByTf.M30.length,
    });
  });

  app.get('/api/health', async (_req, res) => {
    if (
      (persisted.stochM1Enabled || persisted.m15WprEnabled) &&
      Date.now() - monitorRuntime.lastCheckedMs > 10000
    ) {
      void runBackgroundMonitorCycle();
    }
    res.json({
      ok: true,
      monitorEnabled: persisted.stochM1Enabled || persisted.m15WprEnabled,
      stochM1Enabled: persisted.stochM1Enabled,
      m15WprEnabled: persisted.m15WprEnabled,
      m1AlertEnabled: false,
      m30CisdEnabled: false,
      m15Enabled: persisted.m15Enabled,
      symbols: persisted.symbols,
      subscribersCount: persisted.subscriptions.length,
      telegramSenderEnabled: persisted.telegramSenderEnabled,
      telegramReady: Boolean(
        persisted.telegramSenderEnabled &&
          isValidTelegramBotTokenFormat(persisted.telegramBotToken) &&
          persisted.telegramChatId
      ),
      lastCheckedAt: monitorRuntime.lastCheckedAt,
      xmBridgeConnected: ALL_SYMBOLS.some((s) => isXmBridgeActive(s)),
      cfdWsConnected: ALL_SYMBOLS.some((s) => cfdStreamBySymbol[s].connected),
    });
  });

  app.get('/api/market/tick', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    try {
      const data = await getLiveTick(rawSymbol as TradingSymbol);
      res.json(data);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || 'ไม่สามารถดึงราคาเรียลไทม์ได้ในขณะนี้',
      });
    }
  });

  app.get('/api/market/m5', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    try {
      const data = await getLiveAoFeed(rawSymbol as TradingSymbol, 'M5');
      res.json(data);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || 'ไม่สามารถดึงข้อมูลกราฟจริงได้ในขณะนี้',
      });
    }
  });

  app.get('/api/market/ao', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    const rawTf = String(req.query.tf || 'M5').toUpperCase() as AoTimeframe;
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    if (!AO_TIMEFRAME_ORDER.includes(rawTf)) {
      res.status(400).json({ error: 'AO รองรับเฉพาะ Timeframe M5 เท่านั้น' });
      return;
    }
    try {
      const data = await getLiveAoFeed(rawSymbol as TradingSymbol, rawTf);
      res.json(data);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || `ไม่สามารถดึงข้อมูลกราฟ AO ${rawTf} ได้ในขณะนี้`,
      });
    }
  });

  app.get('/api/market/m30', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    try {
      const data = await getLiveCisdFeed(rawSymbol as TradingSymbol, 'M30');
      res.json(data);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || 'ไม่สามารถดึงข้อมูลกราฟ M30 ได้ในขณะนี้',
      });
    }
  });

  app.get('/api/market/stoch', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    const rawTf = String(req.query.tf || 'M5').toUpperCase() as StochTimeframe;
    const forceFresh = req.query.fresh === '1';
    const rawBarsLimit = Number(req.query.bars);
    const barsLimit =
      Number.isFinite(rawBarsLimit) && rawBarsLimit > 0
        ? Math.max(100, Math.min(500, Math.floor(rawBarsLimit)))
        : 500;
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    if (!STOCH_CHART_TIMEFRAMES.includes(rawTf)) {
      res.status(400).json({ error: 'รองรับเฉพาะ Timeframe H4, H1, M30, M15, M5 และ M1' });
      return;
    }
    try {
      const data = await getLiveStochM1Feed(
        rawSymbol as TradingSymbol,
        forceFresh,
        rawTf
      );
      if (barsLimit < data.bars.length) {
        res.json({
          ...data,
          bars: data.bars.slice(-barsLimit),
        });
        return;
      }
      res.json(data);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || `ไม่สามารถดึงข้อมูลกราฟ WPR(14) ${rawTf} ได้ในขณะนี้`,
      });
    }
  });

  app.get('/api/market/cisd', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    const rawTf = String(req.query.tf || 'M30').toUpperCase() as CisdTimeframe;
    const forceFresh = req.query.fresh === '1';
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    if (!CISD_CHART_TIMEFRAMES.includes(rawTf)) {
      res.status(400).json({ error: 'รองรับเฉพาะ Timeframe H4 และ M30 สำหรับระบบ CISD' });
      return;
    }
    try {
      const data = await getLiveCisdFeed(rawSymbol as TradingSymbol, rawTf, forceFresh);
      res.json(data);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || `ไม่สามารถดึงข้อมูลกราฟ ${rawTf} ได้ในขณะนี้`,
      });
    }
  });

  app.get('/api/market/wpr-status', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    const sym = rawSymbol as TradingSymbol;
    const alertsAllowedForSymbol =
      ALLOWED_ALERT_SYMBOLS.includes(sym) &&
      sanitizeAlertSymbols(persisted.symbols).includes(sym);

    const timeframes = await Promise.all(
      STOCH_CHART_TIMEFRAMES.map(async (tf) => {
        try {
          const feed = await getLiveStochM1Feed(sym, false, tf);
          const bars = feed.bars;
          const latestBar = bars[bars.length - 1];
          const closedBar = bars.length >= 2 ? bars[bars.length - 2] : latestBar;

          let status: 'UP' | 'DOWN' | 'NEUTRAL' = 'NEUTRAL';
          const startIdx = bars.length >= 2 ? bars.length - 2 : 0;
          for (let i = startIdx; i >= 0; i--) {
            const b = bars[i];
            if (typeof b.ma20 !== 'number' || !Number.isFinite(b.ma20)) continue;
            if (b.close > b.ma20) {
              status = 'UP';
              break;
            }
            if (b.close < b.ma20) {
              status = 'DOWN';
              break;
            }
          }

          const isAlertTf = tf === 'M5';
          const alertsEnabled =
            alertsAllowedForSymbol &&
            isAlertTf &&
            persisted.stochM1Enabled;

          return {
            timeframe: tf,
            ok: true,
            status,
            currentPrice: latestBar?.close ?? closedBar?.close ?? 0,
            closedClose: closedBar?.close ?? null,
            ma20: closedBar?.ma20 ?? latestBar?.ma20 ?? null,
            wpr14: latestBar?.stochK ?? feed.latestStochK ?? null,
            closedWpr14: closedBar?.stochK ?? feed.latestClosedStochK ?? null,
            wpr42: latestBar?.wpr42 ?? null,
            closedWpr42: closedBar?.wpr42 ?? null,
            wprSide: isAlertTf ? feed.serverLastSide ?? feed.currentSide : feed.currentSide,
            lastSwitchInfo: isAlertTf ? feed.lastSwitchInfo : null,
            alertsEnabled,
            marketState: feed.marketState,
            feedProvider: feed.feedProvider,
            fetchedAt: feed.fetchedAt,
          };
        } catch (err: any) {
          return {
            timeframe: tf,
            ok: false,
            status: 'NEUTRAL' as const,
            currentPrice: 0,
            closedClose: null,
            ma20: null,
            wpr14: null,
            closedWpr14: null,
            wprSide: null,
            lastSwitchInfo: null,
            alertsEnabled: false,
            marketState: 'UNAVAILABLE',
            fetchedAt: new Date().toISOString(),
            error: err?.message || `โหลด ${tf} ไม่สำเร็จ`,
          };
        }
      })
    );

    res.json({
      symbol: sym,
      alertsAllowedForSymbol,
      timeframes,
      fetchedAt: new Date().toISOString(),
    });
  });

  app.get('/api/market/cisd-status', async (req, res) => {
    const rawSymbol = String(req.query.symbol || 'US100').toUpperCase();
    if (!(rawSymbol in YAHOO_SYMBOL_MAP)) {
      res.status(400).json({ error: 'ไม่รองรับสินทรัพย์นี้' });
      return;
    }
    const sym = rawSymbol as TradingSymbol;
    const statuses = await Promise.all(
      CISD_CHART_TIMEFRAMES.map(async (tf) => {
        try {
          const feed = await getLiveCisdFeed(sym, tf);
          const latestBar = feed.bars[feed.bars.length - 1];
          const closedBar = feed.bars[feed.bars.length - 2];
          const prevClosed = feed.bars[feed.bars.length - 3];
          const currentPrice = latestBar?.close ?? closedBar?.close ?? 0;
          const prevPrice = prevClosed?.close ?? latestBar?.open ?? currentPrice;
          const changePercent =
            prevPrice > 0 ? ((currentPrice - prevPrice) / prevPrice) * 100 : 0;

          const effectiveTrend =
            feed.currentTrend ??
            (latestBar && latestBar.close > latestBar.open
              ? 'BUY'
              : latestBar && latestBar.close < latestBar.open
              ? 'SELL'
              : null);

          return {
            timeframe: tf,
            ok: true,
            status: effectiveTrend === 'BUY' ? 'UP' : effectiveTrend === 'SELL' ? 'DOWN' : 'NEUTRAL',
            trendSource: feed.currentTrend ? 'CISD' : 'CANDLE',
            cisdSignal: feed.currentTrend,
            lastSignalInfo: feed.lastSignalInfo,
            lastClosedBarSignal: closedBar?.cisdSignal ?? null,
            currentPrice,
            candleOpen: latestBar?.open ?? currentPrice,
            candleBullish: latestBar ? latestBar.close >= latestBar.open : true,
            changePercent: Number(changePercent.toFixed(3)),
            latestBearCisdLevel: feed.latestBearCisdLevel,
            latestBullCisdLevel: feed.latestBullCisdLevel,
            marketState: feed.marketState,
            fetchedAt: feed.fetchedAt,
          };
        } catch (err: any) {
          return {
            timeframe: tf,
            ok: false,
            status: 'NEUTRAL' as const,
            trendSource: 'NONE' as const,
            cisdSignal: null,
            lastSignalInfo: null,
            lastClosedBarSignal: null,
            currentPrice: 0,
            candleOpen: 0,
            candleBullish: true,
            changePercent: 0,
            latestBearCisdLevel: null,
            latestBullCisdLevel: null,
            marketState: 'UNAVAILABLE',
            fetchedAt: new Date().toISOString(),
            error: err?.message || `โหลด ${tf} ไม่สำเร็จ`,
          };
        }
      })
    );

    res.json({
      symbol: sym,
      order: CISD_CHART_TIMEFRAMES,
      fetchedAt: new Date().toISOString(),
      timeframes: statuses,
    });
  });

  app.get('/api/assets/logo/:symbolFile', (req, res) => {
    const rawParam = String(req.params.symbolFile || 'US100.png').replace(/\.png$/i, '').toUpperCase();
    const sym: TradingSymbol = rawParam in YAHOO_SYMBOL_MAP ? (rawParam as TradingSymbol) : 'US100';
    try {
      const png = renderAssetLogoPng(sym, 256);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(png);
    } catch {
      res.status(500).end();
    }
  });

  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.json({ publicKey: persisted.vapidKeys.publicKey });
  });

  app.post('/api/push/subscribe', (req, res) => {
    const sub = req.body?.subscription as StoredPushSubscription | undefined;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      res.status(400).json({ error: 'ข้อมูล Push Subscription ไม่ถูกต้อง' });
      return;
    }

    const existsIdx = persisted.subscriptions.findIndex(
      (s) => s.endpoint === sub.endpoint
    );
    if (existsIdx >= 0) {
      persisted.subscriptions[existsIdx] = sub;
    } else {
      persisted.subscriptions.push(sub);
    }
    syncPersistence();
    res.json({ ok: true, subscribersCount: persisted.subscriptions.length });
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    const endpoint = String(req.body?.endpoint || '');
    if (endpoint) {
      persisted.subscriptions = persisted.subscriptions.filter(
        (s) => s.endpoint !== endpoint
      );
      syncPersistence();
    }
    res.json({ ok: true, subscribersCount: persisted.subscriptions.length });
  });

  app.post('/api/push/test', async (req, res) => {
    const targetEndpoint = req.body?.endpoint ? String(req.body.endpoint) : null;
    const targets = targetEndpoint
      ? persisted.subscriptions.filter((s) => s.endpoint === targetEndpoint)
      : persisted.subscriptions;

    if (targets.length === 0) {
      res.status(400).json({ error: 'ยังไม่มีอุปกรณ์ที่เปิดรับการแจ้งเตือน' });
      return;
    }

    let okCount = 0;
    const payload = JSON.stringify({
      title: 'เชื่อมต่อแจ้งเตือนเข้ามือถือสำเร็จ',
      body: 'เซิร์ฟเวอร์เชื่อมต่อมือถือเครื่องนี้แล้ว พร้อมรับสัญญาณ M5 WPR(42) (> 80 / < 20)',
      tag: `mobile-test-${Date.now()}`,
      url: '/?tab=m5',
    });

    await Promise.all(
      targets.map(async (sub) => {
        try {
          await webpush.sendNotification(sub as webpushTypes.PushSubscription, payload);
          okCount++;
        } catch {
          // Ignore individual failures
        }
      })
    );

    if (okCount === 0) {
      res.status(502).json({ error: 'ส่งแจ้งเตือนทดสอบไม่สำเร็จ กรุณากดเชื่อมต่อใหม่อีกครั้ง' });
      return;
    }

    res.json({ ok: true, delivered: okCount });
  });

  app.get('/api/monitor/status', (req, res) => {
    const rawSym = String(req.query.symbol || 'US100').toUpperCase();
    const sym: TradingSymbol = rawSym in YAHOO_SYMBOL_MAP ? (rawSym as TradingSymbol) : 'US100';
    const symState = getOrCreateT01State(sym);
    res.json({
      enabled: persisted.enabled,
      m15Enabled: persisted.m15Enabled,
      m15StandaloneAlerts: persisted.m15StandaloneAlerts,
      m30CisdEnabled: false,
      m30CisdDirection: persisted.m15Direction,
      stochM1Enabled: persisted.stochM1Enabled,
      m15WprEnabled: persisted.m15WprEnabled,
      m1AlertEnabled: false,
      stochM1Direction: persisted.stochM1Direction,
      stochM1LastSide: symState.stochM1LastSide,
      stochM1LastAlertBarIso: symState.stochM1LastAlertBarIso,
      m15LastSide: symState.m15LastSide,
      m15LastAlertBarIso: symState.m15LastAlertBarIso,
      m1LastSide: null,
      m1LastAlertBarIso: null,
      t01State: getT01StateSnapshot(sym),
      t01BySymbol: getAllT01StateSnapshots(),
      symbols: persisted.symbols,
      ntfyTopic: persisted.ntfyTopic,
      telegramHasToken: Boolean(persisted.telegramBotToken),
      telegramBotTokenMasked: maskTelegramToken(persisted.telegramBotToken),
      telegramTokenValidFormat: isValidTelegramBotTokenFormat(persisted.telegramBotToken),
      telegramConfigured: Boolean(
        isValidTelegramBotTokenFormat(persisted.telegramBotToken) &&
          persisted.telegramChatId &&
          (/^-?\d+$/.test(persisted.telegramChatId) || persisted.telegramChatId.startsWith('@'))
      ),
      telegramChatId: persisted.telegramChatId,
      telegramMode: persisted.telegramMode,
      telegramSenderEnabled: persisted.telegramSenderEnabled,
      telegramFromEnv: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
      serverRole: getServerRuntimeIdentity().role,
      serverLabel: getServerRuntimeIdentity().label,
      githubAutoSyncActive: Boolean(
        persisted.githubToken && persisted.githubUploadAllowed && persisted.githubAutoSyncCode
      ),
      direction: persisted.direction,
      m15Direction: persisted.m15Direction,
      aoImmediateCross: persisted.aoImmediateCross,
      aoTimeframes: persisted.aoTimeframes,
      cisdTimeframes: persisted.cisdTimeframes,
      subscribersCount: persisted.subscriptions.length,
      lastCheckedAt: monitorRuntime.lastCheckedAt,
      events: persisted.events,
    });
  });

  app.post('/api/monitor/check-now', async (req, res) => {
    const rawSym = String(req.query.symbol || req.body?.symbol || 'US100').toUpperCase();
    const sym: TradingSymbol = rawSym in YAHOO_SYMBOL_MAP ? (rawSym as TradingSymbol) : 'US100';
    cisdFeedCache.clear();
    stochFeedCache.clear();
    const beforeLen = persisted.events.length;
    await runBackgroundMonitorCycle();
    res.json({
      ok: true,
      lastCheckedAt: monitorRuntime.lastCheckedAt,
      t01State: getT01StateSnapshot(sym),
      t01BySymbol: getAllT01StateSnapshots(),
      eventsCount: persisted.events.length,
      newEventsCount: Math.max(0, persisted.events.length - beforeLen),
      events: persisted.events,
    });
  });

  app.post('/api/monitor/config', (req, res) => {
    const body = req.body || {};
    const rawSym = String(req.query.symbol || body.symbol || 'US100').toUpperCase();
    const sym: TradingSymbol = rawSym in YAHOO_SYMBOL_MAP ? (rawSym as TradingSymbol) : 'US100';

    persisted.m15Enabled = false;
    persisted.m15StandaloneAlerts = false;
    persisted.m15StandaloneDefaultedV2 = true;
    persisted.m30CisdPullbackMigratedV10 = true;
    persisted.wpr8020M5M15MigratedV12 = true;
    persisted.wpr42M5OnlyMigratedV15 = true;
    persisted.m30CisdEnabled = false;
    persisted.m1AlertEnabled = false;
    persisted.m15WprEnabled = false;
    if (typeof body.stochM1Enabled === 'boolean') {
      persisted.stochM1Enabled = body.stochM1Enabled;
    }
    if (body.stochM1Direction === 'both') {
      persisted.stochM1Direction = 'both';
    } else if (body.stochM1Direction === 'below50_only' || body.stochM1Direction === 'over80_only') {
      persisted.stochM1Direction = 'below50_only';
    } else if (body.stochM1Direction === 'above50_only' || body.stochM1Direction === 'under20_only') {
      persisted.stochM1Direction = 'above50_only';
    }
    if (body.resetStochSide === true) {
      const targets: TradingSymbol[] =
        typeof body.symbol === 'string' && body.symbol.trim().toUpperCase() in YAHOO_SYMBOL_MAP
          ? [body.symbol.trim().toUpperCase() as TradingSymbol]
          : ALL_SYMBOLS;
      for (const t of targets) {
        const st = getOrCreateT01State(t);
        st.stochM1LastSide = null;
        st.stochM1LastAlertBarIso = null;
        st.wprSellArmed = false;
        st.wprSellCooldownNeedsBelow20 = false;
        st.wprBuyArmed = false;
        st.wprBuyCooldownNeedsAbove80 = false;
        st.wprM30BuyArmed = false;
        st.wprM30SellArmed = false;
        st.wprM30LastBias = null;
        st.t01WaitingReset = false;
        st.t01LastAlertBarIso = null;
        st.t01SeededHistoryForBiasIso = null;
        st.m1LastSide = null;
        st.m1LastAlertBarIso = null;
        st.m1WprBuyArmed = false;
        st.m1WprSellArmed = false;
        st.m1WprLastBias = null;
        st.m1SeededVersion = null;
        st.m15LastSide = null;
        st.m15LastAlertBarIso = null;
        st.m15LastProcessedBarIso = null;
        st.m15SeededVersion = null;
      }
    }
    if (typeof body.aoImmediateCross === 'boolean') {
      persisted.aoImmediateCross = body.aoImmediateCross;
    }
    persisted.aoTimeframes = ['M5'];
    if (Array.isArray(body.cisdTimeframes)) {
      const validCisd = body.cisdTimeframes
        .map((t: unknown) => String(t).toUpperCase())
        .filter((t: string): t is CisdTimeframe =>
          CISD_TIMEFRAME_ORDER.includes(t as CisdTimeframe)
        );
      if (validCisd.length > 0) {
        persisted.cisdTimeframes = validCisd;
      }
    }
    if (Array.isArray(body.symbols)) {
      persisted.symbols = sanitizeAlertSymbols(body.symbols);
      persisted.multiAssetDefaultedV3 = true;
      persisted.us100AlertOnlyV4 = true;
      persisted.us100XauAlertDefaultedV9 = true;
      persisted.us100XauOnlyV13 = true;
      persisted.allThreeSymbolsV14 = true;
    } else {
      persisted.symbols = sanitizeAlertSymbols(persisted.symbols);
    }
    if (typeof body.ntfyTopic === 'string') {
      persisted.ntfyTopic = body.ntfyTopic.trim();
    }
    if (body.clearTelegram === true) {
      persisted.telegramBotToken = '';
      persisted.telegramChatId = FIXED_TELEGRAM_CHAT_ID;
    } else {
      if (typeof body.telegramBotToken === 'string' && body.telegramBotToken.trim() !== '') {
        persisted.telegramBotToken = body.telegramBotToken.trim();
      }
      persisted.telegramChatId = FIXED_TELEGRAM_CHAT_ID;
    }
    if (body.telegramMode === 'fallback' || body.telegramMode === 'always') {
      persisted.telegramMode = body.telegramMode;
    }
    if (typeof body.telegramSenderEnabled === 'boolean') {
      persisted.telegramSenderEnabled = body.telegramSenderEnabled;
      persisted.telegramSenderExplicitlySet = true;
    }
    if (
      body.direction === 'both' ||
      body.direction === 'buy_only' ||
      body.direction === 'sell_only'
    ) {
      persisted.direction = body.direction;
    }
    const incomingCisdDir = body.m30CisdDirection ?? body.m15Direction;
    if (
      incomingCisdDir === 'both' ||
      incomingCisdDir === 'buy_only' ||
      incomingCisdDir === 'sell_only'
    ) {
      persisted.m15Direction = incomingCisdDir;
    }

    syncPersistence();

    if (persisted.stochM1Enabled) {
      void runBackgroundMonitorCycle();
    }

    const symState = getOrCreateT01State(sym);
    res.json({
      enabled: persisted.enabled,
      m15Enabled: persisted.m15Enabled,
      m15StandaloneAlerts: persisted.m15StandaloneAlerts,
      m30CisdEnabled: false,
      m30CisdDirection: persisted.m15Direction,
      stochM1Enabled: persisted.stochM1Enabled,
      m15WprEnabled: persisted.m15WprEnabled,
      m1AlertEnabled: false,
      stochM1Direction: persisted.stochM1Direction,
      stochM1LastSide: symState.stochM1LastSide,
      stochM1LastAlertBarIso: symState.stochM1LastAlertBarIso,
      m15LastSide: symState.m15LastSide,
      m15LastAlertBarIso: symState.m15LastAlertBarIso,
      m1LastSide: null,
      m1LastAlertBarIso: null,
      t01State: getT01StateSnapshot(sym),
      t01BySymbol: getAllT01StateSnapshots(),
      symbols: persisted.symbols,
      ntfyTopic: persisted.ntfyTopic,
      telegramHasToken: Boolean(persisted.telegramBotToken),
      telegramBotTokenMasked: maskTelegramToken(persisted.telegramBotToken),
      telegramTokenValidFormat: isValidTelegramBotTokenFormat(persisted.telegramBotToken),
      telegramConfigured: Boolean(
        isValidTelegramBotTokenFormat(persisted.telegramBotToken) &&
          persisted.telegramChatId &&
          (/^-?\d+$/.test(persisted.telegramChatId) || persisted.telegramChatId.startsWith('@'))
      ),
      telegramChatId: persisted.telegramChatId,
      telegramMode: persisted.telegramMode,
      telegramSenderEnabled: persisted.telegramSenderEnabled,
      serverRole: getServerRuntimeIdentity().role,
      serverLabel: getServerRuntimeIdentity().label,
      direction: persisted.direction,
      m15Direction: persisted.m15Direction,
      aoImmediateCross: persisted.aoImmediateCross,
      aoTimeframes: persisted.aoTimeframes,
      cisdTimeframes: persisted.cisdTimeframes,
      subscribersCount: persisted.subscriptions.length,
      lastCheckedAt: monitorRuntime.lastCheckedAt,
      events: persisted.events,
    });
  });

  app.post('/api/monitor/telegram-detect', async (req, res) => {
    const token = sanitizeTelegramToken(
      String(req.body?.telegramBotToken || persisted.telegramBotToken || '')
    );
    if (!token) {
      res.status(400).json({ error: 'กรุณากรอก Bot Token ก่อนดึง Chat ID' });
      return;
    }
    if (!isValidTelegramBotTokenFormat(token)) {
      res.status(400).json({
        error:
          'รูปแบบ Bot Token ไม่ครบ — ต้องขึ้นต้นด้วยตัวเลข Bot ID และเครื่องหมาย : (เช่น 1234567890:AAF... จาก @BotFather)',
      });
      return;
    }

    const botInfo = await fetchTelegramBotInfo(token);
    if (!botInfo.ok) {
      res.status(400).json({ error: botInfo.error || 'Bot Token ไม่ถูกต้อง' });
      return;
    }

    persisted.telegramBotToken = token;
    persisted.telegramChatId = FIXED_TELEGRAM_CHAT_ID;
    syncPersistence();

    try {
      const chatRes = await fetch(
        `https://api.telegram.org/bot${token}/getChat?chat_id=${encodeURIComponent(
          FIXED_TELEGRAM_CHAT_ID
        )}`,
        { signal: AbortSignal.timeout(6000) }
      );
      const chatJson = (await chatRes.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: { id?: number; title?: string; username?: string };
      };

      if (!chatRes.ok || !chatJson.ok) {
        res.status(400).json({
          ok: false,
          botUsername: botInfo.username,
          botUrl: botInfo.botUrl,
          error:
            chatJson.description ||
            `บอท @${botInfo.username} ยังไม่สามารถเข้าถึงแชท ${FIXED_TELEGRAM_CHAT_ID} ได้`,
        });
        return;
      }

      const label =
        chatJson.result?.title ||
        (chatJson.result?.username ? `@${chatJson.result.username}` : FIXED_TELEGRAM_CHAT_ID);

      res.json({
        ok: true,
        botUsername: botInfo.username,
        botUrl: botInfo.botUrl,
        detectedChatId: FIXED_TELEGRAM_CHAT_ID,
        detectedChatLabel: label,
      });
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || 'ตรวจสอบข้อมูล Chat ID จาก Telegram ไม่สำเร็จ',
      });
    }
  });

  app.post('/api/monitor/test-push', async (req, res) => {
    const topic = String(req.body?.ntfyTopic || persisted.ntfyTopic || '').trim();
    if (!topic) {
      res.status(400).json({ error: 'กรุณากรอกชื่อ Topic ของ ntfy ก่อนทดสอบ' });
      return;
    }
    const ok = await sendNtfyPush(
      topic,
      'WPR(42) Test Alert',
      'เชื่อมต่อการแจ้งเตือนอัตโนมัติ (M5 WPR(42) 80/20) เข้ามือถือ Android สำเร็จ'
    );
    if (!ok) {
      res.status(502).json({ error: 'ส่งสัญญาณทดสอบไปยัง ntfy ไม่สำเร็จ' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/monitor/test-telegram', async (req, res) => {
    const token = sanitizeTelegramToken(
      String(req.body?.telegramBotToken || persisted.telegramBotToken || '')
    );
    const chatId = FIXED_TELEGRAM_CHAT_ID;

    if (!token) {
      res.status(400).json({ error: 'กรุณากรอก Bot Token ของ Telegram' });
      return;
    }
    if (!isValidTelegramBotTokenFormat(token)) {
      res.status(400).json({
        error:
          'รูปแบบ Bot Token ไม่ครบ — ต้องขึ้นต้นด้วยตัวเลข Bot ID และเครื่องหมาย : (เช่น 1234567890:AAF... จาก @BotFather)',
      });
      return;
    }

    persisted.telegramBotToken = token;
    persisted.telegramChatId = chatId;
    syncPersistence();

    const activeSymbols = sanitizeAlertSymbols(persisted.symbols);
    const sampleSym = activeSymbols[0] || 'US100';
    const sampleIso = new Date().toISOString();

    const tgRes = await sendTelegramPhotoCard(
      token,
      chatId,
      {
        symbol: sampleSym,
        strategy: 'STOCH',
        timeframe: 'M5',
        signal: 'BUY',
        stochK: -84.25,
        timestampIso: sampleIso,
        mode: 'live',
        isTest: true,
      },
      formatTelegramSignalMessage({
        symbol: sampleSym,
        timeframe: 'M5',
        strategy: 'STOCH',
        signal: 'BUY',
        aoPrev: 0,
        aoCurr: 0,
        stochK: -84.25,
        mode: 'live',
        timestampIso: sampleIso,
      })
    );
    if (!tgRes.ok) {
      res.status(502).json({
        error: tgRes.error || 'ส่งข้อความเข้า Telegram ไม่สำเร็จ',
        botUrl: tgRes.botUrl,
        botUsername: tgRes.botUsername,
      });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/monitor/notify-signal', async (req, res) => {
    const body = req.body || {};
    const rawSymbol = String(body.symbol || 'US100').toUpperCase();
    const symKey: TradingSymbol =
      rawSymbol in YAHOO_SYMBOL_MAP ? (rawSymbol as TradingSymbol) : 'US100';
    const symbol = symKey;
    const symState = getOrCreateT01State(symKey);
    const timeframe = String(body.timeframe || 'M5').toUpperCase();
    const strategy: 'AO' | 'CISD' | 'STOCH' =
      body.strategy === 'CISD'
        ? 'CISD'
        : body.strategy === 'STOCH'
        ? 'STOCH'
        : 'AO';
    const signal = body.signal === 'SELL' ? 'SELL' : 'BUY';
    const aoPrev = Number(body.aoPrev ?? 0);
    const aoCurr = Number(body.aoCurr ?? 0);
    const price = Number(body.price ?? 0);
    const cisdLevel =
      body.cisdLevel !== undefined && body.cisdLevel !== null ? Number(body.cisdLevel) : null;
    const stochK =
      body.stochK !== undefined && body.stochK !== null ? Number(body.stochK) : null;
    const mode = body.mode === 'live' ? 'live' : 'sim';
    const timestampIso = String(body.timestampIso || new Date().toISOString());

    // Alerts are restricted strictly to WPR(42) on M5 for allowed symbols
    if (!ALLOWED_ALERT_SYMBOLS.includes(symKey)) {
      res.json({ ok: false, skipped: true, reason: 'symbol_alerts_disabled' });
      return;
    }
    if (strategy !== 'STOCH' || timeframe !== 'M5') {
      res.json({
        ok: false,
        skipped: true,
        reason:
          strategy === 'CISD'
            ? 'cisd_alerts_disabled'
            : strategy === 'AO'
            ? 'ao_disabled'
            : 'timeframe_view_only',
      });
      return;
    }

    const canonicalLiveKey =
      mode === 'live'
        ? getCanonicalLiveSignalKey('STOCH', timeframe, symbol, timestampIso, signal)
        : '';

    if (mode === 'live') {
      const monitored = sanitizeAlertSymbols(persisted.symbols);
      if (!monitored.includes(symKey)) {
        res.json({ ok: false, skipped: true, reason: 'symbol_alerts_disabled' });
        return;
      }
      const reqBarMs = new Date(timestampIso).getTime();
      const barMinutes = 5;
      const maxAgeMin = 6.0;
      const reqCloseMs = reqBarMs + barMinutes * 60000;
      const reqCloseAgeMin = (Date.now() - reqCloseMs) / 60000;
      if (!Number.isFinite(reqBarMs) || reqCloseAgeMin < -0.5 || reqCloseAgeMin > maxAgeMin) {
        res.json({ ok: false, skipped: true, reason: 'stale_bar' });
        return;
      }
      if (!persisted.stochM1Enabled) {
        res.json({ ok: false, skipped: true, reason: 'stoch_m5_disabled' });
        return;
      }

      const targetSide: StochSide = signal === 'SELL' ? 'BELOW_50' : 'ABOVE_50';
      const currentSideForTf = symState.stochM1LastSide;
      const lockedSameSide = currentSideForTf === targetSide;
      const lastAlertIsoForTf = symState.stochM1LastAlertBarIso;
      const alreadyAlerted = persisted.events.some(
        (e) =>
          e.symbol === symbol &&
          e.strategy === 'STOCH' &&
          (e.timeframe || 'M5').toUpperCase() === timeframe &&
          e.signal === signal &&
          e.id &&
          e.id.includes(timestampIso)
      );

      if (
        lockedSameSide ||
        lastAlertIsoForTf === timestampIso ||
        monitorRuntime.dispatchedLiveSignalKeys.has(canonicalLiveKey) ||
        persisted.dispatchedKeys.includes(canonicalLiveKey) ||
        alreadyAlerted
      ) {
        const existingStochEv = persisted.events.find(
          (e) =>
            e.symbol === symbol &&
            e.strategy === 'STOCH' &&
            (e.timeframe || 'M5').toUpperCase() === timeframe &&
            e.signal === signal &&
            (e.id.includes(timestampIso) || lockedSameSide)
        );
        res.json({
          ok: true,
          deduplicated: true,
          reason:
            lockedSameSide && lastAlertIsoForTf !== timestampIso
              ? 'same_side_locked'
              : 'already_dispatched',
          deliveredWebPushCount:
            existingStochEv?.deliveredWebPushCount ?? persisted.subscriptions.length,
          deliveredToNtfy: existingStochEv?.deliveredToNtfy ?? false,
          deliveredToTelegram: existingStochEv?.deliveredToTelegram ?? false,
          telegramError: existingStochEv?.telegramError,
          telegramMissingToken: !persisted.telegramBotToken,
        });
        return;
      }

      symState.t01LastAlertBarIso = timestampIso;
      symState.stochM1LastSide = targetSide;
      symState.stochM1LastAlertBarIso = timestampIso;
      const prevProcMs = symState.t01LastProcessedM1BarIso
        ? new Date(symState.t01LastProcessedM1BarIso).getTime()
        : 0;
      if (Number.isFinite(reqBarMs) && reqBarMs > prevProcMs) {
        symState.t01LastProcessedM1BarIso = timestampIso;
      }
      markLiveSignalDispatched(canonicalLiveKey, false);
      syncPersistence();
    }

    const modePrefix = mode === 'sim' ? '[จำลอง] ' : '';
    const isSell = signal === 'SELL';
    const condShort = isSell ? 'ปิดสูง 80' : 'ปิดต่ำ 20';
    const wprTxt = stochK !== null && Number.isFinite(stochK) ? stochK.toFixed(2) : '-';
    const priceTxt = Number.isFinite(price) && price > 0 ? price.toFixed(2) : '-';
    const pushTitle = `${modePrefix}${
      isSell ? `🔴 ${timeframe} ${condShort}` : `🟢 ${timeframe} ${condShort}`
    } · ${symbol}`;
    const pushBody = `${symbol} ${timeframe}: ${condShort} (WPR42 ${wprTxt}) | ปิด ${priceTxt}`;

    const pushTag =
      mode === 'live'
        ? `${timeframe.toLowerCase()}-wpr-${symbol}-${timestampIso}-${signal}`
        : `${mode}-stoch-${timeframe}-${symbol}-${Date.now()}`;

    const hasTelegram = Boolean(persisted.telegramBotToken && persisted.telegramChatId);
    const allowTelegramForMode = mode === 'sim' || persisted.telegramSenderEnabled;
    const canSendTelegramNow = allowTelegramForMode && hasTelegram;

    const pushPayload = {
      title: pushTitle,
      body: pushBody,
      tag: pushTag,
      url: `/?tab=${timeframe.toLowerCase()}&symbol=${encodeURIComponent(symbol)}`,
      icon: `/api/assets/logo/${encodeURIComponent(symbol)}.png`,
    };

    const sendTelegramForNotify = async () =>
      sendTelegramPhotoCard(
        persisted.telegramBotToken,
        persisted.telegramChatId,
        {
          symbol,
          strategy: 'STOCH',
          timeframe,
          signal,
          stochK,
          price,
          timestampIso,
          mode,
        },
        formatTelegramSignalMessage({
          symbol,
          timeframe,
          strategy: 'STOCH',
          signal,
          aoPrev,
          aoCurr,
          price,
          stochK,
          mode,
          timestampIso,
        }),
        mode === 'live'
          ? {
              dedupeKey: canonicalLiveKey,
              dedupeWindowMs: 15 * 60 * 1000,
            }
          : undefined
      );

    let deliveredWebPushCount = 0;
    let deliveredToNtfy = false;
    let tgRes: { ok: boolean; error?: string } = { ok: false, error: undefined };

    if (canSendTelegramNow && (mode === 'sim' || persisted.telegramMode === 'always')) {
      const [pushCount, ntfyOk, tgOut] = await Promise.all([
        broadcastWebPush(pushPayload),
        persisted.ntfyTopic
          ? sendNtfyPush(persisted.ntfyTopic, pushTitle, pushBody)
          : Promise.resolve(false),
        sendTelegramForNotify(),
      ]);
      deliveredWebPushCount = pushCount;
      deliveredToNtfy = ntfyOk;
      tgRes = tgOut;
    } else {
      const [pushCount, ntfyOk] = await Promise.all([
        broadcastWebPush(pushPayload),
        persisted.ntfyTopic
          ? sendNtfyPush(persisted.ntfyTopic, pushTitle, pushBody)
          : Promise.resolve(false),
      ]);
      deliveredWebPushCount = pushCount;
      deliveredToNtfy = ntfyOk;
      if (canSendTelegramNow && deliveredWebPushCount === 0) {
        tgRes = await sendTelegramForNotify();
      }
    }

    const canonicalEventId =
      mode === 'live'
        ? `${timeframe}-WPR-${symbol}-${timestampIso}-${signal}`
        : `${mode}-STOCH-${timeframe}-${symbol}-${Date.now()}`;

    persisted.events.unshift({
      id: canonicalEventId,
      timestamp: new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }),
      symbol: symKey,
      timeframe: timeframe || 'M5',
      strategy,
      signal,
      aoPrev,
      aoCurr,
      cisdLevel,
      stochK,
      stochSide: strategy === 'STOCH' ? (signal === 'SELL' ? 'BELOW_50' : 'ABOVE_50') : null,
      price,
      deliveredToNtfy,
      deliveredToTelegram: tgRes.ok,
      deliveredWebPushCount,
      ...(tgRes.error ? { telegramError: tgRes.error } : {}),
    });
    persisted.events = persisted.events.slice(0, 30);
    syncPersistence();
    scheduleGithubAutoSync('signal-event', 1000);

    res.json({
      ok: deliveredWebPushCount > 0 || deliveredToNtfy || tgRes.ok,
      deliveredWebPushCount,
      deliveredToNtfy,
      deliveredToTelegram: tgRes.ok,
      telegramError: tgRes.error,
      telegramMissingToken: !persisted.telegramBotToken,
    });
  });

  app.get('/api/github/status', (_req, res) => {
    res.json(buildGithubStatusResponse());
  });

  app.post('/api/github/config', async (req, res) => {
    const body = req.body || {};

    if (body.clearGithub === true) {
      persisted.githubToken = '';
      persisted.githubOwner = '';
      persisted.githubUploadAllowed = false;
      persisted.githubLastSyncedHash = '';
      persisted.githubLastSyncAt = null;
      persisted.githubLastCommitUrl = null;
      persisted.githubLastError = null;
      syncPersistence();
      res.json({ ok: true, status: buildGithubStatusResponse() });
      return;
    }

    const incomingToken =
      typeof body.githubToken === 'string' && body.githubToken.trim()
        ? body.githubToken.trim()
        : persisted.githubToken;

    if (!incomingToken) {
      res.status(400).json({ error: 'กรุณากรอก GitHub Personal Access Token' });
      return;
    }

    const userRes = await fetchGithubAuthenticatedUser(incomingToken);
    if (!userRes.ok || !userRes.login) {
      res.status(400).json({ error: userRes.error || 'GitHub Token ไม่ถูกต้อง' });
      return;
    }

    persisted.githubToken = incomingToken;
    persisted.githubOwner =
      typeof body.githubOwner === 'string' && body.githubOwner.trim()
        ? body.githubOwner.trim()
        : userRes.login;
    persisted.githubRepo = sanitizeGithubRepoName(
      typeof body.githubRepo === 'string' && body.githubRepo.trim()
        ? body.githubRepo
        : persisted.githubRepo || 'ao-signal-studio'
    );
    persisted.githubBranch =
      typeof body.githubBranch === 'string' && body.githubBranch.trim()
        ? body.githubBranch.trim()
        : persisted.githubBranch || 'main';
    if (typeof body.githubPrivate === 'boolean') {
      persisted.githubPrivate = body.githubPrivate;
    }
    if (typeof body.githubUploadAllowed === 'boolean') {
      persisted.githubUploadAllowed = body.githubUploadAllowed;
    }
    if (typeof body.githubAutoSyncCode === 'boolean') {
      persisted.githubAutoSyncCode = body.githubAutoSyncCode;
    }
    if (typeof body.githubSyncSignals === 'boolean') {
      persisted.githubSyncSignals = body.githubSyncSignals;
      persisted.githubSyncSignalsOffV5 = true;
    }
    persisted.githubLastError = null;
    syncPersistence();

    const shouldSyncImmediately =
      body.syncImmediately === true && persisted.githubUploadAllowed;
    let syncResult: Awaited<ReturnType<typeof syncWorkspaceToGithub>> | null = null;
    if (shouldSyncImmediately) {
      syncResult = await syncWorkspaceToGithub({
        force: body.forceSync !== false,
        reason: 'connect',
      });
      if (!syncResult.ok) {
        res.status(502).json({
          ok: false,
          error: syncResult.error || 'อัปโหลดขึ้น GitHub ไม่สำเร็จ',
          status: buildGithubStatusResponse(),
        });
        return;
      }
    } else if (persisted.githubUploadAllowed && persisted.githubAutoSyncCode) {
      scheduleGithubAutoSync('restore-check', 1200);
    }

    res.json({
      ok: true,
      syncResult,
      status: buildGithubStatusResponse(),
    });
  });

  app.post('/api/github/sync-now', async (req, res) => {
    if (!persisted.githubToken || !persisted.githubRepo) {
      res.status(400).json({ error: 'กรุณาเชื่อมต่อ GitHub.com ก่อนซิงค์' });
      return;
    }

    const explicitApproved = Boolean(req.body?.approved);
    if (!persisted.githubUploadAllowed && !explicitApproved) {
      res.status(403).json({
        ok: false,
        error: 'ยังไม่อนุญาตให้อัปโหลดขึ้น GitHub กรุณากดปุ่มอนุญาตอัปโหลดก่อน',
        status: buildGithubStatusResponse(),
      });
      return;
    }

    const result = await syncWorkspaceToGithub({
      force: true,
      reason: 'manual',
      approved: explicitApproved,
    });
    if (!result.ok) {
      res.status(502).json({
        ok: false,
        error: result.error || 'ซิงค์ขึ้น GitHub ไม่สำเร็จ',
        status: buildGithubStatusResponse(),
      });
      return;
    }

    res.json({
      ok: true,
      committed: result.committed,
      syncedFilesCount: result.syncedFilesCount,
      commitUrl: result.commitUrl,
      status: buildGithubStatusResponse(),
    });
  });

  app.get('/api/export/manifest', (_req, res) => {
    try {
      const files = collectDeployableFiles(__dirname);
      res.json({ ok: true, count: files.length, files });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'อ่านรายการไฟล์ไม่สำเร็จ' });
    }
  });

  app.get('/api/export/source.zip', (_req, res) => {
    try {
      const files = collectDeployableFiles(__dirname);
      const zipBuffer = buildZipBuffer(__dirname, files);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="ao-signal-studio-server.zip"'
      );
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'สร้างไฟล์ดาวน์โหลดไม่สำเร็จ' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
    startGithubWorkspaceWatchers();
  });
}

void startServer();
