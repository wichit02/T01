import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BellOff,
  ChevronRight,
  Minus,
  Radio,
  RefreshCw,
} from 'lucide-react';
import { SYMBOL_SPECS, type TradingSymbol } from '../lib/aoSimulator';
import type { StochTimeframe } from '../lib/stochDetector';
import { generateInitialStochM1Series } from '../lib/stochM1Simulator';
import {
  fetchSharedWprStatus,
  getCachedWprStatus,
  prefetchWprStatusForOthers,
  type WprTimeframeStatusItem,
} from '../lib/marketClientCache';
import nbgLogoImg from '../assets/images/nbg_brand_logo_1796057062348.jpg';

export type StatusChartTimeframe = StochTimeframe;

interface MultiTimeframeStatusWindowProps {
  symbol?: TradingSymbol;
  selectedTimeframe: StatusChartTimeframe;
  onSelectTimeframeForChart: (tf: StatusChartTimeframe) => void;
  isWebMode?: boolean;
}

const STATUS_TIMEFRAMES: StatusChartTimeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5', 'M1'];

const TF_LABEL_TH: Record<StatusChartTimeframe, string> = {
  H4: '4 ชั่วโมง · WPR(14)',
  H1: '1 ชั่วโมง · WPR(14)',
  M30: '30 นาที · WPR(14)',
  M15: '15 นาที · WPR(14)',
  M5: '5 นาที · MA(20)',
  M1: '1 นาที · MA(20)',
};

export const MultiTimeframeStatusWindow: React.FC<
  MultiTimeframeStatusWindowProps
