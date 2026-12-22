import React, { useCallback, useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { ArrowLeft, Download, Moon, Sun } from 'lucide-react';
import { StochM1ChartView } from './components/StochM1ChartView';
import { MultiTimeframeStatusWindow } from './components/MultiTimeframeStatusWindow';
import { Mql5Studio } from './components/Mql5Studio';
import { AndroidSetupGuide } from './components/AndroidSetupGuide';
import { GoogleSheetsSync } from './components/GoogleSheetsSync';
import { TelegramConfig } from './components/TelegramConfig';
import { ServerDeployPanel } from './components/ServerDeployPanel';
import {
  DEFAULT_MQL5_CONFIG,
  Mql5Config,
  generateMql5Code,
  getMql5Filename,
} from './lib/mql5Generator';
import type { StochTimeframe } from './lib/stochDetector';
import {
  ALL_TRADING_SYMBOLS,
  SYMBOL_SPECS,
  type TradingSymbol,
} from './lib/aoSimulator';
import type { SignalLogRecord } from './lib/sheetsApi';
import {
  OfflineIndicator,
  PWAInstallButton,
} from './components/PWAInstallButton';
import {
  loadSavedTelegramConfig,
  saveTelegramConfigLocally,
  SYSTEM_TELEGRAM_CHAT_ID,
} from './lib/telegramStorage';
import { loadSavedGithubConfig } from './lib/githubStorage';
import nbgLogoImg from './assets/images/nbg_brand_logo_1796057062348.jpg';

type ActiveSection =
  | 't01'
  | 'h4'
  | 'h1'
  | 'm30'
  | 'm15'
  | 'm5'
  | 'm1'
  | 'mtf'
  | 'mql5'
  | 'android'
  | 'telegram'
  | 'sheets'
  | 'deploy';

const CHART_SECTIONS: readonly ActiveSection[] = [
  't01',
  'h4',
  'h1',
  'm30',
  'm15',
  'm5',
  'm1',
  'mtf',
];

const NAV_ITEMS: Array<{ id: ActiveSection; label: string }> = [
  { id: 't01', label: 'รวม M15·M5·M1' },
  { id: 'h4', label: 'H4' },
  { id: 'h1', label: 'H1' },
  { id: 'm30', label: 'M30' },
  { id: 'm15', label: 'M15' },
  { id: 'm5', label: 'M5' },
  { id: 'm1', label: 'M1' },
  { id: 'mtf', label: 'สถานะ H4–M1' },
  { id: 'mql5', label: 'MQL5' },
  { id: 'android', label: 'มือถือ' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'sheets', label: 'Sheets' },
  { id: 'deploy', label: 'Server' },
];

const SECTION_DESCRIPTIONS: Record<ActiveSection, string> = {
  t01: 'หน้าจอรวม 3 กราฟ: ด้านบน M15 · กลาง M5 (%R(42) & %R(14)) · ล่าง M1 (%R(42) & %R(14)) แจ้งเตือนเฉพาะ M5 เมื่อ %R(42) ปิด > 80 / < 20 แบบสลับฝั่ง',
  h4: 'กราฟ Timeframe H4 พร้อม WPR(14) (ดูกราฟอย่างเดียว ไม่ส่งแจ้งเตือน)',
  h1: 'กราฟ Timeframe H1 พร้อม WPR(14) (ดูกราฟอย่างเดียว ไม่ส่งแจ้งเตือน)',
  m30: 'กราฟ Timeframe M30 พร้อม WPR(14) (ดูกราฟอย่างเดียว ไม่ส่งแจ้งเตือน)',
  m15: 'กราฟ Timeframe M15 พร้อม WPR(14) (ดูกราฟอย่างเดียว ไม่ส่งแจ้งเตือน)',
  m5: 'กราฟ Timeframe M5 พร้อม %R(42) + %R(14) + MA(20) แจ้งเตือนเมื่อ %R(42) ปิดสูงกว่า 80 (-20) หรือต่ำกว่า 20 (-80) แบบสลับฝั่ง',
  m1: 'กราฟ Timeframe M1 พร้อม %R(42) + %R(14) + MA(20) (ดูกราฟอย่างเดียว ไม่ส่งแจ้งเตือน)',
  mtf: 'สรุปสถานะขาขึ้น / ขาลง H4 – M1 (แสดง MA(20) เฉพาะ M5 และ M1)',
  mql5: 'ปรับแต่งเงื่อนไขและดาวน์โหลดโค้ด MQL5 พร้อมใช้งานใน MetaTrader 5',
  android: 'คู่มือตั้งค่า MetaTrader 5 บน Android และดาวน์โหลดไฟล์เสียงแจ้งเตือนความยาว 10 วินาที',
  telegram: 'เชื่อมต่อบอท Telegram เพื่อรับสัญญาณ M5 WPR(42) > 80 / < 20 อัตโนมัติ (ปิดแจ้งเตือน M15 แล้ว)',
  sheets: 'เชื่อมต่อบัญชี Google เพื่อบันทึกประวัติสัญญาณลง Google Sheets',
  deploy: 'ซิงค์โค้ดขึ้น GitHub และดาวน์โหลดแพ็กเกจสำหรับนำไปรันเฝ้ากราฟ 24 ชั่วโมงบน Server',
};

function parseInitialSymbol(): TradingSymbol {
  if (typeof window === 'undefined') return 'US100';
  const raw = new URLSearchParams(window.location.search).get('symbol')?.toUpperCase();
  if (raw && ALL_TRADING_SYMBOLS.includes(raw as TradingSymbol)) {
    return raw as TradingSymbol;
  }
  try {
    const saved = window.localStorage.getItem('cst-symbol')?.toUpperCase();
    if (saved && ALL_TRADING_SYMBOLS.includes(saved as TradingSymbol)) {
      return saved as TradingSymbol;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'US100';
}

export default function App() {
  const [selectedSymbol, setSelectedSymbol] = useState<TradingSymbol>(parseInitialSymbol);
  const [activeSection, setActiveSection] = useState<ActiveSection>(() => {
    if (typeof window === 'undefined') return 't01';
    const params = new URLSearchParams(window.location.search);
    const view = params.get('tab')?.toLowerCase();
    const tf = params.get('tf')?.toUpperCase();
    if (view === 't01') return 't01';
    if (view === 'h4' || tf === 'H4') return 'h4';
    if (view === 'h1' || tf === 'H1') return 'h1';
    if (view === 'm30' || tf === 'M30') return 'm30';
    if (view === 'm15' || tf === 'M15') return 'm15';
    if (view === 'm5' || tf === 'M5') return 'm5';
    if (view === 'm1' || tf === 'M1') return 'm1';
    if (view === 'mtf') return 'mtf';
    if (view === 'telegram') return 'telegram';
    return 't01';
  });
  const [mql5Config, setMql5Config] = useState<Mql5Config>(DEFAULT_MQL5_CONFIG);
  const [signals, setSignals] = useState<SignalLogRecord[]>([]);
  const [telegramSyncedReady, setTelegramSyncedReady] = useState<boolean | null>(null);
  const [devPreviewWeb, setDevPreviewWeb] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'web';
  });
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem('cst-theme');
      if (saved === 'light') return false;
      if (saved === 'dark') return true;
      return true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('dark', isDarkMode);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDarkMode ? '#060a13' : '#f6f8fb');
    }
    try {
      window.localStorage.setItem('cst-theme', isDarkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage restrictions
    }
  }, [isDarkMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem('cst-symbol', selectedSymbol);
    } catch {
      // Ignore storage restrictions
    }
  }, [selectedSymbol]);

  const forceStudio =
    typeof window !== 'undefined' &&
    ['1', 'true'].includes(
      new URLSearchParams(window.location.search).get('studio') || ''
    );
  const isWebMode = (import.meta.env.PROD && !forceStudio) || devPreviewWeb;

  useEffect(() => {
    let cancelled = false;
    const syncSavedTelegram = async () => {
      const saved = loadSavedTelegramConfig();
      if (saved && !cancelled) {
        setMql5Config((prev) => ({
          ...prev,
          enableTelegram: true,
          telegramBotToken: prev.telegramBotToken || saved.telegramBotToken,
          telegramChatId: SYSTEM_TELEGRAM_CHAT_ID,
        }));
      }
      try {
        const res = await fetch('/api/monitor/status');
        if (!res.ok) return;
        const status = await res.json();
        if (status.telegramConfigured) {
          if (!cancelled) {
            setMql5Config((prev) => ({
              ...prev,
              enableTelegram: true,
              telegramChatId: SYSTEM_TELEGRAM_CHAT_ID,
            }));
            if (saved && saved.telegramChatId !== SYSTEM_TELEGRAM_CHAT_ID) {
              saveTelegramConfigLocally({
                ...saved,
                telegramChatId: SYSTEM_TELEGRAM_CHAT_ID,
              });
            }
          }
          if (!cancelled) setTelegramSyncedReady(true);
          return;
        }
        if (saved) {
          const restoreRes = await fetch('/api/monitor/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...saved,
              telegramChatId: SYSTEM_TELEGRAM_CHAT_ID,
              autoRestored: true,
            }),
          });
          if (restoreRes.ok) {
            const restored = await restoreRes.json();
            if (!cancelled) setTelegramSyncedReady(Boolean(restored.telegramConfigured));
            return;
          }
        }
        if (!cancelled) setTelegramSyncedReady(false);
      } catch {
        // Ignore transient startup network errors
      }
    };
    void syncSavedTelegram();

    const syncSavedGithub = async () => {
      const savedGithub = loadSavedGithubConfig();
      if (!savedGithub) return;
      try {
        const res = await fetch('/api/github/status');
        if (!res.ok) return;
        const status = await res.json();
        if (status.connected) return;
        await fetch('/api/github/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...savedGithub,
            syncImmediately: false,
          }),
        });
      } catch {
        // Ignore transient startup network errors
      }
    };
    void syncSavedGithub();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSignalDetected = useCallback((record: SignalLogRecord) => {
    setSignals((prev) =>
      prev.some((item) => item.id === record.id)
        ? prev
        : [record, ...prev].slice(0, 50)
    );
  }, []);

  const handleMarkSignalsSynced = (ids: string[]) => {
    const idSet = new Set(ids);
    setSignals((prev) =>
      prev.map((item) =>
        idSet.has(item.id) ? { ...item, syncedToSheet: true } : item
      )
    );
  };

  const handleAddManualTestSignal = () => {
    const isBuy = signals.length % 2 === 0;
    const spec = SYMBOL_SPECS[selectedSymbol];
    const base = spec.basePrice;
    const step = spec.stepSize;
    const prevPrice = Number((isBuy ? base - step * 1.2 : base + step * 1.4).toFixed(spec.digits));
    const currPrice = Number((isBuy ? base + step * 0.4 : base - step * 0.5).toFixed(spec.digits));
    const nowStr = new Date().toLocaleString('th-TH', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });

    handleSignalDetected({
      id: `sample-${Date.now()}`,
      timestamp: nowStr,
      symbol: selectedSymbol,
      timeframe: 'M5',
      signal: isBuy ? 'BUY' : 'SELL',
      aoPrev: prevPrice,
      aoCurr: currPrice,
      price: currPrice,
      pushStatus: 'Android Push Sent',
      note: isBuy ? 'WPR(42) ปิดต่ำกว่า 20 (-80)' : 'WPR(42) ปิดสูงกว่า 80 (-20)',
      syncedToSheet: false,
    });
  };

  const handleQuickDownload = () => {
    const code = generateMql5Code(mql5Config);
    const filename = getMql5Filename(mql5Config);
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const unsyncedCount = signals.filter((s) => !s.syncedToSheet).length;
  const isChartTab = CHART_SECTIONS.includes(activeSection);

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex flex-col bg-[#f6f8fb] text-slate-900 dark:bg-[#060a13] dark:text-slate-100 transition-colors duration-200">
        {/* Studio Top Bar: hidden on deployed online web view to match clean live UI */}
        {!isWebMode && (
          <header className="border-b border-slate-200/80 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] transition-colors duration-200">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 lg:gap-6 px-4 py-3.5 sm:px-6 lg:px-8">
              {/* Zone 1: Brand Logo & NBG wordmark */}
              <a
                href="#top"
                onClick={(e) => {
                  e.preventDefault();
                  setActiveSection('t01');
                }}
                className="inline-flex items-center gap-2.5 text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
              >
                <img
                  src={nbgLogoImg}
                  alt="โลโก้ NBG"
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 rounded-xl bg-[#2b0a6b] object-cover ring-1 ring-purple-400/40 dark:ring-purple-500/40 shadow-xs"
                />
                <span>NBG</span>
              </a>

              {/* Zone 2: concise single-line nav links */}
              <nav
                aria-label="เมนูหลัก"
                className="hidden lg:flex items-center gap-3 xl:gap-4 text-[13px] font-medium"
              >
                {NAV_ITEMS.map((item) => {
                  const isActive = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveSection(item.id)}
                      className={`relative py-2 whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${
                        isActive
                          ? 'border-blue-600 dark:border-blue-400 font-semibold text-slate-900 dark:text-white'
                          : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      {item.label}
                      {item.id === 'sheets' && unsyncedCount > 0 ? (
                        <span className="ml-1 font-mono text-xs text-blue-600 dark:text-blue-400 tabular-nums">
                          ({unsyncedCount})
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </nav>

              {/* Zone 3: 1 primary action + optional PWA install */}
              <div className="flex items-center gap-2.5 shrink-0">
                <PWAInstallButton />
                <button
                  type="button"
                  onClick={handleQuickDownload}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 text-[13px] font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  <Download className="h-4 w-4" />
                  ดาวน์โหลด .mq5
                </button>
              </div>
            </div>

            {/* Mobile & Tablet Nav Switcher */}
            <div className="flex lg:hidden items-center gap-1.5 overflow-x-auto border-t border-slate-100 dark:border-slate-800/80 px-4 py-2">
              {NAV_ITEMS.map((item) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveSection(item.id)}
                    className={`h-10 rounded-lg px-3.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                      isActive
                        ? 'bg-slate-900 dark:bg-blue-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {item.label}
                    {item.id === 'sheets' && unsyncedCount > 0
                      ? ` (${unsyncedCount})`
                      : ''}
                  </button>
                );
              })}
            </div>
          </header>
        )}

        {/* Main Workspace */}
        <main
          id="top"
          className={`mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 lg:px-8 ${
            isWebMode ? 'py-6' : 'py-8'
          }`}
        >
          {devPreviewWeb && !import.meta.env.PROD && (
            <div className="mb-3 flex items-center justify-between rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-950/45 px-3 py-2 text-xs text-blue-900 dark:text-blue-200">
              <span>กำลังดูตัวอย่างหน้าตาเว็บจริง (เมื่อนำขึ้น GitHub / Server ออนไลน์)</span>
              <button
                type="button"
                onClick={() => {
                  setDevPreviewWeb(false);
                  setActiveSection('deploy');
                }}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-300 hover:underline"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                กลับหน้า Studio
              </button>
            </div>
          )}

          {/* Back button when opening sub-views outside the main Web Mode tabs */}
          {isWebMode && !isChartTab && (
              <div className="mb-4 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setActiveSection('t01')}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0e1525] px-3.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80 whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  กลับหน้ากราฟ
                </button>
                <button
                  type="button"
                  onClick={() => setIsDarkMode((d) => !d)}
                  aria-pressed={isDarkMode}
                  aria-label={isDarkMode ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดกลางคืน (Dark Mode)'}
                  title={isDarkMode ? 'โหมดสว่าง' : 'โหมดกลางคืน'}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0e1525] text-slate-700 dark:text-slate-200 shrink-0 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  {isDarkMode ? (
                    <Sun className="h-4 w-4 text-amber-400" />
                  ) : (
                    <Moon className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                  )}
                </button>
              </div>
            )}

          {/* Clean Minimal Title (Studio/Preview mode only) + Web Mode Chart Switcher + Night Mode Toggle */}
          <div
            className={`${
              isWebMode
                ? 'mb-2.5 flex items-center justify-between gap-2'
                : 'mb-7 flex items-start justify-between gap-2.5 sm:items-end'
            }`}
          >
            {!isWebMode && (
              <div className="min-w-0 flex-1">
                <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-2xl text-balance">
                  {activeSection === 't01'
                    ? `NBG · ${selectedSymbol} (${SYMBOL_SPECS[selectedSymbol].shortLabel}) · M15 · M5 · M1`
                    : activeSection === 'h4' ||
                      activeSection === 'h1' ||
                      activeSection === 'm30' ||
                      activeSection === 'm15' ||
                      activeSection === 'm5' ||
                      activeSection === 'm1'
                    ? `NBG · ${selectedSymbol} ${activeSection.toUpperCase()} · ${
                        activeSection === 'm5' || activeSection === 'm1'
                          ? '%R(42) + %R(14) + MA(20)'
                          : 'WPR(14)'
                      }`
                    : activeSection === 'mtf'
                    ? `NBG · ${selectedSymbol} สรุปสถานะ H4 & M30 CISD`
                    : activeSection === 'telegram'
                    ? 'เชื่อมต่อ Telegram แจ้งเตือน NBG'
                    : `NBG · ${selectedSymbol} (${SYMBOL_SPECS[selectedSymbol].shortLabel})`}
                </h1>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-600 dark:text-slate-400">
                  {SECTION_DESCRIPTIONS[activeSection]}
                </p>
              </div>
            )}

            {isWebMode && isChartTab && (
                <div className="w-full sm:w-auto">
                  <div className="grid grid-cols-6 gap-1 rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-slate-100/90 dark:bg-[#0c1322] p-1 sm:inline-flex sm:items-center shadow-xs">
                    <button
                      type="button"
                      onClick={() => setActiveSection('t01')}
                      className={`col-span-3 sm:col-span-1 h-9 rounded-xl px-2.5 sm:px-3.5 text-[12px] sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                        activeSection === 't01'
                          ? 'bg-white dark:bg-[#18243b] text-slate-900 dark:text-sky-100 ring-1 ring-slate-200/70 dark:ring-sky-400/20 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      M15 · M5 · M1
                    </button>
                    {(['h4', 'h1', 'm30', 'm15', 'm5', 'm1'] as const).map((sec) => {
                      const active = activeSection === sec;
                      return (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setActiveSection(sec)}
                          className={`order-2 sm:order-none col-span-1 h-9 rounded-xl px-1.5 sm:px-3 text-[12px] sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                            active
                              ? 'bg-white dark:bg-[#18243b] text-slate-900 dark:text-sky-100 ring-1 ring-slate-200/70 dark:ring-sky-400/20 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {sec.toUpperCase()}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setActiveSection('mtf')}
                      className={`order-1 sm:order-none col-span-3 sm:col-span-1 h-9 rounded-xl px-2.5 sm:px-3.5 text-[12px] sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                        activeSection === 'mtf'
                          ? 'bg-white dark:bg-[#18243b] text-slate-900 dark:text-sky-100 ring-1 ring-slate-200/70 dark:ring-sky-400/20 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      สถานะ H4–M1
                    </button>
                  </div>
                </div>
              )}

            {(!isWebMode || isChartTab) && (
              <button
                type="button"
                onClick={() => setIsDarkMode((d) => !d)}
                aria-pressed={isDarkMode}
                aria-label={isDarkMode ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดกลางคืน (Dark Mode)'}
                title={isDarkMode ? 'โหมดสว่าง' : 'โหมดกลางคืน'}
                className={`ml-auto items-center justify-center rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#0c1322] text-slate-700 dark:text-slate-200 shrink-0 shadow-2xs transition-colors hover:bg-slate-50 dark:hover:bg-[#141f35] focus-visible:outline-2 focus-visible:outline-sky-500 ${
                  isWebMode ? 'hidden sm:inline-flex h-[46px] w-[46px]' : 'inline-flex h-9 w-9'
                }`}
              >
                {isDarkMode ? (
                  <Sun className="h-4 w-4 text-amber-300" />
                ) : (
                  <Moon className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                )}
              </button>
            )}
          </div>

          {/* Asset Switcher (US100 / BTCUSD Bitcoin / XAUUSD Gold) on chart & status views */}
          {isChartTab && (
            <div className="mb-4 flex items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="เลือกสินทรัพย์"
                className={`rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#0c1322] p-1 shadow-2xs ${
                  isWebMode
                    ? 'grid flex-1 grid-cols-3 gap-1 sm:inline-flex sm:flex-initial sm:items-center'
                    : 'inline-flex flex-wrap items-center gap-1'
                }`}
              >
                {ALL_TRADING_SYMBOLS.map((sym) => {
                  const symSpec = SYMBOL_SPECS[sym];
                  const isActive = selectedSymbol === sym;
                  return (
                    <button
                      key={sym}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setSelectedSymbol(sym)}
                      className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-xl px-3.5 text-[13px] font-semibold whitespace-nowrap transition-all ${
                        isActive
                          ? 'bg-slate-900 dark:bg-sky-500/20 text-white dark:text-sky-200 dark:ring-1 dark:ring-sky-400/40 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <span>{sym}</span>
                      {!isWebMode && sym !== 'US100' && (
                        <span
                          className={`text-[11px] font-medium ${
                            isActive
                              ? 'text-slate-200 dark:text-sky-200/80'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          · {symSpec.shortLabel}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {isWebMode && (
                <button
                  type="button"
                  onClick={() => setIsDarkMode((d) => !d)}
                  aria-pressed={isDarkMode}
                  aria-label={isDarkMode ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดกลางคืน (Dark Mode)'}
                  title={isDarkMode ? 'โหมดสว่าง' : 'โหมดกลางคืน'}
                  className="inline-flex sm:hidden h-[46px] w-[46px] shrink-0 items-center justify-center rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#0c1322] text-slate-700 dark:text-slate-200 shadow-2xs transition-colors hover:bg-slate-50 dark:hover:bg-[#141f35] focus-visible:outline-2 focus-visible:outline-sky-500"
                >
                  {isDarkMode ? (
                    <Sun className="h-4 w-4 text-amber-300" />
                  ) : (
                    <Moon className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                  )}
                </button>
              )}

              {!isWebMode && (
                <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {SYMBOL_SPECS[selectedSymbol].brokerLabel} · {SYMBOL_SPECS[selectedSymbol].label}
                </span>
              )}
            </div>
          )}

          {/* Active Workspace View */}
          {activeSection === 't01' && (
            <div className="space-y-0">
              <StochM1ChartView
                key="stoch-m15-split-top"
                symbol={selectedSymbol}
                timeframe="M15"
                customPrefix={mql5Config.customPrefix}
                onSignalDetected={handleSignalDetected}
                onGoToTelegram={() => setActiveSection('telegram')}
                telegramSyncedReady={telegramSyncedReady}
                isWebMode={isWebMode}
                disableAlerts={true}
                splitRole="combined_top"
              />
              <StochM1ChartView
                key="stoch-m5-split-middle"
                symbol={selectedSymbol}
                timeframe="M5"
                customPrefix={mql5Config.customPrefix}
                onSignalDetected={handleSignalDetected}
                onGoToTelegram={() => setActiveSection('telegram')}
                telegramSyncedReady={telegramSyncedReady}
                isWebMode={isWebMode}
                disableAlerts={false}
                splitRole="combined_middle"
              />
              <StochM1ChartView
                key="stoch-m1-split-bottom"
                symbol={selectedSymbol}
                timeframe="M1"
                customPrefix={mql5Config.customPrefix}
                onSignalDetected={handleSignalDetected}
                onGoToTelegram={() => setActiveSection('telegram')}
                telegramSyncedReady={telegramSyncedReady}
                isWebMode={isWebMode}
                disableAlerts={true}
                splitRole="combined_bottom"
              />
            </div>
          )}

          {(activeSection === 'h4' ||
            activeSection === 'h1' ||
            activeSection === 'm30' ||
            activeSection === 'm15' ||
            activeSection === 'm5' ||
            activeSection === 'm1') && (
            <StochM1ChartView
              key={`stoch-${activeSection}`}
              symbol={selectedSymbol}
              timeframe={activeSection.toUpperCase() as StochTimeframe}
              customPrefix={mql5Config.customPrefix}
              onSignalDetected={handleSignalDetected}
              onGoToTelegram={() => setActiveSection('telegram')}
              telegramSyncedReady={telegramSyncedReady}
              isWebMode={isWebMode}
              disableAlerts={activeSection !== 'm5'}
            />
          )}

          {activeSection === 'mtf' && (
            <MultiTimeframeStatusWindow
              symbol={selectedSymbol}
              selectedTimeframe="M5"
              onSelectTimeframeForChart={(tf) => {
                setActiveSection(tf.toLowerCase() as ActiveSection);
              }}
              isWebMode={isWebMode}
            />
          )}

          {activeSection === 'mql5' && (
            <Mql5Studio config={mql5Config} onChangeConfig={setMql5Config} />
          )}

          {activeSection === 'android' && <AndroidSetupGuide />}

          {activeSection === 'telegram' && (
            <TelegramConfig
              mql5Config={mql5Config}
              onUpdateMql5Config={setMql5Config}
              onConfiguredChange={setTelegramSyncedReady}
            />
          )}

          {activeSection === 'sheets' && (
            <GoogleSheetsSync
              pendingSignals={signals}
              onMarkSignalsSynced={handleMarkSignalsSynced}
              onAddManualTestSignal={handleAddManualTestSignal}
            />
          )}

          {activeSection === 'deploy' && (
            <ServerDeployPanel
              onPreviewWebMode={() => {
                setDevPreviewWeb(true);
                setActiveSection('t01');
              }}
            />
          )}
        </main>

        {/* Quiet Clean Footer (shown in Studio mode only) */}
        {!isWebMode && (
          <footer className="border-t border-slate-200/80 dark:border-slate-800/90 bg-white dark:bg-[#0e1525] py-5 transition-colors duration-200">
            <div className="mx-auto flex max-w-6xl items-center justify-between px-4 text-xs text-slate-500 dark:text-slate-400 sm:px-6 lg:px-8">
              <span className="inline-flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
                <img
                  src={nbgLogoImg}
                  alt="โลโก้ NBG"
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 rounded-md bg-[#2b0a6b] object-cover ring-1 ring-purple-400/40 dark:ring-purple-500/40"
                />
                NBG
              </span>
              <span>US100 · BTCUSD · XAUUSD · H4 · H1 · M30 · M15 · M5 · M1</span>
            </div>
          </footer>
        )}
        <OfflineIndicator />
      </div>
    </MotionConfig>
  );
}
