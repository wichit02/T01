import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  Play,
  Pause,
  SkipForward,
  RotateCcw,
  ArrowUp,
  ArrowDown,
  ArrowUpRight,
  ArrowDownRight,
  ArrowUpDown,
  Bell,
  Volume2,
  VolumeX,
  Square,
  RefreshCw,
  Radio,
  Smartphone,
  Send,
  Download,
  Copy,
  Check,
  AlertCircle,
  CheckCircle2,
  X,
  ZoomIn,
  ZoomOut,
  Minimize2,
  Maximize2,
} from 'lucide-react';
import { SYMBOL_SPECS, type TradingSymbol } from '../lib/aoSimulator';
import {
  analyzeM15CandleForce,
  type CisdLevelSegment,
  type CisdTimeframe,
  type LastCisdSignalInfo,
  type M15CisdBar,
} from '../lib/cisdDetector';
import {
  CISD_TIMEFRAME_MAP,
  appendNextCisdBar,
  finalizeCisdBarAndOpenNext,
  generateInitialCisdSeries,
  planNextCisdCloseDelta,
  tickFormingCisdBar,
} from '../lib/m15CisdSimulator';
import type { SignalLogRecord } from '../lib/sheetsApi';
import type { AlertDirection } from '../lib/mql5Generator';
import {
  play10SecondSound,
  stop10SecondSound,
  unlockAudioAlert,
} from '../lib/audioAlert';
import {
  dispatchMobileSignalNotification,
  getExistingPushSubscription,
  sendTestWebPush,
  showLocalMobileNotification,
  subscribeDeviceToWebPush,
} from '../lib/webPushClient';
import nbgLogoImg from '../assets/images/nbg_brand_logo_1796057062348.jpg';

interface M15CisdChartViewProps {
  customPrefix: string;
  onSignalDetected: (record: SignalLogRecord) => void;
  recentSignals: SignalLogRecord[];
  onGoToSheets: () => void;
  onGoToTelegram: () => void;
  telegramSyncedReady?: boolean | null;
  isWebMode?: boolean;
  timeframe?: CisdTimeframe;
  onChangeTimeframe?: (tf: CisdTimeframe) => void;
  onOpenStatusWindow?: () => void;
  disableAlerts?: boolean;
  onGoToM15?: () => void;
  splitRole?: 'combined_top';
  symbol?: TradingSymbol;
}

interface LiveM15FeedResponse {
  symbol: TradingSymbol;
  timeframe?: CisdTimeframe;
  source: string;
  feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
  brokerSymbol?: string;
  xmBridgeConnected?: boolean;
  cfdWsConnected?: boolean;
  marketState: string;
  fetchedAt: string;
  bars: M15CisdBar[];
  segments: CisdLevelSegment[];
  latestBearCisdLevel: number | null;
  latestBullCisdLevel: number | null;
  currentTrend?: 'BUY' | 'SELL' | null;
  lastSignalInfo?: LastCisdSignalInfo | null;
}

interface XmBridgeStatusSnapshot {
  connected: boolean;
  lastPushAt: string | null;
  ageSeconds: number | null;
  broker: string;
  symbol: string;
  bid: number;
  ask: number;
  cfdStream?: {
    connected: boolean;
    brokerSymbol: string;
    lastTickAt: string | null;
    lastPrice: number;
  };
}

interface AlertToastFeedback {
  id: string;
  mode: 'live' | 'sim';
  timeframe: CisdTimeframe;
  signal: 'BUY' | 'SELL';
  price: number;
  cisdLevel: number | null;
  telegramDelivered: boolean;
  telegramMissingToken: boolean;
  telegramError?: string;
  mobileDelivered: boolean;
}

const mt5AxisDateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Bangkok',
});

function formatMt5AxisDate(timestampIso: string, _timeframe: CisdTimeframe): string {
  const dt = new Date(timestampIso);
  if (Number.isNaN(dt.getTime())) return '';
  const parts = mt5AxisDateFormatter.formatToParts(dt);
  const day = parts.find((p) => p.type === 'day')?.value || '';
  const month = parts.find((p) => p.type === 'month')?.value || '';
  const hour = parts.find((p) => p.type === 'hour')?.value || '';
  const minute = parts.find((p) => p.type === 'minute')?.value || '';
  return `${day} ${month} ${hour}:${minute}`;
}

const nyOffsetFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  timeZoneName: 'shortOffset',
});

function getXmServerOffsetSec(): number {
  const parts = nyOffsetFormatter.formatToParts(new Date());
  const tzStr = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT-5';
  const match = tzStr.match(/GMT([+-]\d+)/);
  const nyOffsetHrs = match ? parseInt(match[1], 10) : -5;
  return (nyOffsetHrs + 7) * 3600;
}