> = ({ symbol = 'US100', selectedTimeframe, onSelectTimeframeForChart, isWebMode = false }) => {
  const spec = SYMBOL_SPECS[symbol];
  const isAlertSymbol = symbol === 'US100' || symbol === 'BTCUSD' || symbol === 'XAUUSD';
  const activeSymbolRef = useRef<TradingSymbol>(symbol);
  activeSymbolRef.current = symbol;

  const [mode, setMode] = useState<'live' | 'sim'>('live');
  const [items, setItems] = useState<WprTimeframeStatusItem[]>(
    () => getCachedWprStatus(symbol)?.timeframes ?? []
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () => !getCachedWprStatus(symbol)?.timeframes?.length
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const buildSimStatuses = useCallback((): WprTimeframeStatusItem[] => {
    const nowIso = new Date().toISOString();

    return STATUS_TIMEFRAMES.map((tf) => {
      const series = generateInitialStochM1Series(symbol, 140, tf, 'BUY');
      const bars = series.bars;
      const latest = bars[bars.length - 1];
      const closed = bars.length >= 2 ? bars[bars.length - 2] : latest;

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
      return {
        timeframe: tf,
        ok: true,
        status,
        currentPrice: latest?.close ?? closed?.close ?? spec.basePrice,
        closedClose: closed?.close ?? null,
        ma20: closed?.ma20 ?? latest?.ma20 ?? null,
        wpr14: latest?.stochK ?? series.latestStochK ?? null,
        closedWpr14: closed?.stochK ?? series.latestClosedStochK ?? null,
        wprSide: series.currentSide,
        lastSwitchInfo: isAlertTf ? series.lastSwitchInfo : null,
        alertsEnabled: isAlertSymbol && isAlertTf,
        marketState: 'SIM',
        fetchedAt: nowIso,
      };
    });
  }, [isAlertSymbol, spec.basePrice, symbol]);

  const fetchLiveStatuses = useCallback(
    async (force = false) => {
      const targetSym = symbol;
      setErrorMsg(null);
      try {
        const data = await fetchSharedWprStatus(targetSym, force);
        if (activeSymbolRef.current !== targetSym) return;

        const ordered: WprTimeframeStatusItem[] = [];
        for (const tf of STATUS_TIMEFRAMES) {
          const found = data.timeframes.find((t) => t.timeframe === tf);
          if (found) ordered.push(found);
        }
        if (ordered.length > 0) {
          setItems(ordered);
        }
        setLastUpdated(
          new Date().toLocaleTimeString('th-TH', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          })
        );
        prefetchWprStatusForOthers(targetSym);
      } catch (err: any) {
        if (activeSymbolRef.current !== targetSym) return;
        setErrorMsg(err?.message || 'ไม่สามารถเชื่อมต่อข้อมูลตลาดจริงได้');
      } finally {
        if (activeSymbolRef.current === targetSym) {
          setIsLoading(false);
        }
      }
    },
    [symbol]
  );

  useEffect(() => {
    if (mode === 'sim') {
      setItems(buildSimStatuses());
      setIsLoading(false);
      setErrorMsg(null);
      setLastUpdated(
        new Date().toLocaleTimeString('th-TH', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        })
      );
      return;
    }

    const cached = getCachedWprStatus(symbol);
    if (cached && cached.timeframes.length > 0) {
      setItems(cached.timeframes);
      setIsLoading(false);
    } else {
      setItems([]);
      setIsLoading(true);
    }
    setErrorMsg(null);

    void fetchLiveStatuses(false);
    const timer = window.setInterval(() => {
      void fetchLiveStatuses(false);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [mode, symbol, fetchLiveStatuses, buildSimStatuses]);

  const summary = useMemo(() => {
    let upCount = 0;
    let downCount = 0;
    for (const item of items) {
      if (item.status === 'UP') upCount += 1;
      else if (item.status === 'DOWN') downCount += 1;
    }

    let overallLabel = 'กำลังโหลดข้อมูล';
    let overallTone: 'up' | 'down' | 'mixed' = 'mixed';
    const total = items.length;
    if (total > 0) {
      if (upCount === total) {
        overallLabel = 'H4 – M1 ขาขึ้นทั้งหมด';
        overallTone = 'up';
      } else if (downCount === total) {
        overallLabel = 'H4 – M1 ขาลงทั้งหมด';
        overallTone = 'down';
      } else if (upCount > downCount) {
        overallLabel = `ฝั่งขึ้นนำ (${upCount}/${total} TF)`;
        overallTone = 'up';
      } else if (downCount > upCount) {
        overallLabel = `ฝั่งลงนำ (${downCount}/${total} TF)`;
        overallTone = 'down';
      } else {
        overallLabel = `แนวโน้มแยกฝั่ง (ขึ้น ${upCount} · ลง ${downCount})`;
        overallTone = 'mixed';
      }
    }

    return { upCount, downCount, overallLabel, overallTone };
  }, [items]);

  const handleRefresh = () => {
    if (mode === 'live') {
      setIsLoading(items.length === 0);
      void fetchLiveStatuses(true);
    } else {
      setItems(buildSimStatuses());
      setLastUpdated(
        new Date().toLocaleTimeString('th-TH', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        })
      );
    }
  };

  return (
    <section className="space-y-5">
      {errorMsg && mode === 'live' && items.length === 0 && (
        <div className="rounded-xl border border-rose-200/70 dark:border-rose-500/30 bg-rose-50/60 dark:bg-rose-950/45 px-4 py-3.5 text-sm text-rose-800 dark:text-rose-200">
          {errorMsg}
        </div>
      )}

      {!isWebMode && (
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] px-5 py-4 text-slate-900 dark:text-slate-100 shadow-xs sm:px-6 sm:py-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3.5">
              <img
                src={nbgLogoImg}
                alt="โลโก้ NBG"
                referrerPolicy="no-referrer"
                className="h-11 w-11 shrink-0 rounded-xl bg-[#2b0a6b] object-cover ring-1 ring-purple-400/40 dark:ring-purple-500/40"
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                    NBG · สถานะระบบปัจจุบัน (H4 – M1) · {symbol}
                  </h2>
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                    {spec.brokerLabel}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  แสดงแนวโน้มขาขึ้น/ขาลงครบ H4 ถึง M1 (แสดงเส้น MA(20) เฉพาะ M5 และ M1 · เปิดแจ้งเตือนเฉพาะ M5 WPR 42)
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-400 sm:text-sm">
              {lastUpdated && (
                <span className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 font-mono tabular-nums">
                  อัปเดต {lastUpdated}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800/90 bg-[#f9fafc] dark:bg-[#0b1120]">
        {!isWebMode && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/70 px-5 py-4 sm:px-6">
            <div className="flex items-center gap-1.5 rounded-xl bg-slate-200/65 dark:bg-slate-950/80 p-1">
              <button
                type="button"
                onClick={() => setMode('live')}
                className={`inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  mode === 'live'
                    ? 'bg-[#fcfdfe] dark:bg-slate-800 text-slate-800 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100'
                }`}
              >
                <Radio className="h-4 w-4 text-emerald-600/90 dark:text-emerald-400" />
                กราฟจริง
              </button>
              <button
                type="button"
                onClick={() => setMode('sim')}
                className={`h-10 rounded-lg px-4 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  mode === 'sim'
                    ? 'bg-[#fcfdfe] dark:bg-slate-800 text-slate-800 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100'
                }`}
              >
                จำลอง
              </button>
            </div>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={isLoading}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700 bg-[#fcfdfe] dark:bg-slate-900 px-4 text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100/80 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 text-slate-500 dark:text-slate-400 ${
                  isLoading ? 'animate-spin' : ''
                }`}
              />
              รีเฟรชข้อมูล
            </button>
          </div>
        )}

        {/* Overall Summary Strip */}
        <div className="flex flex-col gap-3 border-b border-slate-200/70 dark:border-slate-800 bg-[#fcfdfe] dark:bg-[#0e1525] px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-3.5">
            <span
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                summary.overallTone === 'up'
                  ? 'bg-emerald-100/65 dark:bg-emerald-950/60 text-emerald-700/90 dark:text-emerald-400'
                  : summary.overallTone === 'down'
                  ? 'bg-rose-100/65 dark:bg-rose-950/60 text-rose-700/90 dark:text-rose-400'
                  : 'bg-slate-200/65 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              {summary.overallTone === 'up' ? (
                <ArrowUpRight className="h-5 w-5" />
              ) : summary.overallTone === 'down' ? (
                <ArrowDownRight className="h-5 w-5" />
              ) : (
                <Minus className="h-5 w-5" />
              )}
            </span>
            <div>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 sm:text-sm">
                ภาพรวมแนวโน้ม (H4 – M1)
              </p>
              <p
                className={`mt-0.5 text-base font-semibold sm:text-lg ${
                  summary.overallTone === 'up'
                    ? 'text-emerald-800/90 dark:text-emerald-300'
                    : summary.overallTone === 'down'
                    ? 'text-rose-800/90 dark:text-rose-300'
                    : 'text-slate-700 dark:text-slate-200'
                }`}
              >
                {summary.overallLabel}
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-3.5 self-start rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/80 px-4 py-2 text-sm font-semibold tabular-nums whitespace-nowrap sm:self-auto">
            <span className="text-emerald-700/90 dark:text-emerald-400">
              ฝั่งขึ้น {summary.upCount}
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
              |
            </span>
            <span className="text-rose-700/90 dark:text-rose-400">
              ฝั่งลง {summary.downCount}
            </span>
          </div>
        </div>

        {/* 6 Cards Grid: H4, H1, M30, M15, M5, M1 */}
        <div className="grid grid-cols-1 gap-4 p-4 sm:p-6 md:grid-cols-2 lg:grid-cols-3">
          {STATUS_TIMEFRAMES.map((tf) => {
            const item = items.find((i) => i.timeframe === tf);
            const isUp = item?.status === 'UP';
            const isDown = item?.status === 'DOWN';
            const isSelected = selectedTimeframe === tf;
            const isAlertTf = tf === 'M5' && isAlertSymbol;
            const hasMa20 = tf === 'M5' || tf === 'M1';
            const cardWpr = item?.closedWpr14 ?? item?.wpr14 ?? null;

            return (
              <button
                key={`status-card-${tf}`}
                type="button"
                onClick={() => onSelectTimeframeForChart(tf)}
                className={`group flex flex-col justify-between rounded-2xl border p-4 sm:p-5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${
                  isUp
                    ? 'border-emerald-200/75 dark:border-emerald-500/30 bg-emerald-50/45 dark:bg-emerald-950/25 hover:bg-emerald-50/75 dark:hover:bg-emerald-950/40'
                    : isDown
                    ? 'border-rose-200/75 dark:border-rose-500/30 bg-rose-50/45 dark:bg-rose-950/25 hover:bg-rose-50/75 dark:hover:bg-rose-950/40'
                    : 'border-slate-200/80 dark:border-slate-800 bg-[#fcfdfe] dark:bg-[#0e1525] hover:bg-slate-100/70 dark:hover:bg-slate-800/60'
                } ${isSelected ? 'ring-1 ring-slate-300/80 dark:ring-slate-700/80' : ''}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xl font-bold tracking-tight text-slate-800 dark:text-slate-100 sm:text-2xl">
                        {tf}
                      </span>
                      <span className="rounded-lg bg-slate-200/60 dark:bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                        {TF_LABEL_TH[tf]}
                      </span>
                    </div>

                    {!isWebMode && (
                      <div className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                        {isAlertTf ? (
                          <>
                            <Bell className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                            <span className="text-emerald-700 dark:text-emerald-300">
                              เปิดแจ้งเตือนอัตโนมัติ
                            </span>
                          </>
                        ) : (
                          <>
                            <BellOff className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
                            <span>ดูแนวโน้มอย่างเดียว</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {isLoading && !item ? (
                    <span className="h-11 w-11 shrink-0 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800" />
                  ) : isUp ? (
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-100/75 dark:bg-emerald-950/70 text-emerald-700/90 dark:text-emerald-400 transition-transform group-hover:scale-105">
                      <ArrowUpRight className="h-6 w-6" />
                    </span>
                  ) : isDown ? (
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-100/75 dark:bg-rose-950/70 text-rose-700/90 dark:text-rose-400 transition-transform group-hover:scale-105">
                      <ArrowDownRight className="h-6 w-6" />
                    </span>
                  ) : (
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                      <Minus className="h-6 w-6" />
                    </span>
                  )}
                </div>

                {/* Inner Trend Box */}
                <div className="my-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200/60 dark:border-slate-800 bg-white/85 dark:bg-[#080d1a]/90 px-4 py-3">
                  <div>
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {hasMa20 ? 'ปิดแท่งเทียบ MA(20)' : 'สถานะปิดแท่งล่าสุด'}
                    </p>
                    <p
                      className={`mt-0.5 text-lg sm:text-xl font-bold tracking-tight ${
                        isLoading && !item
                          ? 'text-slate-400 dark:text-slate-500'
                          : isUp
                          ? 'text-emerald-700/95 dark:text-emerald-400'
                          : isDown
                          ? 'text-rose-700/95 dark:text-rose-400'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {isLoading && !item
                        ? 'กำลังโหลด...'
                        : item?.ok === false
                        ? 'โหลดไม่สำเร็จ'
                        : isUp
                        ? 'ขาขึ้น'
                        : isDown
                        ? 'ขาลง'
                        : 'รอแนว'}
                    </p>
                  </div>

                  <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 group-hover:bg-slate-200/80 dark:group-hover:bg-slate-700/80">
                    เปิดกราฟ {tf}
                    <ChevronRight className="h-4 w-4 text-slate-400 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>

                {/* Bottom Metrics Row: Closed Candle + MA(20) on M5/M1 or WPR(14) on M15+ */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                  <span>
                    ปิดแท่ง:{' '}
                    <span
                      className={`font-semibold ${
                        isUp
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : isDown
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {item?.closedClose !== null && item?.closedClose !== undefined
                        ? item.closedClose.toFixed(spec.digits)
                        : item && item.currentPrice > 0
                        ? item.currentPrice.toFixed(spec.digits)
                        : '—'}
                    </span>
                  </span>

                  <span>
                    {hasMa20 ? (
                      <>
                        MA(20):{' '}
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {item?.ma20 !== null && item?.ma20 !== undefined
                            ? item.ma20.toFixed(spec.digits)
                            : '—'}
                        </span>
                      </>
                    ) : (
                      <>
                        WPR(14):{' '}
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {cardWpr !== null ? cardWpr.toFixed(2) : '—'}
                        </span>
                      </>
                    )}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {!isWebMode && (
          <div className="border-t border-slate-200/70 dark:border-slate-800 bg-slate-100/50 dark:bg-slate-900/60 px-5 py-3.5 text-center text-sm text-slate-600 dark:text-slate-400 sm:px-6 sm:text-left">
            แตะที่การ์ด <span className="font-semibold text-slate-700 dark:text-slate-200">H4 ถึง M1</span>{' '}
            เพื่อเปิดดูกราฟแบบละเอียดได้ทันที
          </div>
        )}
      </div>
    </section>
  );
};