function formatTimeframeCountdown(timeframe: CisdTimeframe): string {
  const tfMeta = CISD_TIMEFRAME_MAP[timeframe] || CISD_TIMEFRAME_MAP.M30;
  const intervalSec = tfMeta.minutes * 60;
  const nowSec = Math.floor(Date.now() / 1000);
  const xmSec = nowSec + getXmServerOffsetSec();
  const remaining = intervalSec - (xmSec % intervalSec);
  const hh = Math.floor(remaining / 3600);
  const mm = String(Math.floor((remaining % 3600) / 60)).padStart(2, '0');
  const ss = String(remaining % 60).padStart(2, '0');
  if (hh > 0) {
    return `${String(hh).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

const LiveTfCountdownText: React.FC<{ timeframe: CisdTimeframe }> = React.memo(
  ({ timeframe }) => {
    const [text, setText] = useState<string>(() => formatTimeframeCountdown(timeframe));
    useEffect(() => {
      setText(formatTimeframeCountdown(timeframe));
      const id = window.setInterval(() => {
        const next = formatTimeframeCountdown(timeframe);
        setText((prev) => (prev === next ? prev : next));
      }, 1000);
      return () => window.clearInterval(id);
    }, [timeframe]);
    return (
      <text
        x={5}
        y={28}
        fontSize="11.5"
        fill="#e5e7eb"
        className="font-mono tabular-nums"
      >
        {text}
      </text>
    );
  }
);

const globalAlertedCisdLiveBars = new Set<string>();

function markGlobalAlertedCisdBar(key: string) {
  globalAlertedCisdLiveBars.add(key);
  if (globalAlertedCisdLiveBars.size > 200) {
    const first = globalAlertedCisdLiveBars.values().next().value;
    if (first) globalAlertedCisdLiveBars.delete(first);
  }
}

export const M15CisdChartView: React.FC<M15CisdChartViewProps> = ({
  customPrefix,
  onSignalDetected,
  onGoToTelegram,
  telegramSyncedReady,
  isWebMode = false,
  timeframe: controlledTimeframe,
  onOpenStatusWindow,
  disableAlerts = false,
  onGoToM15,
  splitRole,
  symbol = 'US100',
}) => {
  const isCombinedTop = splitRole === 'combined_top';
  const activeTimeframe: CisdTimeframe = controlledTimeframe ?? 'M30';
  const alertsDisabled = Boolean(disableAlerts);

  const [feedMode, setFeedMode] = useState<'live' | 'sim'>('live');
  const [directionFilter, setDirectionFilter] = useState<AlertDirection>('both');
  const [seriesState, setSeriesState] = useState(() =>
    generateInitialCisdSeries(symbol, activeTimeframe)
  );
  const [marketState, setMarketState] = useState<string>('');
  const [isLoadingLive, setIsLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [soundSecondsLeft, setSoundSecondsLeft] = useState(0);
  const [tickFlash, setTickFlash] = useState<'up' | 'down' | null>(null);
  const [lastTickTime, setLastTickTime] = useState<string | null>(null);
  const [simTickStep, setSimTickStep] = useState(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [mobileNotifyReady, setMobileNotifyReady] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'granted'
  );
  const [mobileNotifyBusy, setMobileNotifyBusy] = useState(false);
  const [mobileNotifyHint, setMobileNotifyHint] = useState<string | null>(null);
  const [mobileNotifySuccess, setMobileNotifySuccess] = useState<string | null>(null);
  const [serverM30CisdEnabled, setServerM30CisdEnabled] = useState<boolean>(true);
  const [serverMonitoredSymbols, setServerMonitoredSymbols] = useState<TradingSymbol[]>([
    'US100',
    'XAUUSD',
  ]);
  const [serverSubscribersCount, setServerSubscribersCount] = useState<number>(0);
  const [serverLastCheckedAt, setServerLastCheckedAt] = useState<string | null>(null);
  const [togglingServerMonitor, setTogglingServerMonitor] = useState<boolean>(false);
  const [feedProvider, setFeedProvider] = useState<
    'xm_bridge' | 'cfd_ws' | 'yahoo_fallback' | null
  >(null);
  const [brokerSymbolLabel, setBrokerSymbolLabel] = useState<string>('');
  const [xmBridgeStatus, setXmBridgeStatus] = useState<XmBridgeStatusSnapshot | null>(null);
  const [copiedBridgeUrl, setCopiedBridgeUrl] = useState(false);
  const [alertToast, setAlertToast] = useState<AlertToastFeedback | null>(null);

  const DEFAULT_X_ZOOM = 0.45;
  const [xZoom, setXZoom] = useState<number>(DEFAULT_X_ZOOM);
  const [yZoom, setYZoom] = useState<number>(1);
  const [yShift, setYShift] = useState<number>(0);
  const [freePanMode, setFreePanMode] = useState<boolean>(false);
  const [viewportW, setViewportW] = useState<number>(360);
  const [viewBarRange, setViewBarRange] = useState<{ start: number; end: number } | null>(null);

  const serverMonitoredSymbolsRef = useRef<TradingSymbol[]>(['US100', 'XAUUSD']);
  const isFetchingLiveRef = useRef<boolean>(false);
  const onSignalDetectedRef = useRef(onSignalDetected);
  onSignalDetectedRef.current = onSignalDetected;

  const countdownRef = useRef<number | null>(null);
  const tickFlashTimerRef = useRef<number | null>(null);
  const chartScrollRef = useRef<HTMLDivElement | null>(null);
  const userPannedChartRef = useRef<boolean>(false);
  const expectedAutoScrollRef = useRef<number | null>(null);
  const xZoomRef = useRef<number>(xZoom);
  xZoomRef.current = xZoom;
  const yZoomRef = useRef<number>(yZoom);
  yZoomRef.current = yZoom;
  const yShiftRef = useRef<number>(yShift);
  yShiftRef.current = yShift;
  const freePanRef = useRef<boolean>(freePanMode);
  freePanRef.current = freePanMode;
  const viewRangeSettleTimerRef = useRef<number | null>(null);
  const pinchRafRef = useRef<number | null>(null);
  const pendingPinchStateRef = useRef<{
    nextZoom: number;
    barFloat: number;
    anchorOffsetPx: number;
  } | null>(null);
  const freePanRafRef = useRef<number | null>(null);
  const pendingYShiftDeltaRef = useRef<number>(0);
  const yZoomRafRef = useRef<number | null>(null);
  const pendingYZoomRef = useRef<number | null>(null);
  const visibleBarsLenRef = useRef<number>(0);
  const pendingZoomAnchorRef = useRef<{ barFloat: number; anchorOffsetPx: number } | null>(null);
  const pinchStateRef = useRef<{
    startDist: number;
    startZoom: number;
    anchorBarFloat: number;
    anchorOffsetPx: number;
  } | null>(null);
  const touchPanRef = useRef<{ lastX: number; lastY: number } | null>(null);
  const lastPriceTapMsRef = useRef<number>(0);
  const simPlanRef = useRef<{ open: number; targetClose: number; step: number } | null>(null);
  const simStepFnRef = useRef<() => void>(() => {});
  const alertedLiveBarsRef = useRef<Set<string>>(new Set());
  const lastKnownClosedIsoRef = useRef<Record<string, string>>({});
  const prevRolloverBucketRef = useRef<number | null>(null);
  const fetchLiveCisdBarsFnRef = useRef<
    (
      sym: TradingSymbol,
      tf: CisdTimeframe,
      opts?: { updateChart?: boolean; fresh?: boolean }
    ) => Promise<void>
  >(async () => {});
  const barsRef = useRef<M15CisdBar[]>(seriesState.bars);
  barsRef.current = seriesState.bars;
  const spec = SYMBOL_SPECS[symbol];

  useEffect(() => {
    const tfBucketSec = (CISD_TIMEFRAME_MAP[activeTimeframe]?.minutes || 30) * 60;
    const id = window.setInterval(() => {
      if (feedMode === 'live') {
        const xmSec = Math.floor(Date.now() / 1000) + getXmServerOffsetSec();
        const currBucket = Math.floor(xmSec / tfBucketSec);
        const prev = prevRolloverBucketRef.current;
        prevRolloverBucketRef.current = currBucket;
        if (prev !== null && currBucket !== prev) {
          void fetchLiveCisdBarsFnRef.current(symbol, activeTimeframe, {
            updateChart: true,
            fresh: true,
          });
        }
      } else {
        prevRolloverBucketRef.current = null;
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeTimeframe, feedMode, symbol]);

  const stopAudioAndTimer = () => {
    stop10SecondSound();
    if (countdownRef.current !== null) {
      window.clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    setSoundSecondsLeft(0);
  };

  useEffect(() => {
    return () => {
      stopAudioAndTimer();
      if (tickFlashTimerRef.current !== null) {
        window.clearTimeout(tickFlashTimerRef.current);
      }
    };
  }, []);

  const trigger10sSound = useCallback(
    (signal: 'BUY' | 'SELL', forcePlay = false) => {
      if (!soundEnabled && !forcePlay) return;
      unlockAudioAlert();
      stopAudioAndTimer();
      setSoundSecondsLeft(10);
      countdownRef.current = window.setInterval(() => {
        setSoundSecondsLeft((prev) => {
          if (prev <= 1) {
            if (countdownRef.current !== null) {
              window.clearInterval(countdownRef.current);
              countdownRef.current = null;
            }
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      play10SecondSound(signal === 'BUY' ? 'buy' : 'sell', () => {
        if (countdownRef.current !== null) {
          window.clearInterval(countdownRef.current);
          countdownRef.current = null;
        }
        setSoundSecondsLeft(0);
      });
    },
    [soundEnabled]
  );

  useEffect(() => {
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    void getExistingPushSubscription()
      .then((sub) => {
        if (
          sub ||
          (typeof window !== 'undefined' &&
            'Notification' in window &&
            Notification.permission === 'granted')
        ) {
          setMobileNotifyReady(true);
        }
      })
      .catch(() => {});
  }, []);

  const syncServerMonitorStatus = useCallback(async () => {
    try {
      const r = await fetch(`/api/monitor/status?symbol=${encodeURIComponent(symbol)}`);
      if (!r.ok) return;
      const data = await r.json();
      if (typeof data.m30CisdEnabled === 'boolean') {
        setServerM30CisdEnabled(data.m30CisdEnabled);
      }
      if (Array.isArray(data.symbols) && data.symbols.length > 0) {
        const validSyms = data.symbols
          .map((s: unknown) => String(s).toUpperCase())
          .filter((s: string): s is TradingSymbol =>
            s === 'US100' || s === 'BTCUSD' || s === 'XAUUSD'
          );
        if (validSyms.length > 0) {
          setServerMonitoredSymbols(validSyms);
          serverMonitoredSymbolsRef.current = validSyms;
        }
      }
      if (typeof data.subscribersCount === 'number') {
        setServerSubscribersCount(data.subscribersCount);
      }
      if (typeof data.lastCheckedAt === 'string') {
        setServerLastCheckedAt(data.lastCheckedAt);
      }
      const rawDir = data.m30CisdDirection ?? data.m15Direction;
      if (rawDir === 'both' || rawDir === 'buy_only' || rawDir === 'sell_only') {
        setDirectionFilter(rawDir);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [symbol]);

  const handleToggleServerMonitor = async () => {
    const nextEnabled = !serverM30CisdEnabled;
    setTogglingServerMonitor(true);
    try {
      const res = await fetch('/api/monitor/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          m30CisdEnabled: nextEnabled,
          cisdTimeframes: ['M30'],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setServerM30CisdEnabled(Boolean(data.m30CisdEnabled));
        if (typeof data.lastCheckedAt === 'string') {
          setServerLastCheckedAt(data.lastCheckedAt);
        }
      }
    } catch {
      // Ignore transient failure
    } finally {
      setTogglingServerMonitor(false);
    }
  };

  const handleEnableMobileNotify = async () => {
    unlockAudioAlert();
    setMobileNotifyBusy(true);
    setMobileNotifyHint(null);
    setMobileNotifySuccess(null);
    try {
      if (!serverM30CisdEnabled) {
        await fetch('/api/monitor/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            m30CisdEnabled: true,
            cisdTimeframes: ['M30'],
          }),
        }).catch(() => {});
        setServerM30CisdEnabled(true);
      }

      const sub = await subscribeDeviceToWebPush();
      setMobileNotifyReady(true);

      let pushedViaServer = false;
      try {
        await sendTestWebPush(sub.endpoint);
        pushedViaServer = true;
      } catch {
        pushedViaServer = false;
      }

      if (!pushedViaServer) {
        await showLocalMobileNotification({
          title: `เปิดแจ้งเตือน ${symbol} M30 CISD สำเร็จ`,
          body: `เซิร์ฟเวอร์เฝ้ากราฟ ${symbol} M30 อัตโนมัติพร้อมแจ้งเตือนเข้ามือถือเครื่องนี้แล้ว`,
          tag: `cisd-mobile-ready-${Date.now()}`,
          url: `/?tab=m30&tf=M30&symbol=${encodeURIComponent(symbol)}`,
        });
      }

      setMobileNotifySuccess(
        `เปิดแจ้งเตือนเข้ามือถือและทดสอบส่งข้อความสำเร็จแล้ว พร้อมรับสัญญาณ ${symbol} M30 CISD อัตโนมัติ`
      );
      void syncServerMonitorStatus();
    } catch (err: any) {
      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        setMobileNotifyReady(true);
        const shown = await showLocalMobileNotification({
          title: `เปิดแจ้งเตือน ${symbol} M30 CISD สำเร็จ`,
          body: `เซิร์ฟเวอร์เฝ้ากราฟ ${symbol} M30 อัตโนมัติพร้อมแจ้งเตือนเข้ามือถือเครื่องนี้แล้ว`,
          tag: `cisd-mobile-ready-${Date.now()}`,
          url: `/?tab=m30&tf=M30&symbol=${encodeURIComponent(symbol)}`,
        });
        if (shown) {
          setMobileNotifySuccess('ส่งแจ้งเตือนทดสอบเข้าอุปกรณ์นี้สำเร็จแล้ว');
        }
      } else {
        const insideIframe =
          typeof window !== 'undefined' && window.self !== window.top;
        setMobileNotifyHint(
          insideIframe
            ? 'หน้าเว็บกำลังเปิดอยู่ในกรอบพรีวิว (Chrome บล็อก Popup แจ้งเตือนในกรอบ) กรุณากด "เปิดเต็มจอในแท็บใหม่" ด้านล่าง แล้วกดปุ่มรับแจ้งเตือนอีกครั้ง'
            : err?.message ||
                'เบราว์เซอร์นี้ยังไม่อนุญาตแจ้งเตือน (แนะนำกดอนุญาต Notification หรือรับแจ้งเตือนผ่าน Telegram)'
        );
      }
    } finally {
      setMobileNotifyBusy(false);
    }
  };

  const handleTestSound = () => {
    unlockAudioAlert();
    setSoundEnabled(true);
    trigger10sSound('SELL', true);
  };

  const emitCisdAlert = useCallback(
    (
      sym: TradingSymbol,
      tf: CisdTimeframe,
      signal: 'BUY' | 'SELL',
      cisdLevel: number | null,
      closePrice: number,
      timeLabel: string,
      timestampIso: string,
      sourceTag: string,
      mode: 'live' | 'sim'
    ) => {
      if (alertsDisabled || tf !== 'M30') return;
      if (mode === 'live' && !serverMonitoredSymbolsRef.current.includes(sym)) return;
      const symSpec = SYMBOL_SPECS[sym];
      const timeStr = new Date(timestampIso).toLocaleString('th-TH', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      const conditionText =
        signal === 'SELL' ? 'ราคาปิดต่ำกว่าระดับ CISD' : 'ราคาปิดเหนือระดับ CISD';

      trigger10sSound(signal);

      const toastId = `${mode}-${tf}-${timestampIso}-${Date.now()}`;
      setAlertToast({
        id: toastId,
        mode,
        timeframe: tf,
        signal,
        price: closePrice,
        cisdLevel,
        telegramDelivered: false,
        telegramMissingToken: false,
        mobileDelivered: false,
      });

      void dispatchMobileSignalNotification({
        symbol: sym,
        timeframe: tf,
        strategy: 'CISD',
        signal,
        aoPrev: 0,
        aoCurr: 0,
        price: closePrice,
        cisdLevel,
        mode,
        timestampIso,
        prefix: customPrefix,
      }).then((result) => {
        setAlertToast((prev) =>
          prev && prev.id === toastId
            ? {
                ...prev,
                telegramDelivered: result.deliveredToTelegram,
                telegramMissingToken: Boolean(result.telegramMissingToken),
                telegramError: result.telegramError,
                mobileDelivered:
                  result.deliveredWebPushCount > 0 || result.localNotificationShown,
              }
            : prev
        );
      });

      onSignalDetectedRef.current({
        id: `${tf}-${sym}-${timestampIso}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: timeStr,
        symbol: sym,
        timeframe: tf,
        signal,
        aoPrev: cisdLevel ?? closePrice,
        aoCurr: closePrice,
        price: closePrice,
        pushStatus: sourceTag,
        note:
          cisdLevel !== null
            ? `${conditionText} (${cisdLevel.toFixed(symSpec.digits)})`
            : conditionText,
        syncedToSheet: false,
      });
    },
    [alertsDisabled, customPrefix, trigger10sSound]
  );

  useEffect(() => {
    if (alertsDisabled) return;
    void syncServerMonitorStatus();
    const id = window.setInterval(() => {
      void syncServerMonitorStatus();
    }, 10000);
    return () => window.clearInterval(id);
  }, [alertsDisabled, syncServerMonitorStatus]);

  const fetchLiveCisdBars = useCallback(
    async (
      targetSymbol: TradingSymbol,
      targetTf: CisdTimeframe,
      options?: { updateChart?: boolean; fresh?: boolean; showSpinner?: boolean }
    ) => {
      if (isFetchingLiveRef.current && !options?.fresh) return;
      isFetchingLiveRef.current = true;
      const updateChart = options?.updateChart ?? true;
      const freshParam = options?.fresh ? '&fresh=1' : '';
      const showSpinner = options?.showSpinner ?? false;
      if (updateChart && (showSpinner || barsRef.current.length === 0)) {
        setIsLoadingLive(true);
      }
      if (updateChart) {
        setLiveError(null);
      }
      try {
        const res = await fetch(
          `/api/market/cisd?symbol=${encodeURIComponent(targetSymbol)}&tf=${encodeURIComponent(
            targetTf
          )}${freshParam}`
        );
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.error || `ดึงข้อมูลกราฟจริง ${targetTf} ไม่สำเร็จ`);
        }
        const data = (await res.json()) as LiveM15FeedResponse;
        if (updateChart) {
          setSeriesState((prev) => {
            const prevLen = prev.bars.length;
            const nextLen = data.bars.length;
            if (prevLen > 0 && prevLen === nextLen) {
              const pLast = prev.bars[prevLen - 1];
              const nLast = data.bars[nextLen - 1];
              const pClosed = prev.bars[prevLen - 2];
              const nClosed = data.bars[nextLen - 2];
              if (
                pLast?.timestampIso === nLast?.timestampIso &&
                pLast?.close === nLast?.close &&
                pLast?.high === nLast?.high &&
                pLast?.low === nLast?.low &&
                pClosed?.timestampIso === nClosed?.timestampIso &&
                prev.segments.length === data.segments.length &&
                prev.latestBearCisdLevel === data.latestBearCisdLevel &&
                prev.latestBullCisdLevel === data.latestBullCisdLevel &&
                prev.currentTrend === (data.currentTrend ?? null)
              ) {
                return prev;
              }
            }
            return {
              bars: data.bars,
              segments: data.segments,
              latestBearCisdLevel: data.latestBearCisdLevel,
              latestBullCisdLevel: data.latestBullCisdLevel,
              currentTrend: data.currentTrend ?? null,
              lastSignalInfo: data.lastSignalInfo ?? null,
            };
          });
          setMarketState((prev) => (prev === data.marketState ? prev : data.marketState));
          if (data.feedProvider) {
            setFeedProvider((prev) => (prev === data.feedProvider ? prev : data.feedProvider!));
          }
          if (data.brokerSymbol) {
            setBrokerSymbolLabel((prev) => (prev === data.brokerSymbol ? prev : data.brokerSymbol!));
          }
        }

        // Closed bar is ALWAYS bars[length - 2]; also inspect [length - 3] if a 2s rollover jumped quickly
        if (!alertsDisabled && targetTf === 'M30') {
          const latestClosedBar = data.bars[data.bars.length - 2];
          const priorClosedBar = data.bars[data.bars.length - 3];
          if (latestClosedBar) {
            const closedKey = `${targetSymbol}:${targetTf}`;
            const prevClosedIso = lastKnownClosedIsoRef.current[closedKey];
            lastKnownClosedIsoRef.current[closedKey] = latestClosedBar.timestampIso;
            const isInitialSync = prevClosedIso === undefined;
            const isJustClosed =
              !isInitialSync && prevClosedIso !== latestClosedBar.timestampIso;
            const tfMinutes = CISD_TIMEFRAME_MAP[targetTf]?.minutes || 30;
            if (!isInitialSync) {
              const candidates = isJustClosed
                ? [priorClosedBar, latestClosedBar]
                : [latestClosedBar];

              for (const closedBar of candidates) {
                if (!closedBar || !closedBar.cisdSignal) continue;
                const barCloseMs =
                  new Date(closedBar.timestampIso).getTime() + tfMinutes * 60000;
                const closeAgeMinutes = (Date.now() - barCloseMs) / 60000;
                const withinTimingWindow =
                  closeAgeMinutes >= -0.3 && closeAgeMinutes <= 3.5;

                if (withinTimingWindow) {
                  const key = `${targetTf}-${targetSymbol}-${closedBar.timestampIso}-${closedBar.cisdSignal}`;
                  const shouldNotify =
                    directionFilter === 'both' ||
                    (directionFilter === 'buy_only' && closedBar.cisdSignal === 'BUY') ||
                    (directionFilter === 'sell_only' && closedBar.cisdSignal === 'SELL');

                  if (
                    shouldNotify &&
                    !alertedLiveBarsRef.current.has(key) &&
                    !globalAlertedCisdLiveBars.has(key)
                  ) {
                    alertedLiveBarsRef.current.add(key);
                    markGlobalAlertedCisdBar(key);
                    emitCisdAlert(
                      targetSymbol,
                      targetTf,
                      closedBar.cisdSignal,
                      closedBar.cisdLevel,
                      closedBar.close,
                      closedBar.timeLabel,
                      closedBar.timestampIso,
                      `Live ${targetTf} CISD`,
                      'live'
                    );
                  }
                }
              }
            }
          }
        }
      } catch (err: any) {
        if (updateChart) {
          setLiveError(err?.message || `เชื่อมต่อฟีดกราฟจริง ${targetTf} ไม่สำเร็จ`);
        }
      } finally {
        isFetchingLiveRef.current = false;
        if (updateChart) {
          setIsLoadingLive(false);
        }
      }
    },
    [alertsDisabled, directionFilter, emitCisdAlert]
  );

  fetchLiveCisdBarsFnRef.current = fetchLiveCisdBars;

  const fetchLiveTick = useCallback(async (targetSymbol: TradingSymbol) => {
    try {
      const res = await fetch(
        `/api/market/tick?symbol=${encodeURIComponent(targetSymbol)}`
      );
      if (!res.ok) return;
      const tick = (await res.json()) as {
        symbol: TradingSymbol;
        price: number;
        feedProvider?: 'xm_bridge' | 'cfd_ws' | 'yahoo_fallback';
        marketState: string;
        fetchedAt: string;
      };
      if (!Number.isFinite(tick.price) || tick.price <= 0) return;

      setMarketState((prev) => (prev === tick.marketState ? prev : tick.marketState));
      if (tick.feedProvider) {
        setFeedProvider((prev) => (prev === tick.feedProvider ? prev : tick.feedProvider!));
      }
      if (!isWebMode) {
        const nextTickStr = new Date(tick.fetchedAt).toLocaleTimeString('th-TH', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        });
        setLastTickTime((prev) => (prev === nextTickStr ? prev : nextTickStr));
      }

      setSeriesState((prev) => {
        if (prev.bars.length === 0) return prev;
        const lastIdx = prev.bars.length - 1;
        const lastBar = prev.bars[lastIdx];
        const nextHigh = Math.max(lastBar.high, tick.price);
        const nextLow = Math.min(lastBar.low, tick.price);
        if (
          tick.price === lastBar.close &&
          nextHigh === lastBar.high &&
          nextLow === lastBar.low
        ) {
          return prev;
        }
        if (!isWebMode && tick.price !== lastBar.close) {
          setTickFlash(tick.price > lastBar.close ? 'up' : 'down');
          if (tickFlashTimerRef.current !== null) {
            window.clearTimeout(tickFlashTimerRef.current);
          }
          tickFlashTimerRef.current = window.setTimeout(() => {
            setTickFlash(null);
          }, 700);
        }
        const updatedLast: M15CisdBar = {
          ...lastBar,
          close: tick.price,
          high: nextHigh,
          low: nextLow,
        };
        const nextBars = prev.bars.slice();
        nextBars[lastIdx] = updatedLast;
        return {
          ...prev,
          bars: nextBars,
        };
      });
    } catch {
      // Transient tick error; bar polling keeps state consistent
    }
  }, []);

  const fetchBridgeStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/mt5/bridge-status?symbol=${encodeURIComponent(symbol)}`);
      if (!res.ok) return;
      const status = (await res.json()) as XmBridgeStatusSnapshot;
      setXmBridgeStatus(status);
    } catch {
      // Ignore transient bridge status errors
    }
  }, [symbol]);

  useEffect(() => {
    void fetchBridgeStatus();
    const bridgeId = window.setInterval(() => {
      void fetchBridgeStatus();
    }, 4000);
    return () => window.clearInterval(bridgeId);
  }, [fetchBridgeStatus]);

  useEffect(() => {
    if (feedMode !== 'live') return;
    const pollCisd = (showSpinner = false) => {
      void fetchLiveCisdBars(symbol, activeTimeframe, {
        updateChart: true,
        showSpinner,
      });
    };
    pollCisd(true);
    const barPollId = window.setInterval(() => {
      pollCisd(false);
    }, 2000);
    const tickPollId = window.setInterval(() => {
      void fetchLiveTick(symbol);
    }, 2000);
    return () => {
      window.clearInterval(barPollId);
      window.clearInterval(tickPollId);
    };
  }, [feedMode, symbol, activeTimeframe, fetchLiveCisdBars, fetchLiveTick]);

  const handleChangeFeedMode = (nextMode: 'live' | 'sim') => {
    setIsPlaying(false);
    setFeedMode(nextMode);
    setHoveredIdx(null);
    setLiveError(null);
    simPlanRef.current = null;
    setSimTickStep(0);
    if (nextMode === 'sim') {
      setSeriesState(generateInitialCisdSeries(symbol, activeTimeframe));
      setMarketState('');
    }
  };

  const handleDirectionChange = async (nextDir: AlertDirection) => {
    setDirectionFilter(nextDir);
    try {
      await fetch('/api/monitor/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          m30CisdDirection: nextDir,
          m15Direction: nextDir,
        }),
      });
    } catch {
      // Non-blocking sync
    }
  };

  const triggerTickFlash = useCallback((prevClose: number, nextClose: number) => {
    if (nextClose === prevClose) return;
    setTickFlash(nextClose > prevClose ? 'up' : 'down');
    if (tickFlashTimerRef.current !== null) {
      window.clearTimeout(tickFlashTimerRef.current);
    }
    tickFlashTimerRef.current = window.setTimeout(() => {
      setTickFlash(null);
    }, 550);
  }, []);

  const notifyIfClosedBarTriggered = useCallback(
    (closedBar: M15CisdBar | undefined, sourceTag: string) => {
      if (!closedBar || !closedBar.cisdSignal) return;
      const shouldNotify =
        directionFilter === 'both' ||
        (directionFilter === 'buy_only' && closedBar.cisdSignal === 'BUY') ||
        (directionFilter === 'sell_only' && closedBar.cisdSignal === 'SELL');

      if (shouldNotify) {
        emitCisdAlert(
          symbol,
          activeTimeframe,
          closedBar.cisdSignal,
          closedBar.cisdLevel,
          closedBar.close,
          closedBar.timeLabel,
          closedBar.timestampIso,
          sourceTag,
          'sim'
        );
      }
    },
    [activeTimeframe, directionFilter, emitCisdAlert, symbol]
  );

  const advanceBar = (forceSignal?: 'BUY' | 'SELL') => {
    simPlanRef.current = null;
    setSimTickStep(0);
    const prevLast = barsRef.current[barsRef.current.length - 1];
    const nextResult = appendNextCisdBar(
      barsRef.current,
      symbol,
      forceSignal,
      activeTimeframe
    );
    barsRef.current = nextResult.bars;
    setSeriesState(nextResult);

    // Closed bar is ALWAYS bars[length - 2]; bars[length - 1] is the newly opened forming candle
    const latestClosed = nextResult.bars[nextResult.bars.length - 2];
    if (prevLast && latestClosed) {
      triggerTickFlash(prevLast.close, latestClosed.close);
    }
    notifyIfClosedBarTriggered(latestClosed, `Sim ${activeTimeframe} CISD`);
  };

  const stepSimTick = () => {
    const currentBars = barsRef.current;
    if (currentBars.length === 0) return;
    const openBar = currentBars[currentBars.length - 1];

    if (!simPlanRef.current) {
      const delta = planNextCisdCloseDelta(
        openBar.timestampIso,
        symbol,
        activeTimeframe
      );
      simPlanRef.current = {
        open: openBar.open,
        targetClose: openBar.open + delta,
        step: 1,
      };
    }

    const plan = simPlanRef.current;
    const delta = plan.targetClose - plan.open;

    if (plan.step < 4) {
      // Intrabar ticks (1..3): candle moves visibly, may pierce CISD while unclosed, NEVER alerts yet!
      const fraction = plan.step === 1 ? 0.36 : plan.step === 2 ? 1.12 : 0.88;
      const intrabarPrice = plan.open + delta * fraction;
      triggerTickFlash(openBar.close, intrabarPrice);
      const tickedResult = tickFormingCisdBar(currentBars, intrabarPrice, symbol, activeTimeframe);
      barsRef.current = tickedResult.bars;
      setSeriesState(tickedResult);
      setSimTickStep(plan.step);
      plan.step += 1;
      return;
    }

    // Tick 4 (Close Candle): lock final close, open next forming candle, and check ONLY the newly closed bar
    triggerTickFlash(openBar.close, plan.targetClose);
    const closedResult = finalizeCisdBarAndOpenNext(
      currentBars,
      plan.targetClose,
      symbol,
      activeTimeframe
    );
    barsRef.current = closedResult.bars;
    setSeriesState(closedResult);
    simPlanRef.current = null;
    setSimTickStep(0);

    const newlyClosedBar = closedResult.bars[closedResult.bars.length - 2];
    notifyIfClosedBarTriggered(newlyClosedBar, `Sim ${activeTimeframe} CISD`);
  };

  simStepFnRef.current = stepSimTick;

  useEffect(() => {
    if (feedMode !== 'sim' || !isPlaying) return;
    const timer = window.setInterval(() => {
      simStepFnRef.current();
    }, 280);
    return () => window.clearInterval(timer);
  }, [feedMode, isPlaying]);

  // Show up to 720 candles so users can swipe far back in history
  const visibleSliceCount = 720;
  const visibleStartIdx = Math.max(0, seriesState.bars.length - visibleSliceCount);
  const visibleBars = useMemo(
    () => seriesState.bars.slice(visibleStartIdx),
    [seriesState.bars, visibleStartIdx]
  );

  const visibleSegments = useMemo(() => {
    // Last bar (length - 1) is ALWAYS the open forming candle; never lock bold CISD line until closed!
    const lastClosedGlobalIdx = seriesState.bars.length - 2;

    return seriesState.segments
      .filter((seg) => {
        if (seg.triggeredIndex === null || seg.triggeredDirection === null) return false;
        if (seg.triggeredIndex > lastClosedGlobalIdx) return false;
        if (seg.triggeredIndex < visibleStartIdx) return false;
        if (directionFilter === 'sell_only' && seg.triggeredDirection !== 'SELL') return false;
        if (directionFilter === 'buy_only' && seg.triggeredDirection !== 'BUY') return false;
        return true;
      })
      .slice(-60)
      .map((seg) => ({
        ...seg,
        visStart: Math.max(0, seg.originIndex - visibleStartIdx),
        visTrigger: Math.min(
          visibleBars.length - 1,
          (seg.triggeredIndex ?? seg.endIndex) - visibleStartIdx
        ),
      }));
  }, [
    seriesState.segments,
    seriesState.bars.length,
    visibleStartIdx,
    visibleBars.length,
    directionFilter,
  ]);

  const openFormingBar = seriesState.bars[seriesState.bars.length - 1];
  const intrabarTestingDir: 'BUY' | 'SELL' | null =
    directionFilter !== 'buy_only' &&
    openFormingBar?.activeBearCisdLevel !== null &&
    openFormingBar?.activeBearCisdLevel !== undefined &&
    openFormingBar.close < openFormingBar.activeBearCisdLevel
      ? 'SELL'
      : directionFilter !== 'sell_only' &&
        openFormingBar?.activeBullCisdLevel !== null &&
        openFormingBar?.activeBullCisdLevel !== undefined &&
        openFormingBar.close > openFormingBar.activeBullCisdLevel
      ? 'BUY'
      : null;

  const activeWatchSegments = useMemo(() => {
    const out: Array<{
      id: string;
      direction: 'BUY' | 'SELL';
      level: number;
      visStart: number;
      visEnd: number;
      isTesting: boolean;
    }> = [];

    if (seriesState.latestBearCisdLevel !== null && directionFilter !== 'buy_only') {
      const seg = [...seriesState.segments]
        .reverse()
        .find(
          (s) =>
            s.kind === 'bearish_break' &&
            s.triggeredIndex === null &&
            s.level === seriesState.latestBearCisdLevel
        );
      out.push({
        id: seg?.id || `watch-bear-${seriesState.latestBearCisdLevel}`,
        direction: 'SELL',
        level: seriesState.latestBearCisdLevel,
        visStart: seg ? Math.max(0, seg.originIndex - visibleStartIdx) : Math.max(0, visibleBars.length - 8),
        visEnd: Math.max(0, visibleBars.length - 1),
        isTesting: intrabarTestingDir === 'SELL',
      });
    }

    if (seriesState.latestBullCisdLevel !== null && directionFilter !== 'sell_only') {
      const seg = [...seriesState.segments]
        .reverse()
        .find(
          (s) =>
            s.kind === 'bullish_break' &&
            s.triggeredIndex === null &&
            s.level === seriesState.latestBullCisdLevel
        );
      out.push({
        id: seg?.id || `watch-bull-${seriesState.latestBullCisdLevel}`,
        direction: 'BUY',
        level: seriesState.latestBullCisdLevel,
        visStart: seg ? Math.max(0, seg.originIndex - visibleStartIdx) : Math.max(0, visibleBars.length - 8),
        visEnd: Math.max(0, visibleBars.length - 1),
        isTesting: intrabarTestingDir === 'BUY',
      });
    }

    return out;
  }, [
    seriesState.latestBearCisdLevel,
    seriesState.latestBullCisdLevel,
    seriesState.segments,
    directionFilter,
    visibleStartIdx,
    visibleBars.length,
    intrabarTestingDir,
  ]);

  const chartMetrics = useMemo(() => {
    const fallbackStart = Math.max(0, visibleBars.length - 85);
    const fallbackEnd = Math.max(0, visibleBars.length - 1);
    const winStart = viewBarRange
      ? Math.max(0, Math.min(fallbackEnd, viewBarRange.start))
      : fallbackStart;
    const winEnd = viewBarRange
      ? Math.max(winStart, Math.min(fallbackEnd, viewBarRange.end))
      : fallbackEnd;
    const windowBars = visibleBars.slice(winStart, winEnd + 1);
    const sampleBars = windowBars.length >= 4 ? windowBars : visibleBars;
    const highs = sampleBars.map((b) => b.high);
    const lows = sampleBars.map((b) => b.low);
    for (const seg of visibleSegments) {
      if (seg.visTrigger >= winStart && seg.visStart <= winEnd) {
        highs.push(seg.level);
        lows.push(seg.level);
      }
    }
    if (winEnd >= Math.max(0, visibleBars.length - 12)) {
      for (const watch of activeWatchSegments) {
        highs.push(watch.level);
        lows.push(watch.level);
      }
    }
    const maxPrice = highs.length ? Math.max(...highs) : spec.basePrice + 10;
    const minPrice = lows.length ? Math.min(...lows) : spec.basePrice - 10;
    const span = maxPrice - minPrice || spec.stepSize;
    const baseTop = maxPrice + span * 0.24;
    const baseBottom = minPrice - span * 0.24;
    const mid = (baseTop + baseBottom) / 2;
    const halfSpan = Math.max(spec.stepSize, (baseTop - baseBottom) / 2);
    const effectiveHalfSpan = halfSpan / yZoom;
    const center = mid + yShift * (halfSpan * 2);
    return {
      priceTop: center + effectiveHalfSpan,
      priceBottom: center - effectiveHalfSpan,
    };
  }, [
    visibleBars,
    viewBarRange,
    visibleSegments,
    activeWatchSegments,
    spec.basePrice,
    spec.stepSize,
    yZoom,
    yShift,
  ]);

  const activeBarIdx =
    hoveredIdx !== null && visibleBars[hoveredIdx]
      ? hoveredIdx
      : Math.max(0, visibleBars.length - 1);

  const activeBar = visibleBars[activeBarIdx];

  const m30CandleForce = useMemo(() => {
    if (activeTimeframe !== 'M30' || visibleBars.length === 0) return null;
    return analyzeM15CandleForce(visibleBars, activeBarIdx);
  }, [activeTimeframe, visibleBars, activeBarIdx]);

  const latestClosedBar = visibleBars[visibleBars.length - 1];

  const displayTrend: 'BUY' | 'SELL' | null =
    seriesState.currentTrend ??
    seriesState.lastSignalInfo?.signal ??
    visibleSegments[visibleSegments.length - 1]?.triggeredDirection ??
    null;

  const detectedInVisible = visibleBars.filter((b, idx) => {
    if (idx === visibleBars.length - 1) return false;
    if (!b.cisdSignal) return false;
    if (directionFilter === 'sell_only') return b.cisdSignal === 'SELL';
    if (directionFilter === 'buy_only') return b.cisdSignal === 'BUY';
    return true;
  }).length;

  // Geometry matching MT5 Black Terminal Layout + pinned right price scale
  const SVG_SCALE = 0.78;
  const cssPriceAxisW = 68;
  const priceAxisSvgW = Math.round(cssPriceAxisW / SVG_SCALE);
  const priceH = isCombinedTop ? 310 : 420;
  const plotInnerH = priceH - 34;
  const xAxisY = priceH;
  const totalH = xAxisY + 26;
  const cssTotalH = Math.round(totalH * SVG_SCALE);

  const padL = 8;
  const padR = 4;
  const slotW = 7.6 * xZoom;
  const candleW = Math.max(2, Math.min(18, 4.6 * xZoom));
  const activeCandlesW = Math.max(1, visibleBars.length) * slotW;
  const rightWhitespaceW = 145;
  const minSvgW = Math.ceil(Math.max(280, viewportW) / SVG_SCALE);
  const plotLeft = padL;
  const plotRight = Math.max(minSvgW - padR, Math.round(padL + activeCandlesW + rightWhitespaceW));
  const svgW = plotRight + padR;
  const renderedSvgW = Math.round(svgW * SVG_SCALE);

  visibleBarsLenRef.current = visibleBars.length;
  const svgGeomRef = useRef({ plotLeft, slotW, svgW, plotInnerH });
  svgGeomRef.current = { plotLeft, slotW, svgW, plotInnerH };

  const syncViewBarRangeFromEl = useCallback((el: HTMLDivElement, forceImmediate = false) => {
    const totalBars = visibleBarsLenRef.current;
    if (totalBars === 0 || el.scrollWidth <= 0) return;

    if (!forceImmediate) {
      if (viewRangeSettleTimerRef.current !== null) {
        window.clearTimeout(viewRangeSettleTimerRef.current);
      }
      viewRangeSettleTimerRef.current = window.setTimeout(() => {
        viewRangeSettleTimerRef.current = null;
        const currEl = chartScrollRef.current;
        if (currEl) syncViewBarRangeFromEl(currEl, true);
      }, 120);
      return;
    }

    const { plotLeft: pL, slotW: sW, svgW: sWTotal } = svgGeomRef.current;
    const cssRatio = el.scrollWidth / sWTotal || SVG_SCALE;
    const svgLeft = el.scrollLeft / cssRatio;
    const svgRight = (el.scrollLeft + el.clientWidth) / cssRatio;
    let start = Math.max(0, Math.floor((svgLeft - (pL + 6)) / sW) - 2);
    let end = Math.min(totalBars - 1, Math.ceil((svgRight - (pL + 6)) / sW) + 2);
    if (end - start < 14) {
      start = Math.max(0, totalBars - 85);
      end = Math.max(0, totalBars - 1);
    }
    setViewBarRange((prev) => {
      if (prev && prev.start === start && prev.end === end) {
        return prev;
      }
      return { start, end };
    });
  }, []);

  useEffect(() => {
    return () => {
      if (viewRangeSettleTimerRef.current !== null) {
        window.clearTimeout(viewRangeSettleTimerRef.current);
      }
      if (pinchRafRef.current !== null) {
        window.cancelAnimationFrame(pinchRafRef.current);
      }
      if (freePanRafRef.current !== null) {
        window.cancelAnimationFrame(freePanRafRef.current);
      }
      if (yZoomRafRef.current !== null) {
        window.cancelAnimationFrame(yZoomRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = chartScrollRef.current;
    if (!el) return;
    const updateW = () => {
      const w = el.clientWidth;
      if (w > 0) setViewportW(w);
    };
    updateW();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateW);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateW);
    return () => window.removeEventListener('resize', updateW);
  }, []);

  const applyHorizontalZoom = useCallback(
    (nextZoomRaw: number, anchorOffsetPx?: number) => {
      const el = chartScrollRef.current;
      const nextZoom = Math.max(0.25, Math.min(3.5, Number(nextZoomRaw.toFixed(4))));
      if (Math.abs(nextZoom - xZoomRef.current) < 0.0005) return;
      if (el && el.scrollWidth > 0) {
        const offsetPx = anchorOffsetPx ?? el.clientWidth * 0.5;
        const { plotLeft: pL, slotW: sW, svgW: sWTotal } = svgGeomRef.current;
        const cssRatio = el.scrollWidth / sWTotal;
        const svgXAtAnchor = (el.scrollLeft + offsetPx) / cssRatio;
        const barFloat = (svgXAtAnchor - (pL + 6)) / sW - 0.5;
        pendingZoomAnchorRef.current = { barFloat, anchorOffsetPx: offsetPx };
      }
      userPannedChartRef.current = true;
      setXZoom(nextZoom);
    },
    []
  );

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    if (!anchor) return;
    pendingZoomAnchorRef.current = null;
    const el = chartScrollRef.current;
    if (!el || el.scrollWidth <= 0) return;
    const newSvgX = plotLeft + 6 + (anchor.barFloat + 0.5) * slotW;
    const newCssX = (newSvgX / svgW) * el.scrollWidth;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const targetScroll = Math.max(0, Math.min(maxScroll, Math.round(newCssX - anchor.anchorOffsetPx)));
    expectedAutoScrollRef.current = targetScroll;
    el.scrollLeft = targetScroll;
    syncViewBarRangeFromEl(el, true);
  }, [xZoom, renderedSvgW, svgW, slotW, plotLeft, syncViewBarRangeFromEl]);

  useEffect(() => {
    const el = chartScrollRef.current;
    if (!el) return;

    let activeTouchMoveAttached = false;

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStateRef.current) {
        if (e.cancelable) e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        const rect = el.getBoundingClientRect();
        const midOffsetPx = (t0.clientX + t1.clientX) / 2 - rect.left;
        const nextZoom = Math.max(
          0.25,
          Math.min(
            3.5,
            Number((pinchStateRef.current.startZoom * (dist / pinchStateRef.current.startDist)).toFixed(4))
          )
        );
        pendingPinchStateRef.current = {
          nextZoom,
          barFloat: pinchStateRef.current.anchorBarFloat,
          anchorOffsetPx: midOffsetPx,
        };
        if (pinchRafRef.current === null) {
          pinchRafRef.current = window.requestAnimationFrame(() => {
            pinchRafRef.current = null;
            const p = pendingPinchStateRef.current;
            if (!p) return;
            pendingZoomAnchorRef.current = {
              barFloat: p.barFloat,
              anchorOffsetPx: p.anchorOffsetPx,
            };
            setXZoom(p.nextZoom);
          });
        }
      } else if (e.touches.length === 1 && freePanRef.current && touchPanRef.current) {
        if (e.cancelable) e.preventDefault();
        const tx = e.touches[0].clientX;
        const ty = e.touches[0].clientY;
        const dx = tx - touchPanRef.current.lastX;
        const dy = ty - touchPanRef.current.lastY;
        touchPanRef.current = { lastX: tx, lastY: ty };
        userPannedChartRef.current = true;
        el.scrollLeft -= dx;
        syncViewBarRangeFromEl(el, false);
        if (dy !== 0) {
          const deltaShift = dy / (svgGeomRef.current.plotInnerH * SVG_SCALE) / yZoomRef.current;
          pendingYShiftDeltaRef.current += deltaShift;
          if (freePanRafRef.current === null) {
            freePanRafRef.current = window.requestAnimationFrame(() => {
              freePanRafRef.current = null;
              const acc = pendingYShiftDeltaRef.current;
              pendingYShiftDeltaRef.current = 0;
              if (acc !== 0) {
                setYShift((s) => Math.max(-2.5, Math.min(2.5, s + acc)));
              }
            });
          }
        }
      }
    };

    const ensureTouchMoveAttached = () => {
      if (!activeTouchMoveAttached) {
        el.addEventListener('touchmove', handleTouchMove, { passive: false });
        activeTouchMoveAttached = true;
      }
    };

    const detachTouchMoveIfIdle = () => {
      if (activeTouchMoveAttached && !freePanRef.current) {
        el.removeEventListener('touchmove', handleTouchMove);
        activeTouchMoveAttached = false;
      }
    };

    if (freePanMode) {
      ensureTouchMoveAttached();
    }

    const handleTouchStart = (e: TouchEvent) => {
      expectedAutoScrollRef.current = null;
      if (e.touches.length === 2) {
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        const rect = el.getBoundingClientRect();
        const midOffsetPx = (t0.clientX + t1.clientX) / 2 - rect.left;
        const { plotLeft: pL, slotW: sW, svgW: sWTotal } = svgGeomRef.current;
        const cssRatio = el.scrollWidth / sWTotal || SVG_SCALE;
        const svgX = (el.scrollLeft + midOffsetPx) / cssRatio;
        const barFloat = (svgX - (pL + 6)) / sW - 0.5;
        pinchStateRef.current = {
          startDist: Math.max(10, dist),
          startZoom: xZoomRef.current,
          anchorBarFloat: barFloat,
          anchorOffsetPx: midOffsetPx,
        };
        touchPanRef.current = null;
        userPannedChartRef.current = true;
        ensureTouchMoveAttached();
      } else if (e.touches.length === 1 && freePanRef.current) {
        touchPanRef.current = {
          lastX: e.touches[0].clientX,
          lastY: e.touches[0].clientY,
        };
        ensureTouchMoveAttached();
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStateRef.current = null;
        detachTouchMoveIfIdle();
      }
      if (e.touches.length === 0) {
        touchPanRef.current = null;
      } else if (e.touches.length === 1 && freePanRef.current) {
        touchPanRef.current = {
          lastX: e.touches[0].clientX,
          lastY: e.touches[0].clientY,
        };
      }
    };

    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.cancelable) e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursorOffsetPx = e.clientX - rect.left;
      const factor = Math.exp(-e.deltaY * 0.008);
      applyHorizontalZoom(xZoomRef.current * factor, cursorOffsetPx);
    };

    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    el.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      if (activeTouchMoveAttached) {
        el.removeEventListener('touchmove', handleTouchMove);
      }
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchEnd);
      el.removeEventListener('wheel', handleWheel);
    };
  }, [applyHorizontalZoom, freePanMode, syncViewBarRangeFromEl]);

  useEffect(() => {
    userPannedChartRef.current = false;
    setYZoom(1);
    setYShift(0);
    setViewBarRange(null);
  }, [activeTimeframe, feedMode, symbol]);

  useEffect(() => {
    setHoveredIdx(null);
    setLiveError(null);
    simPlanRef.current = null;
    setSimTickStep(0);
    setFeedProvider(null);
    setBrokerSymbolLabel('');
    setSeriesState(generateInitialCisdSeries(symbol, activeTimeframe));
  }, [symbol, activeTimeframe]);

  useEffect(() => {
    const container = chartScrollRef.current;
    if (!container || userPannedChartRef.current || visibleBars.length === 0) return;

    const rafId = window.requestAnimationFrame(() => {
      const el = chartScrollRef.current;
      if (!el || userPannedChartRef.current) return;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 0) {
        expectedAutoScrollRef.current = null;
        syncViewBarRangeFromEl(el, true);
        return;
      }
      const { plotLeft: pL, slotW: sW, svgW: sWTotal } = svgGeomRef.current;
      const latestCandleSvgX =
        pL + 6 + Math.max(0, visibleBars.length - 1) * sW + sW / 2;
      const latestCandlePx = (latestCandleSvgX / sWTotal) * el.scrollWidth;
      const targetScroll = Math.max(
        0,
        Math.min(maxScroll, Math.round(latestCandlePx - el.clientWidth * 0.62))
      );
      expectedAutoScrollRef.current = targetScroll;
      el.scrollLeft = targetScroll;
      syncViewBarRangeFromEl(el, true);
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [activeTimeframe, feedMode, isWebMode, visibleBars.length, viewportW, syncViewBarRangeFromEl]);

  const candlePaths = useMemo(() => {
    const bullWicks: string[] = [];
    const bearWicks: string[] = [];
    const bullBodies: string[] = [];
    const bearBodies: string[] = [];
    const span = chartMetrics.priceTop - chartMetrics.priceBottom || 1;
    const scaleY = (priceH - 34) / span;
    const cwStr = candleW.toFixed(1);
    const halfCw = candleW / 2;

    for (let idx = 0; idx < visibleBars.length; idx++) {
      const bar = visibleBars[idx];
      const xCenter = plotLeft + 6 + idx * slotW + slotW / 2;
      const xStr = xCenter.toFixed(1);
      const bxStr = (xCenter - halfCw).toFixed(1);
      const yHigh = 18 + (chartMetrics.priceTop - bar.high) * scaleY;
      const yLow = 18 + (chartMetrics.priceTop - bar.low) * scaleY;
      const yOpen = 18 + (chartMetrics.priceTop - bar.open) * scaleY;
      const yClose = 18 + (chartMetrics.priceTop - bar.close) * scaleY;
      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
      const wickCmd = `M${xStr},${yHigh.toFixed(1)}V${yLow.toFixed(1)}`;
      const bodyCmd = `M${bxStr},${bodyTop.toFixed(1)}h${cwStr}v${bodyH.toFixed(1)}h-${cwStr}Z`;
      if (bar.close >= bar.open) {
        bullWicks.push(wickCmd);
        bullBodies.push(bodyCmd);
      } else {
        bearWicks.push(wickCmd);
        bearBodies.push(bodyCmd);
      }
    }
    return {
      bullWicksD: bullWicks.join(''),
      bearWicksD: bearWicks.join(''),
      bullBodiesD: bullBodies.join(''),
      bearBodiesD: bearBodies.join(''),
    };
  }, [visibleBars, plotLeft, slotW, candleW, priceH, chartMetrics]);

  const xTicks = useMemo(() => {
    const tickStep = xZoom < 0.65 ? 32 : xZoom > 1.5 ? 12 : 20;
    const ticks: Array<{ key: string; xCenter: number; label: string }> = [];
    for (let idx = 4; idx < visibleBars.length; idx += tickStep) {
      const bar = visibleBars[idx];
      ticks.push({
        key: `xtick-${bar.timestampIso}-${idx}`,
        xCenter: plotLeft + 6 + idx * slotW + slotW / 2,
        label: formatMt5AxisDate(bar.timestampIso, activeTimeframe),
      });
    }
    return ticks;
  }, [visibleBars, xZoom, plotLeft, slotW, activeTimeframe]);

  const priceToY = (p: number) => {
    const ratio =
      (chartMetrics.priceTop - p) / (chartMetrics.priceTop - chartMetrics.priceBottom);
    return 18 + ratio * (priceH - 34);
  };

  const latestCloseY = priceToY(latestClosedBar.close);
  const priceTickRatios = [0.06, 0.21, 0.36, 0.51, 0.66, 0.81, 0.94];
  const priceClipId = `m15-price-clip-${activeTimeframe}-${isCombinedTop ? 'top' : 'full'}`;

  return (
    <section className={isCombinedTop ? 'space-y-3' : 'space-y-6'}>
      {/* Compact Visual Brand Card (Studio/Preview mode only; hidden on deployed live web) */}
      {!isWebMode && (
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] text-slate-900 dark:text-slate-100 shadow-xs">
          <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-4">
            <div className="flex items-center gap-3.5">
              <img
                src={nbgLogoImg}
                alt="โลโก้ NBG"
                referrerPolicy="no-referrer"
                className="h-12 w-12 shrink-0 rounded-xl bg-[#2b0a6b] object-cover ring-1 ring-purple-400/40 dark:ring-purple-500/40 shadow-xs"
              />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                    {alertsDisabled ? `NBG · กราฟ ${activeTimeframe}` : 'NBG'}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ${
                      alertsDisabled
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 ring-sky-200 dark:ring-sky-500/30'
                        : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 ring-emerald-200 dark:ring-emerald-500/30'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full animate-pulse ${
                        alertsDisabled ? 'bg-sky-500' : 'bg-emerald-500'
                      }`}
                    />
                    {alertsDisabled ? `${activeTimeframe} ดูกราฟ (ไม่แจ้งเตือน)` : 'LIVE'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {alertsDisabled
                    ? `อัปเดตกราฟ ${symbol} ${activeTimeframe} แบบ Real-Time ทุก 2 วินาที (ปิดการแจ้งเตือนเฉพาะหน้านี้)`
                    : `สแกน ${symbol} M30 CISD + M5 WPR(14) ทุก 2 วินาที · ส่งแจ้งเตือน Telegram (8217822307) & มือถือ`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 font-mono tabular-nums">
              <span className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5">
                {spec.brokerLabel} · {activeTimeframe}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Control Toolbar (Studio/sim mode only; hidden on live web) */}
      {!isWebMode && (
      <div className="flex flex-col gap-3.5 rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3.5">
          {/* Live vs Sim Switch */}
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-900 p-1">
            <button
              type="button"
              onClick={() => handleChangeFeedMode('live')}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md px-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                feedMode === 'live'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Radio className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              กราฟจริง {activeTimeframe}
            </button>
            {!isWebMode && (
              <button
                type="button"
                onClick={() => handleChangeFeedMode('sim')}
                className={`h-9 rounded-md px-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  feedMode === 'sim'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                จำลอง {activeTimeframe}
              </button>
            )}
          </div>

          {/* Unboxed Asset Metadata (hidden on live web mode) */}
          {!isWebMode && (
            <div className="flex items-center gap-2 text-[13px] text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-900 dark:text-slate-100">{symbol}</span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="font-medium text-amber-700 dark:text-amber-400">{activeTimeframe} · CISD</span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="text-slate-500 dark:text-slate-400">
                {alertsDisabled ? 'ดูแนวโน้มอย่างเดียว (ปิดแจ้งเตือน)' : spec.label}
              </span>
            </div>
          )}

          {onOpenStatusWindow && !isWebMode && (
            <button
              type="button"
              onClick={onOpenStatusWindow}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-950/50 px-3 text-xs font-semibold text-blue-700 dark:text-blue-300 whitespace-nowrap shrink-0 transition-colors hover:bg-blue-100 dark:hover:bg-blue-900/60"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              สถานะ H4/M30
            </button>
          )}
        </div>

        {(!isWebMode || feedMode === 'sim' || (!alertsDisabled && soundSecondsLeft > 0)) && (
          <div className="flex flex-wrap items-center gap-2">
            {!alertsDisabled && !isWebMode && (
              <select
                aria-label="ทิศทางแจ้งเตือน CISD"
                value={directionFilter}
                onChange={(e) => void handleDirectionChange(e.target.value as AlertDirection)}
                className="h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-[13px] font-medium text-slate-700 dark:text-slate-200 focus:border-blue-600 focus:outline-none"
              >
                <option value="both">เตือนทั้งขาขึ้น & ขาลง</option>
                <option value="sell_only">เฉพาะปิดต่ำกว่า CISD (SELL)</option>
                <option value="buy_only">เฉพาะปิดเหนือ CISD (BUY)</option>
              </select>
            )}

            {feedMode === 'live' ? (
              !isWebMode && (
                <button
                  type="button"
                  onClick={() =>
                    void fetchLiveCisdBars(symbol, activeTimeframe, {
                      updateChart: true,
                      fresh: true,
                    })
                  }
                  disabled={isLoadingLive}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-[13px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isLoadingLive ? 'animate-spin' : ''}`}
                  />
                  รีเฟรชกราฟจริง
                </button>
              )
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => advanceBar('BUY')}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-[13px] font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-emerald-700"
                >
                  <ArrowUpRight className="h-4 w-4" />
                  ทดสอบปิดเหนือ CISD
                </button>

                <button
                  type="button"
                  onClick={() => advanceBar('SELL')}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-[13px] font-medium text-slate-950 whitespace-nowrap shrink-0 transition-colors hover:bg-amber-400"
                >
                  <ArrowDownRight className="h-4 w-4" />
                  ทดสอบปิดต่ำกว่า CISD
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (!alertsDisabled) unlockAudioAlert();
                    setIsPlaying((p) => !p);
                  }}
                  className={`inline-flex h-10 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    isPlaying
                      ? 'bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-700'
                      : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {isPlaying ? 'หยุด' : 'เล่น'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (!alertsDisabled) unlockAudioAlert();
                    advanceBar();
                  }}
                  aria-label={`แท่งถัดไป ${activeTimeframe}`}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-[13px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  ถัดไป
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    simPlanRef.current = null;
                    setSimTickStep(0);
                    stopAudioAndTimer();
                    setSeriesState(generateInitialCisdSeries(symbol, activeTimeframe));
                  }}
                  aria-label={`รีเซ็ตกราฟ ${activeTimeframe}`}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              </>
            )}

            {!alertsDisabled && !isWebMode && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioAlert();
                    if (soundEnabled) stopAudioAndTimer();
                    setSoundEnabled((s) => !s);
                  }}
                  aria-label="สลับเสียงเตือน 10 วินาที"
                  className={`inline-flex h-10 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    soundEnabled
                      ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900/50 text-slate-500 dark:text-slate-500'
                  }`}
                >
                  {soundEnabled ? (
                    <Volume2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  ) : (
                    <VolumeX className="h-4 w-4" />
                  )}
                  เสียง 10 วิ
                </button>

                <button
                  type="button"
                  onClick={handleTestSound}
                  aria-label="ทดสอบเสียงเตือน"
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50/70 dark:bg-blue-950/50 px-3.5 text-[13px] font-medium text-blue-700 dark:text-blue-300 whitespace-nowrap shrink-0 transition-colors hover:bg-blue-100 dark:hover:bg-blue-900/60"
                >
                  <Bell className="h-3.5 w-3.5" />
                  ทดสอบเสียง
                </button>

                <button
                  type="button"
                  onClick={() => void handleEnableMobileNotify()}
                  disabled={mobileNotifyBusy}
                  aria-label="เปิดแจ้งเตือนเข้ามือถือ"
                  className={`inline-flex h-10 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-60 ${
                    mobileNotifyReady
                      ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <Smartphone className="h-3.5 w-3.5" />
                  {mobileNotifyReady ? 'แจ้งเตือนมือถือ (เปิด)' : 'แจ้งเตือนเข้ามือถือ'}
                </button>

                <button
                  type="button"
                  onClick={onGoToTelegram}
                  aria-label="เปิดหน้าเชื่อมต่อ Telegram"
                  className={`inline-flex h-10 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    telegramSyncedReady
                      ? 'border-sky-200 dark:border-sky-500/30 bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60'
                      : 'border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60'
                  }`}
                >
                  <Send className="h-3.5 w-3.5" />
                  {telegramSyncedReady ? 'Telegram (เชื่อมต่อแล้ว)' : 'เชื่อมต่อ Telegram'}
                </button>
              </>
            )}

            {!alertsDisabled && soundSecondsLeft > 0 && (
              <button
                type="button"
                onClick={stopAudioAndTimer}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 text-[13px] font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-amber-700"
              >
                <Square className="h-3.5 w-3.5" />
                หยุด ({soundSecondsLeft}s)
              </button>
            )}
          </div>
        )}
      </div>
      )}

      {!alertsDisabled && !isWebMode && telegramSyncedReady === false && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/45 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              <strong>ยังไม่ได้ใส่ Telegram Bot Token บนเซิร์ฟเวอร์</strong> (แชท{' '}
              <span className="font-mono font-semibold">8217822307</span> พร้อมรับข้อความแล้ว — กรุณาบันทึก Bot Token 1 ครั้งเพื่อให้แจ้งเตือนจริงทั้งกราฟจริงและจำลอง)
            </span>
          </div>
          <button
            type="button"
            onClick={onGoToTelegram}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-700"
          >
            <Send className="h-3.5 w-3.5" />
            ใส่ Bot Token ทันที
          </button>
        </div>
      )}

      {alertToast && (
        <div
          className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs shadow-xs ${
            alertToast.signal === 'BUY'
              ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-950 dark:text-emerald-100'
              : 'border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/45 text-amber-950 dark:text-amber-100'
          }`}
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 font-semibold text-[13px]">
              {alertToast.signal === 'BUY' ? (
                <ArrowUpRight className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
              ) : (
                <ArrowDownRight className="h-4 w-4 text-amber-700 dark:text-amber-400" />
              )}
              <span>
                {alertToast.mode === 'sim' ? '[จำลอง] ' : '[กราฟจริง] '}
                {symbol} · CISD {alertToast.timeframe} {alertToast.signal} · ราคาปิด {alertToast.price.toFixed(spec.digits)}
                {alertToast.cisdLevel !== null ? ` (CISD ${alertToast.cisdLevel.toFixed(spec.digits)})` : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1">
                {alertToast.telegramDelivered ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    <span className="text-sky-800 dark:text-sky-300 font-medium">
                      ส่งเข้า Telegram (8217822307) แล้ว
                    </span>
                  </>
                ) : alertToast.telegramMissingToken ? (
                  <button
                    type="button"
                    onClick={onGoToTelegram}
                    className="inline-flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-400 underline"
                  >
                    <AlertCircle className="h-3.5 w-3.5" />
                    ยังไม่ได้ใส่ Bot Token (คลิกเพื่อตั้งค่า Telegram)
                  </button>
                ) : (
                  <span className="text-slate-600 dark:text-slate-400">
                    {alertToast.telegramError || 'กำลังส่งเข้า Telegram...'}
                  </span>
                )}
              </span>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300">
                <Smartphone className="h-3.5 w-3.5" />
                {alertToast.mobileDelivered
                  ? 'เด้งแจ้งเตือนมือถือแล้ว'
                  : 'เสียงเตือน 10 วิทำงานแล้ว (กด "แจ้งเตือนเข้ามือถือ" เพื่อรับ Popup)'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAlertToast(null)}
            aria-label="ปิดการแจ้งเตือน"
            className="rounded p-1 text-slate-500 dark:text-slate-400 hover:bg-black/5 dark:hover:bg-white/10 hover:text-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {mobileNotifyHint && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/45 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
          {mobileNotifyHint}
        </div>
      )}

      {liveError && feedMode === 'live' && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/45 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">
          {liveError}
        </div>
      )}

      {/* Full-Width Modern Dark CISD Chart */}
      <div
        className={
          isCombinedTop
            ? 'flex flex-col rounded-t-2xl rounded-b-none border border-slate-800/90 border-b border-b-slate-800 bg-[#0a101d] p-3 sm:p-4 text-slate-200 shadow-sm'
            : 'flex flex-col rounded-2xl border border-slate-800/90 bg-[#0a101d] p-3 sm:p-4 text-slate-200 shadow-sm'
        }
      >
          {/* Top Readout Strip with Top-Right Timeframe & Trend Badge */}
          <div className="mb-2.5 flex items-start justify-between gap-2.5 border-b border-slate-800/75 px-1 pb-2.5 text-xs">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-sky-400">
                  {spec.brokerLabel} · {activeTimeframe} · CISD
                </span>
              </div>
              {feedMode === 'live' && (
                <div className="flex items-center gap-1.5 text-slate-300">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      marketState === 'MARKET CLOSED'
                        ? 'bg-slate-500'
                        : 'bg-emerald-400 animate-pulse'
                    }`}
                  />
                  <span className="truncate">
                    {marketState === 'MARKET CLOSED'
                      ? 'ตลาดปิด (ล่าสุด)'
                      : feedProvider === 'xm_bridge'
                      ? `XM MT5 Live Bridge · สด 2 วิ${lastTickTime ? ` · ${lastTickTime}` : ''}`
                      : feedProvider === 'cfd_ws'
                      ? `MT5 Forex CFD (${spec.label}${brokerSymbolLabel ? ` · ${brokerSymbolLabel}` : ''}) · สด 2 วิ${
                          lastTickTime ? ` · ${lastTickTime}` : ''
                        }`
                      : `MT5 เรียลไทม์ (2s)${lastTickTime ? ` · ${lastTickTime}` : ''}`}
                  </span>
                </div>
              )}
              {feedMode === 'sim' && (
                <div className="flex items-center gap-1.5 text-slate-300">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      isPlaying ? 'bg-amber-400 animate-pulse' : 'bg-slate-500'
                    }`}
                  />
                  <span>
                    {isPlaying
                      ? `จำลองกำลังวิ่ง (${Math.max(1, simTickStep)}/4 รอปิดแท่ง)`
                      : 'โหมดจำลอง'}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] tabular-nums">
                <span className="text-slate-400">{activeBar.timeLabel}</span>
                <span className="hidden sm:inline text-slate-400">
                  O {activeBar.open.toFixed(spec.digits)} · H {activeBar.high.toFixed(spec.digits)} · L {activeBar.low.toFixed(spec.digits)}
                </span>
                <span
                  className={`font-medium transition-colors ${
                    tickFlash === 'up'
                      ? 'text-sky-300'
                      : tickFlash === 'down'
                      ? 'text-rose-400'
                      : 'text-sky-400'
                  }`}
                >
                  C {activeBar.close.toFixed(spec.digits)}
                </span>
                {intrabarTestingDir && hoveredIdx === null && (
                  <span className="font-semibold text-amber-300">
                    ทะลุ CISD รอปิดแท่ง...
                  </span>
                )}
                {activeBar.closedBelowCisd && (
                  <span className="font-semibold text-orange-400">
                    ปิดต่ำกว่า CISD
                  </span>
                )}
                {activeBar.closedAboveCisd && (
                  <span className="font-semibold text-emerald-400">
                    ปิดเหนือ CISD
                  </span>
                )}
              </div>
            </div>

            {/* Top-Right Timeframe + Trend Badge + M15-Only Bar-by-Bar Winner Pill */}
            <div className="flex shrink-0 flex-col items-end gap-1.5 pt-0.5">
              <div className="flex items-center gap-2">
                <span className="font-sans text-[20px] sm:text-[22px] font-bold leading-none tracking-tight text-amber-300">
                  {activeTimeframe}
                </span>
                {displayTrend === 'BUY' ? (
                  <span className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/45 bg-emerald-500/18 px-3 py-1.5 text-[13px] sm:text-sm font-bold leading-none text-emerald-300 shadow-[0_0_16px_-6px_rgba(52,211,153,0.45)]">
                    <ArrowUp className="h-4 w-4 stroke-[2.5]" />
                    <span>ขาขึ้น</span>
                  </span>
                ) : displayTrend === 'SELL' ? (
                  <span className="inline-flex items-center gap-1 rounded-xl border border-orange-400/45 bg-orange-500/18 px-3 py-1.5 text-[13px] sm:text-sm font-bold leading-none text-orange-300 shadow-[0_0_16px_-6px_rgba(251,146,60,0.45)]">
                    <ArrowDown className="h-4 w-4 stroke-[2.5]" />
                    <span>ขาลง</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-xl border border-slate-700/80 bg-slate-800/80 px-3 py-1.5 text-xs font-bold leading-none text-slate-300">
                    รอแนว
                  </span>
                )}
              </div>

              {activeTimeframe === 'M30' && m30CandleForce && (
                <div className="flex flex-col items-end gap-1">
                  <div
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] sm:text-xs leading-none shadow-xs ${
                      m30CandleForce.winner === 'BUY'
                        ? 'border-emerald-400/40 bg-emerald-950/60 text-emerald-300'
                        : m30CandleForce.winner === 'SELL'
                        ? 'border-rose-400/45 bg-rose-950/65 text-rose-300'
                        : 'border-slate-700/80 bg-slate-800/75 text-slate-300'
                    }`}
                  >
                    <span className="font-medium text-slate-200">แท่ง/แท่ง:</span>
                    {m30CandleForce.winner === 'BUY' && (
                      <ArrowUp className="h-3 w-3 shrink-0 stroke-[2.75]" />
                    )}
                    {m30CandleForce.winner === 'SELL' && (
                      <ArrowDown className="h-3 w-3 shrink-0 stroke-[2.75]" />
                    )}
                    <span className="font-bold">{m30CandleForce.winnerLabel}</span>
                    <span className="font-semibold tabular-nums">
                      {m30CandleForce.pct}%
                    </span>
                  </div>
                  <span className="text-right text-[11px] font-medium leading-none text-slate-400">
                    {m30CandleForce.reason}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* MT5 Zoom / Vertical Stretch / Free-Pan Toolbar */}
          <div className="mb-2 flex flex-wrap items-center gap-2 px-1">
            <div className="inline-flex items-center rounded-xl border border-slate-700/70 bg-[#111a2e] p-0.5 text-xs text-slate-200">
              <button
                type="button"
                onClick={() => applyHorizontalZoom(xZoom / 1.22)}
                aria-label={`ซูมออก ${activeTimeframe}`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800/80 hover:text-white active:scale-95 transition-colors"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => applyHorizontalZoom(DEFAULT_X_ZOOM)}
                title="รีเซ็ตซูมแนวนอน"
                className="px-2 text-[11px] font-medium text-slate-300 hover:text-white"
              >
                ซูม
              </button>
              <button
                type="button"
                onClick={() => applyHorizontalZoom(xZoom * 1.22)}
                aria-label={`ซูมเข้า ${activeTimeframe}`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800/80 hover:text-white active:scale-95 transition-colors"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="inline-flex items-center rounded-xl border border-slate-700/70 bg-[#111a2e] p-0.5 text-xs text-slate-200">
              <button
                type="button"
                onClick={() =>
                  setYZoom((z) => Math.max(0.35, Number((z / 1.2).toFixed(3))))
                }
                aria-label={`ลดความสูงแนวตั้ง ${activeTimeframe}`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800/80 hover:text-white active:scale-95 transition-colors"
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setYZoom(1);
                  setYShift(0);
                }}
                title="รีเซ็ต Auto แนวตั้ง"
                className={`px-2 text-[11px] font-medium transition-colors ${
                  Math.abs(yZoom - 1) > 0.02 || Math.abs(yShift) > 0.01
                    ? 'text-sky-300 hover:text-sky-200'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                สูง
              </button>
              <button
                type="button"
                onClick={() =>
                  setYZoom((z) => Math.min(4.0, Number((z * 1.2).toFixed(3))))
                }
                aria-label={`ขยายความสูงแนวตั้ง ${activeTimeframe}`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800/80 hover:text-white active:scale-95 transition-colors"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setFreePanMode((v) => !v)}
              aria-pressed={freePanMode}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                freePanMode
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-300'
                  : 'border-slate-700/70 bg-[#111a2e] text-slate-200 hover:bg-slate-800/80'
              }`}
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              <span>เลื่อน ↕</span>
            </button>
          </div>

          {/* Interactive MT5 Candlestick SVG + Pinned Draggable Right Price Axis */}
          <div className="flex w-full items-stretch">
            <div
              ref={chartScrollRef}
              onPointerDown={(e) => {
                expectedAutoScrollRef.current = null;
                if (e.pointerType !== 'mouse' || e.button !== 0) return;
                const el = chartScrollRef.current;
                if (!el) return;
                const startX = e.clientX;
                const startScroll = el.scrollLeft;
                let lastY = e.clientY;
                const handleMove = (mv: PointerEvent) => {
                  el.scrollLeft = startScroll - (mv.clientX - startX);
                  if (freePanRef.current) {
                    const dy = mv.clientY - lastY;
                    lastY = mv.clientY;
                    if (dy !== 0) {
                      const deltaShift =
                        dy / (svgGeomRef.current.plotInnerH * SVG_SCALE) / yZoomRef.current;
                      setYShift((s) => Math.max(-2.5, Math.min(2.5, s + deltaShift)));
                    }
                  }
                };
                const handleUp = () => {
                  window.removeEventListener('pointermove', handleMove);
                  window.removeEventListener('pointerup', handleUp);
                  window.removeEventListener('pointercancel', handleUp);
                };
                window.addEventListener('pointermove', handleMove);
                window.addEventListener('pointerup', handleUp);
                window.addEventListener('pointercancel', handleUp);
              }}
              onScroll={() => {
                const el = chartScrollRef.current;
                if (!el) return;
                syncViewBarRangeFromEl(el, false);
                if (
                  expectedAutoScrollRef.current !== null &&
                  Math.abs(el.scrollLeft - expectedAutoScrollRef.current) <= 4
                ) {
                  expectedAutoScrollRef.current = null;
                  return;
                }
                expectedAutoScrollRef.current = null;
                userPannedChartRef.current = true;
              }}
              className={`relative flex-1 min-w-0 overflow-x-auto overscroll-x-contain will-change-scroll cursor-grab active:cursor-grabbing ${
                freePanMode ? 'touch-none' : 'touch-pan-x touch-pan-y'
              }`}
            >
              <svg
                width={renderedSvgW}
                height={cssTotalH}
                viewBox={`0 0 ${svgW} ${totalH}`}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0) return;
                  const svgX = ((e.clientX - rect.left) / rect.width) * svgW;
                  const idx = Math.floor((svgX - (plotLeft + 6)) / slotW);
                  if (idx >= 0 && idx < visibleBars.length) {
                    setHoveredIdx((prev) => (prev === idx ? prev : idx));
                  } else {
                    setHoveredIdx((prev) => (prev === null ? prev : null));
                  }
                }}
                onMouseLeave={() => setHoveredIdx(null)}
                className="block max-w-none shrink-0 select-none transform-gpu"
                role="img"
                aria-label={`กราฟราคา ${symbol} Timeframe ${activeTimeframe} พร้อมเส้นระดับ CISD และสัญลักษณ์เมื่อปิดทะลุ CISD`}
              >
                <defs>
                  <clipPath id={priceClipId}>
                    <rect x={0} y={0} width={plotRight} height={priceH} />
                  </clipPath>
                </defs>
                <rect
                  x={0}
                  y={0}
                  width={svgW}
                  height={totalH}
                  fill="#0a101d"
                />

                {/* Bottom X-axis line */}
                <line
                  x1={plotLeft}
                  y1={xAxisY}
                  x2={plotRight}
                  y2={xAxisY}
                  stroke="#1e293b"
                  strokeWidth="1"
                />

                <g clipPath={`url(#${priceClipId})`}>
                  {/* Subtle horizontal price gridlines */}
                  {priceTickRatios.map((ratio, idx) => {
                    const y = 18 + ratio * (priceH - 34);
                    return (
                      <line
                        key={`m15-grid-${idx}`}
                        x1={plotLeft}
                        y1={y}
                        x2={plotRight}
                        y2={y}
                        stroke="#162238"
                        strokeWidth="1"
                        strokeDasharray="2 4"
                        opacity={0.75}
                      />
                    );
                  })}

                  {/* Bold Triggered CISD Horizontal Lines */}
                  {visibleSegments.map((seg, segIdx) => {
                    const yLvl = priceToY(seg.level);
                    const xOriginCenter = plotLeft + 6 + seg.visStart * slotW + slotW / 2;
                    const xTriggerCenter = plotLeft + 6 + seg.visTrigger * slotW + slotW / 2;
                    const x1 = xOriginCenter - candleW * 0.4;
                    const x2 = xTriggerCenter + candleW * 0.4;
                    const lineColor =
                      seg.triggeredDirection === 'SELL' ? '#fb923c' : '#34d399';
                    const isLatest = segIdx === visibleSegments.length - 1;

                    return (
                      <line
                        key={seg.id}
                        x1={x1}
                        y1={yLvl}
                        x2={x2}
                        y2={yLvl}
                        stroke={lineColor}
                        strokeWidth="3"
                        strokeLinecap="round"
                        opacity={isLatest ? 0.96 : 0.72}
                      />
                    );
                  })}

                  {/* Active Watching (Untriggered) CISD Lines */}
                  {activeWatchSegments.map((watch) => {
                    const yLvl = priceToY(watch.level);
                    const xOriginCenter = plotLeft + 6 + watch.visStart * slotW + slotW / 2;
                    const xEndCenter = plotLeft + 6 + watch.visEnd * slotW + slotW / 2;
                    const x1 = xOriginCenter - candleW * 0.4;
                    const x2 = Math.min(plotRight - 4, xEndCenter + slotW * 3.5);
                    const lineColor = watch.direction === 'SELL' ? '#fb923c' : '#34d399';
                    const labelText = watch.direction === 'SELL' ? 'รอ CISD ลง' : 'รอ CISD ขึ้น';

                    return (
                      <g key={watch.id}>
                        <line
                          x1={x1}
                          y1={yLvl}
                          x2={x2}
                          y2={yLvl}
                          stroke={lineColor}
                          strokeWidth={watch.isTesting ? '2.3' : '1.5'}
                          strokeDasharray="5 4"
                          opacity={watch.isTesting ? 0.98 : 0.85}
                        />
                        <text
                          x={x2 + 5}
                          y={yLvl + 3.5}
                          fontSize="11"
                          fontWeight="600"
                          fill={lineColor}
                          className="font-sans"
                        >
                          {labelText}
                        </text>
                      </g>
                    );
                  })}

                  {/* Batched Candlesticks (Soft Modern Blue & Silver-Slate) + Hover */}
                  {candlePaths.bullWicksD && (
                    <path
                      d={candlePaths.bullWicksD}
                      fill="none"
                      stroke="#60a5fa"
                      strokeWidth="1"
                      shapeRendering="optimizeSpeed"
                    />
                  )}
                  {candlePaths.bearWicksD && (
                    <path
                      d={candlePaths.bearWicksD}
                      fill="none"
                      stroke="#94a3b8"
                      strokeWidth="1"
                      shapeRendering="optimizeSpeed"
                    />
                  )}
                  {candlePaths.bullBodiesD && (
                    <path
                      d={candlePaths.bullBodiesD}
                      fill="#3b82f6"
                      shapeRendering="optimizeSpeed"
                    />
                  )}
                  {candlePaths.bearBodiesD && (
                    <path
                      d={candlePaths.bearBodiesD}
                      fill="#cbd5e1"
                      shapeRendering="optimizeSpeed"
                    />
                  )}

                  {hoveredIdx !== null && visibleBars[hoveredIdx] && (
                    <g>
                      <line
                        x1={plotLeft + 6 + hoveredIdx * slotW + slotW / 2}
                        y1={0}
                        x2={plotLeft + 6 + hoveredIdx * slotW + slotW / 2}
                        y2={xAxisY}
                        stroke="#475569"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                      <line
                        x1={plotLeft}
                        y1={priceToY(visibleBars[hoveredIdx].close)}
                        x2={plotRight}
                        y2={priceToY(visibleBars[hoveredIdx].close)}
                        stroke="#475569"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                    </g>
                  )}

                  {/* Current Running Price Line */}
                  <line
                    x1={plotLeft}
                    y1={latestCloseY}
                    x2={svgW}
                    y2={latestCloseY}
                    stroke="#64748b"
                    strokeWidth="1"
                    opacity={0.8}
                  />
                </g>

                {/* Precomputed X-axis ticks + timestamp */}
                {xTicks.map((t) => (
                  <g key={t.key}>
                    <line
                      x1={t.xCenter}
                      y1={xAxisY}
                      x2={t.xCenter}
                      y2={xAxisY + 4}
                      stroke="#334155"
                      strokeWidth="1"
                    />
                    <text
                      x={t.xCenter}
                      y={xAxisY + 18}
                      textAnchor="middle"
                      fontSize="11.5"
                      fill="#94a3b8"
                      className="font-sans tabular-nums"
                    >
                      {t.label}
                    </text>
                  </g>
                ))}

                {/* Top-left Watermark */}
                <text
                  x={plotLeft + 8}
                  y={22}
                  fontSize="14"
                  fontWeight="700"
                  fill="#38bdf8"
                  opacity={0.9}
                  className="font-sans"
                >
                  {spec.brokerLabel}
                  <tspan fill="#94a3b8" fontWeight="400" fontSize="13">
                    {' '}
                    ▾ {activeTimeframe} (CISD)
                  </tspan>
                </text>
                <text
                  x={plotLeft + 8}
                  y={39}
                  fontSize="12.5"
                  fill="#64748b"
                  className="font-sans"
                >
                  {spec.label}
                </text>
              </svg>
            </div>

            {/* Pinned Right Price Scale (Draggable Vertical Stretch + Double-Tap Auto Reset) */}
            <svg
              width={cssPriceAxisW}
              height={cssTotalH}
              viewBox={`0 0 ${priceAxisSvgW} ${totalH}`}
              onPointerDown={(e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                e.preventDefault();
                const startY = e.clientY;
                const startZoom = yZoomRef.current;
                let moved = false;
                const handleMove = (mv: PointerEvent) => {
                  const dy = mv.clientY - startY;
                  if (Math.abs(dy) > 3) moved = true;
                  const nextZoom = Math.max(
                    0.35,
                    Math.min(4.0, Number((startZoom * Math.exp(-dy / 160)).toFixed(3)))
                  );
                  pendingYZoomRef.current = nextZoom;
                  if (yZoomRafRef.current === null) {
                    yZoomRafRef.current = window.requestAnimationFrame(() => {
                      yZoomRafRef.current = null;
                      if (pendingYZoomRef.current !== null) {
                        setYZoom(pendingYZoomRef.current);
                      }
                    });
                  }
                };
                const handleUp = () => {
                  window.removeEventListener('pointermove', handleMove);
                  window.removeEventListener('pointerup', handleUp);
                  window.removeEventListener('pointercancel', handleUp);
                  if (!moved) {
                    const now = Date.now();
                    if (now - lastPriceTapMsRef.current < 320) {
                      setYZoom(1);
                      setYShift(0);
                      lastPriceTapMsRef.current = 0;
                    } else {
                      lastPriceTapMsRef.current = now;
                    }
                  }
                };
                window.addEventListener('pointermove', handleMove);
                window.addEventListener('pointerup', handleUp);
                window.addEventListener('pointercancel', handleUp);
              }}
              onDoubleClick={() => {
                setYZoom(1);
                setYShift(0);
              }}
              className="block shrink-0 select-none touch-none cursor-ns-resize"
              role="slider"
              aria-label={`แถบราคา ${symbol} ${activeTimeframe} ลากขึ้น-ลงเพื่อยืดหดแนวตั้ง แตะ 2 ครั้งเพื่อรีเซ็ต Auto`}
              aria-valuemin={35}
              aria-valuemax={400}
              aria-valuenow={Math.round(yZoom * 100)}
            >
              <rect
                x={0}
                y={0}
                width={priceAxisSvgW}
                height={totalH}
                fill="#0a101d"
              />
              <line
                x1={0.5}
                y1={0}
                x2={0.5}
                y2={xAxisY}
                stroke="#1e293b"
                strokeWidth="1"
              />
              <line
                x1={0}
                y1={xAxisY}
                x2={priceAxisSvgW}
                y2={xAxisY}
                stroke="#1e293b"
                strokeWidth="1"
              />
              {priceTickRatios.map((ratio, idx) => {
                const y = 18 + ratio * (priceH - 34);
                const priceVal =
                  chartMetrics.priceTop -
                  ratio * (chartMetrics.priceTop - chartMetrics.priceBottom);
                return (
                  <g key={`m15-p-tick-${idx}`}>
                    <line
                      x1={0}
                      y1={y}
                      x2={4.5}
                      y2={y}
                      stroke="#334155"
                      strokeWidth="1"
                    />
                    <text
                      x={7.5}
                      y={y + 4}
                      fontSize="12"
                      fill="#94a3b8"
                      className="font-mono tabular-nums"
                    >
                      {priceVal.toFixed(spec.digits)}
                    </text>
                  </g>
                );
              })}

              {/* Live Price + Bar Countdown Badge */}
              <g
                transform={`translate(1, ${Math.min(
                  Math.max(latestCloseY - 12, 6),
                  priceH - 38
                )})`}
              >
                <rect
                  x={0}
                  y={0}
                  width={priceAxisSvgW - 3}
                  height={33}
                  rx={3}
                  fill="#172338"
                  stroke="#3b5278"
                  strokeWidth="0.9"
                />
                <text
                  x={5}
                  y={14}
                  fontSize="12"
                  fontWeight="600"
                  fill="#f8fafc"
                  className="font-mono tabular-nums"
                >
                  {latestClosedBar.close.toFixed(spec.digits)}
                </text>
                {feedMode === 'live' ? (
                  <LiveTfCountdownText timeframe={activeTimeframe} />
                ) : (
                  <text
                    x={5}
                    y={28}
                    fontSize="11.5"
                    fill="#e5e7eb"
                    className="font-mono tabular-nums"
                  >
                    {isPlaying
                      ? `00:${String(Math.max(1, 4 - simTickStep) * 3).padStart(2, '0')}`
                      : 'SIM'}
                  </text>
                )}
              </g>
            </svg>
          </div>
      </div>

      {/* Server Auto-Monitor M30 CISD + One-Tap Mobile Push Card (Studio/sim mode only; hidden on live web) */}
      {!isWebMode && !isCombinedTop && (alertsDisabled ? (
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-sky-500" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                หน้ากราฟ {symbol} {activeTimeframe} (ดูกราฟและแนว CISD อย่างเดียว · ปิดแจ้งเตือนแล้ว)
              </p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                ปิดการแจ้งเตือน CISD {activeTimeframe} แล้ว — ระบบแจ้งเตือนเฉพาะ M30 CISD และ M5 ย่อตัว WPR(14) เท่านั้น
              </p>
            </div>
          </div>
          {onGoToM15 && (
            <button
              type="button"
              onClick={onGoToM15}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-950/50 px-4 text-xs font-semibold text-blue-700 dark:text-blue-300 transition-colors hover:bg-blue-100 dark:hover:bg-blue-900/60"
            >
              กลับหน้า M30 + M5 WPR(14)
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  serverM30CisdEnabled ? 'bg-emerald-500 animate-pulse' : 'bg-emerald-500/50'
                }`}
              />
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                เซิร์ฟเวอร์เฝ้ากราฟ {symbol} M30 CISD (แจ้งเตือนปิดแท่ง M30 + ส่งต่อ M5)
              </span>
            </div>

            <button
              type="button"
              disabled={togglingServerMonitor}
              onClick={() => void handleToggleServerMonitor()}
              title="แตะเพื่อสลับเปิด/พักชั่วคราว การเฝ้ากราฟ M30 CISD บนเซิร์ฟเวอร์"
              className={`shrink-0 text-xs font-medium transition-colors disabled:opacity-50 ${
                serverM30CisdEnabled
                  ? 'text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {togglingServerMonitor
                ? 'กำลังสลับ...'
                : serverM30CisdEnabled
                ? 'กำลังทำงาน'
                : 'พักชั่วคราว'}
            </button>
          </div>

          <div className="rounded-xl bg-[#0d1629] dark:bg-[#080d1a] dark:border dark:border-slate-800 px-3.5 py-3 text-xs leading-relaxed text-slate-200">
            {displayTrend === 'BUY'
              ? 'M30 CISD ปัจจุบัน: ขาขึ้น (BUY) · แจ้งเตือนเมื่อ M30 เปลี่ยนฝั่งและส่งต่อให้ M5 รอย่อปิด < 20 (-80) เพื่อเตือน BUY'
              : displayTrend === 'SELL'
              ? 'M30 CISD ปัจจุบัน: ขาลง (SELL) · แจ้งเตือนเมื่อ M30 เปลี่ยนฝั่งและส่งต่อให้ M5 รอเด้งปิด > 80 (-20) เพื่อเตือน SELL'
              : 'เปิดแจ้งเตือน M30 CISD ทันทีเมื่อจบแท่ง และส่งต่อทิศทางให้ M5 WPR(14) ย่อตัว'}
          </div>

          <button
            type="button"
            disabled={mobileNotifyBusy}
            onClick={() => void handleEnableMobileNotify()}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
          >
            <Bell className="h-4 w-4 shrink-0" />
            {mobileNotifyBusy
              ? 'กำลังเชื่อมต่อแจ้งเตือนเข้ามือถือ...'
              : mobileNotifyReady
              ? 'รับแจ้งเตือนเข้ามือถือ (เปิดอยู่ · กดทดสอบ)'
              : 'รับแจ้งเตือนเข้ามือถือ (ไม่ต้องลงแอป)'}
          </button>

          {mobileNotifySuccess && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/45 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{mobileNotifySuccess}</span>
            </div>
          )}

          {mobileNotifyHint && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/45 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
              <span>{mobileNotifyHint}</span>
              {typeof window !== 'undefined' && window.self !== window.top && (
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-7 items-center rounded-md bg-amber-600 px-2.5 text-[11px] font-semibold text-white hover:bg-amber-700"
                >
                  เปิดเต็มจอในแท็บใหม่
                </a>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              {serverSubscribersCount > 0
                ? `อุปกรณ์รับ Push เชื่อมต่ออยู่ ${serverSubscribersCount} เครื่อง`
                : 'แจ้งเตือนผ่านเบราว์เซอร์, มือถือ (PWA) และ Telegram (8217822307)'}
            </span>
            {serverLastCheckedAt && (
              <span className="font-mono tabular-nums">
                สแกนล่าสุด{' '}
                {new Date(serverLastCheckedAt).toLocaleTimeString('th-TH', {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                  hour12: false,
                  timeZone: 'Asia/Bangkok',
                })}
              </span>
            )}
          </div>
        </div>
      ))}

      {/* 4-Column Summary Strip (shown in Studio mode only) */}
      {!isWebMode && !isCombinedTop && (
        <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] p-5 sm:p-6 lg:grid-cols-4 lg:gap-0 lg:divide-x lg:divide-slate-100 dark:lg:divide-slate-800">
          <div className="lg:pr-6">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">สินทรัพย์ · ไทม์เฟรม</p>
            <p className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {symbol} · {activeTimeframe}
            </p>
          </div>
          <div className="lg:px-6">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">ระดับ CISD เตือนขาลง (SELL)</p>
            <p className="mt-1.5 font-mono text-lg font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
              {seriesState.latestBearCisdLevel !== null
                ? seriesState.latestBearCisdLevel.toFixed(spec.digits)
                : 'รอโครงสร้างใหม่'}
            </p>
          </div>
          <div className="lg:px-6">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">ระดับ CISD เตือนขาขึ้น (BUY)</p>
            <p className="mt-1.5 font-mono text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {seriesState.latestBullCisdLevel !== null
                ? seriesState.latestBullCisdLevel.toFixed(spec.digits)
                : 'รอโครงสร้างใหม่'}
            </p>
          </div>
          <div className="lg:pl-6">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">จุดเปลี่ยนเทรนด์บนกราฟ</p>
            <p className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {detectedInVisible} ครั้ง
            </p>
          </div>
        </div>
      )}

      {/* XM MT5 Live Bridge Card (shown in Studio/preview mode only; hidden on deployed live web) */}
      {!isWebMode && !isCombinedTop && (
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] p-5 sm:p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  XM MT5 Live Bridge (XM_MT5_LiveBridge_EA.mq5)
                </h3>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                    xmBridgeStatus?.connected
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-sky-700 dark:text-sky-400'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      xmBridgeStatus?.connected
                        ? 'bg-emerald-500 animate-pulse'
                        : xmBridgeStatus?.cfdStream?.connected
                        ? 'bg-sky-500 animate-pulse'
                        : 'bg-amber-500'
                    }`}
                  />
                  {xmBridgeStatus?.connected
                    ? `เชื่อมต่อ XM MT5 แล้ว (${xmBridgeStatus.symbol} · Bid ${xmBridgeStatus.bid.toFixed(
                        spec.digits
                      )})`
                    : xmBridgeStatus?.cfdStream?.connected
                    ? `ใช้ฟีด Forex MT5 CFD สดอัตโนมัติทุก 2 วิ (${xmBridgeStatus.cfdStream.brokerSymbol})`
                    : 'กำลังเชื่อมต่อฟีดตลาด Forex MT5 CFD...'}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                เนื่องจากเซิร์ฟเวอร์ภายนอกไม่สามารถล็อกอินเข้าบัญชี MT5 ของโบรกเกอร์ XM โดยตรงได้หากไม่มีเทอร์มินัล MT5 รันอยู่ — หากต้องการราคาและสเปรดตรงกับ{' '}
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{spec.brokerLabel}</span> บน XM MT5 ของคุณ 100% สามารถดาวน์โหลด{' '}
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">XM_MT5_LiveBridge_EA.mq5</span>{' '}
                ไปติดบนกราฟ MT5 เพื่อส่งแท่ง M5, M30 และราคา Bid เข้าเว็บทุก 2 วินาที (หากไม่ได้ติด ระบบจะใช้ฟีด Forex MT5 CFD แบบ Real-Time ให้อัตโนมัติ)
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href="/api/mt5/bridge-ea"
                download="XM_MT5_LiveBridge_EA.mq5"
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-4 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-slate-800 dark:hover:bg-blue-700"
              >
                <Download className="h-4 w-4" />
                ดาวน์โหลด XM_MT5_LiveBridge_EA.mq5
              </a>

              <button
                type="button"
                onClick={() => {
                  const ingestUrl = `${window.location.origin}/api/mt5/ingest`;
                  void navigator.clipboard?.writeText(ingestUrl).catch(() => {});
                  setCopiedBridgeUrl(true);
                  window.setTimeout(() => setCopiedBridgeUrl(false), 1800);
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap transition-colors hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {copiedBridgeUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    คัดลอก URL แล้ว
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    คัดลอก WebRequest URL
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
