export type StochSide = 'ABOVE_50' | 'BELOW_50';
export type StochSignalType = 'BUY' | 'SELL';
export type StochTimeframe = 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1';

export const ALL_STOCH_TIMEFRAMES: readonly StochTimeframe[] = [
  'H4',
  'H1',
  'M30',
  'M15',
  'M5',
  'M1',
];

export function getTimeframeBucketMinutes(timeframe: StochTimeframe): number {
  switch (timeframe) {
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

export type StochSignalMode =
  | 'wpr_50_cross'
  | 'wpr_extreme_ma20'
  | 'wpr_m30_pullback'
  | 'wpr_m1_m30_50_cross'
  | 'wpr_80_20_flip';
export type M30CisdBias = 'BUY' | 'SELL' | null;

export interface StochRawOhlcBar {
  index: number;
  timeLabel: string;
  timestampIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface StochM1Bar extends StochRawOhlcBar {
  stochK: number | null;
  wpr42?: number | null;
  stochD: number | null;
  ma20: number | null;
  m30Bias?: M30CisdBias;
  stochSwitchSide: StochSide | null;
  stochSignal: StochSignalType | null;
}

export interface LastStochSwitchInfo {
  side: StochSide;
  signal: StochSignalType;
  stochK: number;
  price: number;
  timeLabel: string;
  timestampIso: string;
  m30Bias?: M30CisdBias;
}

export interface WprMa20AlertState {
  sellArmed: boolean;
  sellCooldownNeedsBelow20: boolean;
  buyArmed: boolean;
  buyCooldownNeedsAbove80: boolean;
  lastSignal: StochSignalType | null;
}

export interface WprM30PullbackAlertState {
  lastM30Bias: M30CisdBias;
  buyArmed: boolean;
  sellArmed: boolean;
  lastSignal: StochSignalType | null;
}

export interface StochDetectionResult {
  bars: StochM1Bar[];
  currentSide: StochSide | null;
  latestStochK: number | null;
  latestClosedStochK: number | null;
  latestMa20?: number | null;
  lastSwitchInfo: LastStochSwitchInfo | null;
  wprMa20AlertState?: WprMa20AlertState;
  wprM30PullbackAlertState?: WprM30PullbackAlertState;
}

export const WPR_DEFAULT_PERIOD = 14;
export const WPR_UPPER_LEVEL = -20;
export const WPR_MID_LEVEL = -50;
export const WPR_LOWER_LEVEL = -80;

export function createInitialWprMa20AlertState(): WprMa20AlertState {
  return {
    sellArmed: false,
    sellCooldownNeedsBelow20: false,
    buyArmed: false,
    buyCooldownNeedsAbove80: false,
    lastSignal: null,
  };
}

export function createInitialWprM30PullbackAlertState(
  initialBias: M30CisdBias = null
): WprM30PullbackAlertState {
  return {
    lastM30Bias: initialBias,
    buyArmed: initialBias === 'BUY',
    sellArmed: initialBias === 'SELL',
    lastSignal: null,
  };
}

/**
 * M5 WPR(14) + M30 CISD Pullback State Machine:
 * - When M30 CISD is BUY (ขาขึ้น):
 *   1. Armed while M30 CISD === 'BUY' (re-arms if WPR recovers >= -50).
 *   2. Fires BUY ONCE when M5 bar closes with WPR < -80 (ต่ำกว่า 20).
 *   3. Locks BUY until WPR recovers >= -50 (หรือ M30 CISD เปลี่ยนทิศแล้วกลับมา BUY).
 * - When M30 CISD is SELL (ขาลง):
 *   1. Armed while M30 CISD === 'SELL' (re-arms if WPR drops <= -50).
 *   2. Fires SELL ONCE when M5 bar closes with WPR > -20 (สูงกว่า 80).
 *   3. Locks SELL until WPR drops <= -50 (หรือ M30 CISD เปลี่ยนทิศแล้วกลับมา SELL).
 */
export function stepWprM30PullbackBar(
  prev: WprM30PullbackAlertState,
  bar: { stochK: number | null; m30Bias: M30CisdBias }
): { nextState: WprM30PullbackAlertState; firedSignal: StochSignalType | null } {
  const m30Bias = bar.m30Bias ?? null;
  let lastM30Bias = prev.lastM30Bias;
  let buyArmed = prev.buyArmed;
  let sellArmed = prev.sellArmed;
  let lastSignal = prev.lastSignal;
  let firedSignal: StochSignalType | null = null;

  if (m30Bias !== lastM30Bias) {
    lastM30Bias = m30Bias;
    buyArmed = m30Bias === 'BUY';
    sellArmed = m30Bias === 'SELL';
  }

  const wpr = bar.stochK;
  if (wpr === null || !Number.isFinite(wpr)) {
    return {
      nextState: { lastM30Bias, buyArmed, sellArmed, lastSignal },
      firedSignal: null,
    };
  }

  if (m30Bias === 'BUY') {
    sellArmed = false;
    if (wpr >= WPR_MID_LEVEL) {
      buyArmed = true;
    } else if (buyArmed && wpr < WPR_LOWER_LEVEL) {
      firedSignal = 'BUY';
      lastSignal = 'BUY';
      buyArmed = false;
    }
  } else if (m30Bias === 'SELL') {
    buyArmed = false;
    if (wpr <= WPR_MID_LEVEL) {
      sellArmed = true;
    } else if (sellArmed && wpr > WPR_UPPER_LEVEL) {
      firedSignal = 'SELL';
      lastSignal = 'SELL';
      sellArmed = false;
    }
  } else {
    buyArmed = false;
    sellArmed = false;
  }

  return {
    nextState: {
      lastM30Bias,
      buyArmed,
      sellArmed,
      lastSignal,
    },
    firedSignal,
  };
}

/**
 * M1 WPR(14) + M30 CISD Pullback + Cross-50 State Machine:
 * - Same direction as M30 CISD only:
 *   1. M30 CISD === 'BUY': waits for M1 WPR(14) to close < -80 (< 20), then fires BUY ONCE when M1 closes > -50 (> 50).
 *   2. M30 CISD === 'SELL': waits for M1 WPR(14) to close > -20 (> 80), then fires SELL ONCE when M1 closes < -50 (< 50).
 */
export function stepWprM1M30PullbackBar(
  prev: WprM30PullbackAlertState,
  bar: { stochK: number | null; m30Bias: M30CisdBias }
): { nextState: WprM30PullbackAlertState; firedSignal: StochSignalType | null } {
  const m30Bias = bar.m30Bias ?? null;
  let lastM30Bias = prev.lastM30Bias;
  let buyArmed = prev.buyArmed;
  let sellArmed = prev.sellArmed;
  let lastSignal = prev.lastSignal;
  let firedSignal: StochSignalType | null = null;

  if (m30Bias !== lastM30Bias) {
    lastM30Bias = m30Bias;
    buyArmed = false;
    sellArmed = false;
  }

  const wpr = bar.stochK;
  if (wpr === null || !Number.isFinite(wpr)) {
    return {
      nextState: { lastM30Bias, buyArmed, sellArmed, lastSignal },
      firedSignal: null,
    };
  }

  if (m30Bias === 'BUY') {
    sellArmed = false;
    if (wpr < WPR_LOWER_LEVEL) {
      buyArmed = true;
    } else if (buyArmed && wpr > WPR_MID_LEVEL) {
      firedSignal = 'BUY';
      lastSignal = 'BUY';
      buyArmed = false;
    }
  } else if (m30Bias === 'SELL') {
    buyArmed = false;
    if (wpr > WPR_UPPER_LEVEL) {
      sellArmed = true;
    } else if (sellArmed && wpr < WPR_MID_LEVEL) {
      firedSignal = 'SELL';
      lastSignal = 'SELL';
      sellArmed = false;
    }
  } else {
    buyArmed = false;
    sellArmed = false;
  }

  return {
    nextState: {
      lastM30Bias,
      buyArmed,
      sellArmed,
      lastSignal,
    },
    firedSignal,
  };
}

/**
 * Pure WPR(14) 80 / 20 Flip State Machine (M5 & M15):
 * - Fires SELL ONCE when closed bar WPR > -20 (> 80 on 0..100 scale) if previous alerted side was not 'BELOW_50' (80 side).
 * - Fires BUY ONCE when closed bar WPR < -80 (< 20 on 0..100 scale) if previous alerted side was not 'ABOVE_50' (20 side).
 * - Stays locked on that side until a closed bar hits the opposite extreme (> -20 vs < -80), preventing duplicate same-side alerts.
 */
export function stepWpr8020FlipBar(
  prevSide: StochSide | null,
  stochK: number | null
): { nextSide: StochSide | null; firedSignal: StochSignalType | null } {
  if (stochK === null || !Number.isFinite(stochK)) {
    return { nextSide: prevSide, firedSignal: null };
  }

  if (stochK > WPR_UPPER_LEVEL) {
    if (prevSide !== 'BELOW_50') {
      return { nextSide: 'BELOW_50', firedSignal: 'SELL' };
    }
    return { nextSide: prevSide, firedSignal: null };
  }

  if (stochK < WPR_LOWER_LEVEL) {
    if (prevSide !== 'ABOVE_50') {
      return { nextSide: 'ABOVE_50', firedSignal: 'BUY' };
    }
    return { nextSide: prevSide, firedSignal: null };
  }

  return { nextSide: prevSide, firedSignal: null };
}

/**
 * Legacy M5 WPR(14) + SMA(20) Closed-Bar Alert State Machine (kept for unit compatibility).
 */
export function stepWprMa20AlertBar(
  prev: WprMa20AlertState,
  bar: { stochK: number | null; close: number; ma20: number | null }
): { nextState: WprMa20AlertState; firedSignal: StochSignalType | null } {
  const wpr = bar.stochK;
  if (wpr === null || !Number.isFinite(wpr)) {
    return { nextState: prev, firedSignal: null };
  }

  let sellArmed = prev.sellArmed;
  let sellCooldownNeedsBelow20 = prev.sellCooldownNeedsBelow20;
  let buyArmed = prev.buyArmed;
  let buyCooldownNeedsAbove80 = prev.buyCooldownNeedsAbove80;
  let lastSignal = prev.lastSignal;
  let firedSignal: StochSignalType | null = null;

  const hasMa = bar.ma20 !== null && Number.isFinite(bar.ma20);

  if (
    sellArmed &&
    !sellCooldownNeedsBelow20 &&
    wpr < WPR_MID_LEVEL &&
    hasMa &&
    bar.close < (bar.ma20 as number)
  ) {
    firedSignal = 'SELL';
    lastSignal = 'SELL';
    sellArmed = false;
    sellCooldownNeedsBelow20 = true;
  } else if (
    buyArmed &&
    !buyCooldownNeedsAbove80 &&
    wpr > WPR_MID_LEVEL &&
    hasMa &&
    bar.close > (bar.ma20 as number)
  ) {
    firedSignal = 'BUY';
    lastSignal = 'BUY';
    buyArmed = false;
    buyCooldownNeedsAbove80 = true;
  }

  if (wpr > WPR_UPPER_LEVEL) {
    buyCooldownNeedsAbove80 = false;
    buyArmed = false;
    if (!sellCooldownNeedsBelow20) {
      sellArmed = true;
    }
  }
  if (wpr < WPR_LOWER_LEVEL) {
    sellCooldownNeedsBelow20 = false;
    sellArmed = false;
    if (!buyCooldownNeedsAbove80) {
      buyArmed = true;
    }
  }

  return {
    nextState: {
      sellArmed,
      sellCooldownNeedsBelow20,
      buyArmed,
      buyCooldownNeedsAbove80,
      lastSignal,
    },
    firedSignal,
  };
}

export interface DetectStochOptions {
  /** Set true on live/sim feeds where the final candle is still open/forming */
  excludeLastBar?: boolean;
  /** Initial persisted side before scanning bars */
  initialSide?: StochSide | null;
  signalMode?: StochSignalMode;
  /** Period used for signal detection when different from chart WPR(14) (e.g. 42 for M5 alerts) */
  signalPeriod?: number;
  /** Also compute and attach wpr42 on each bar */
  includeWpr42?: boolean;
  m30BiasByBar?: M30CisdBias[];
  fixedM30Bias?: M30CisdBias;
  period?: number;
  kPeriod?: number;
  upperLevel?: number;
  midLevel?: number;
  lowerLevel?: number;
  maPeriod?: number;
}

/**
 * Exact MT5 Williams' Percent Range iWPR(14) with Levels -80, -50, -20 + SMA(20)
 * Supports 'wpr_m30_pullback' (M5 M30-CISD pullback) and 'wpr_m1_m30_50_cross' (M1 M30-CISD pullback + 50 cross-back).
 */
export function detectStochOnBars(
  rawBars: StochRawOhlcBar[],
  options?: DetectStochOptions
): StochDetectionResult {
  const n = rawBars.length;
  if (n === 0) {
    return {
      bars: [],
      currentSide: options?.initialSide ?? null,
      latestStochK: null,
      latestClosedStochK: null,
      latestMa20: null,
      lastSwitchInfo: null,
      wprMa20AlertState: createInitialWprMa20AlertState(),
      wprM30PullbackAlertState: createInitialWprM30PullbackAlertState(
        options?.fixedM30Bias ?? null
      ),
    };
  }

  const period = options?.period ?? options?.kPeriod ?? WPR_DEFAULT_PERIOD;
  const signalPeriod = options?.signalPeriod ?? period;
  const needWpr42 = Boolean(options?.includeWpr42) || signalPeriod === 42;
  const midLevel = options?.midLevel ?? WPR_MID_LEVEL;
  const maPeriod = options?.maPeriod ?? 20;
  const excludeLastBar = Boolean(options?.excludeLastBar);
  const signalMode: StochSignalMode = options?.signalMode ?? 'wpr_m30_pullback';

  // Moving Average: Period 20, Shift 0, Method Simple, Apply to Close
  const maValues: Array<number | null> = new Array(n).fill(null);
  let closeSum = 0;
  for (let i = 0; i < n; i++) {
    closeSum += rawBars[i].close;
    if (i >= maPeriod) {
      closeSum -= rawBars[i - maPeriod].close;
    }
    if (i >= maPeriod - 1) {
      maValues[i] = Number((closeSum / maPeriod).toFixed(4));
    }
  }

  // MT5 Williams' Percent Range: %R = -100 * (HighestHigh(N) - Close) / (HighestHigh(N) - LowestLow(N))
  const wprValues: Array<number | null> = new Array(n).fill(null);
  for (let i = period - 1; i < n; i++) {
    let highestHigh = -Infinity;
    let lowestLow = Infinity;
    for (let j = i - (period - 1); j <= i; j++) {
      if (rawBars[j].high > highestHigh) highestHigh = rawBars[j].high;
      if (rawBars[j].low < lowestLow) lowestLow = rawBars[j].low;
    }
    const denom = highestHigh - lowestLow;
    const rawWpr = denom > 0 ? -100 * ((highestHigh - rawBars[i].close) / denom) : -50;
    wprValues[i] = Math.max(-100, Math.min(0, Math.round(rawWpr * 100) / 100));
  }

  const wpr42Values: Array<number | null> = needWpr42 ? new Array(n).fill(null) : [];
  if (needWpr42) {
    const p42 = 42;
    for (let i = p42 - 1; i < n; i++) {
      let highestHigh = -Infinity;
      let lowestLow = Infinity;
      for (let j = i - (p42 - 1); j <= i; j++) {
        if (rawBars[j].high > highestHigh) highestHigh = rawBars[j].high;
        if (rawBars[j].low < lowestLow) lowestLow = rawBars[j].low;
      }
      const denom = highestHigh - lowestLow;
      const rawWpr = denom > 0 ? -100 * ((highestHigh - rawBars[i].close) / denom) : -50;
      wpr42Values[i] = Math.max(-100, Math.min(0, Math.round(rawWpr * 100) / 100));
    }
  }

  let currentSide: StochSide | null = options?.initialSide ?? null;
  let lastSwitchInfo: LastStochSwitchInfo | null = null;
  let alertState = createInitialWprMa20AlertState();
  let pullbackState = createInitialWprM30PullbackAlertState(null);
  const bars: StochM1Bar[] = [];

  for (let i = 0; i < n; i++) {
    const bar = rawBars[i];
    const wprVal = wprValues[i];
    const wpr42Val = needWpr42 ? wpr42Values[i] : null;
    const sigWprVal = signalPeriod === 42 ? wpr42Val : wprVal;
    const ma20 = maValues[i];
    const barM30Bias: M30CisdBias =
      options?.m30BiasByBar !== undefined
        ? options.m30BiasByBar[i] ?? null
        : options?.fixedM30Bias ?? null;
    const isOpenFormingBar = excludeLastBar && i === n - 1;

    let stochSwitchSide: StochSide | null = null;
    let stochSignal: StochSignalType | null = null;

    if (!isOpenFormingBar && sigWprVal !== null) {
      if (signalMode === 'wpr_80_20_flip') {
        const stepped = stepWpr8020FlipBar(currentSide, sigWprVal);
        currentSide = stepped.nextSide;
        if (stepped.firedSignal === 'BUY') {
          stochSwitchSide = 'ABOVE_50';
          stochSignal = 'BUY';
          lastSwitchInfo = {
            side: 'ABOVE_50',
            signal: 'BUY',
            stochK: sigWprVal,
            price: bar.close,
            timeLabel: bar.timeLabel,
            timestampIso: bar.timestampIso,
          };
        } else if (stepped.firedSignal === 'SELL') {
          stochSwitchSide = 'BELOW_50';
          stochSignal = 'SELL';
          lastSwitchInfo = {
            side: 'BELOW_50',
            signal: 'SELL',
            stochK: sigWprVal,
            price: bar.close,
            timeLabel: bar.timeLabel,
            timestampIso: bar.timestampIso,
          };
        }
      } else if (wprVal !== null) {
        if (signalMode === 'wpr_m30_pullback' || signalMode === 'wpr_m1_m30_50_cross') {
          const stepped =
            signalMode === 'wpr_m1_m30_50_cross'
              ? stepWprM1M30PullbackBar(pullbackState, {
                  stochK: wprVal,
                  m30Bias: barM30Bias,
                })
              : stepWprM30PullbackBar(pullbackState, {
                  stochK: wprVal,
                  m30Bias: barM30Bias,
                });
          pullbackState = stepped.nextState;
          if (stepped.firedSignal === 'BUY') {
            stochSwitchSide = 'ABOVE_50';
            stochSignal = 'BUY';
            currentSide = 'ABOVE_50';
            lastSwitchInfo = {
              side: 'ABOVE_50',
              signal: 'BUY',
              stochK: wprVal,
              price: bar.close,
              timeLabel: bar.timeLabel,
              timestampIso: bar.timestampIso,
              m30Bias: barM30Bias,
            };
          } else if (stepped.firedSignal === 'SELL') {
            stochSwitchSide = 'BELOW_50';
            stochSignal = 'SELL';
            currentSide = 'BELOW_50';
            lastSwitchInfo = {
              side: 'BELOW_50',
              signal: 'SELL',
              stochK: wprVal,
              price: bar.close,
              timeLabel: bar.timeLabel,
              timestampIso: bar.timestampIso,
              m30Bias: barM30Bias,
            };
          }
        } else if (signalMode === 'wpr_extreme_ma20') {
          const stepped = stepWprMa20AlertBar(alertState, {
            stochK: wprVal,
            close: bar.close,
            ma20,
          });
          alertState = stepped.nextState;
          if (stepped.firedSignal === 'SELL') {
            stochSwitchSide = 'BELOW_50';
            stochSignal = 'SELL';
            currentSide = 'BELOW_50';
            lastSwitchInfo = {
              side: 'BELOW_50',
              signal: 'SELL',
              stochK: wprVal,
              price: bar.close,
              timeLabel: bar.timeLabel,
              timestampIso: bar.timestampIso,
            };
          } else if (stepped.firedSignal === 'BUY') {
            stochSwitchSide = 'ABOVE_50';
            stochSignal = 'BUY';
            currentSide = 'ABOVE_50';
            lastSwitchInfo = {
              side: 'ABOVE_50',
              signal: 'BUY',
              stochK: wprVal,
              price: bar.close,
              timeLabel: bar.timeLabel,
              timestampIso: bar.timestampIso,
            };
          }
        } else {
          if (wprVal < midLevel) {
            if (currentSide === 'ABOVE_50') {
              stochSwitchSide = 'BELOW_50';
              stochSignal = 'SELL';
              currentSide = 'BELOW_50';
              lastSwitchInfo = {
                side: 'BELOW_50',
                signal: 'SELL',
                stochK: wprVal,
                price: bar.close,
                timeLabel: bar.timeLabel,
                timestampIso: bar.timestampIso,
              };
            } else if (currentSide === null) {
              currentSide = 'BELOW_50';
            }
          } else if (wprVal > midLevel) {
            if (currentSide === 'BELOW_50') {
              stochSwitchSide = 'ABOVE_50';
              stochSignal = 'BUY';
              currentSide = 'ABOVE_50';
              lastSwitchInfo = {
                side: 'ABOVE_50',
                signal: 'BUY',
                stochK: wprVal,
                price: bar.close,
                timeLabel: bar.timeLabel,
                timestampIso: bar.timestampIso,
              };
            } else if (currentSide === null) {
              currentSide = 'ABOVE_50';
            }
          }
        }
      }
    }

    bars.push({
      ...bar,
      index: i,
      stochK: wprVal,
      ...(needWpr42 ? { wpr42: wpr42Val } : {}),
      stochD: null,
      ma20,
      m30Bias: barM30Bias,
      stochSwitchSide,
      stochSignal,
    });
  }

  const latestBar = bars[bars.length - 1];
  const latestClosedBar = bars.length >= 2 ? bars[bars.length - 2] : latestBar;
  const closedSignalWpr =
    signalPeriod === 42
      ? latestClosedBar?.wpr42 ?? null
      : latestClosedBar?.stochK ?? null;

  if (
    (signalMode === 'wpr_80_20_flip' ||
      signalMode === 'wpr_m30_pullback' ||
      signalMode === 'wpr_m1_m30_50_cross' ||
      signalMode === 'wpr_extreme_ma20') &&
    currentSide === null &&
    closedSignalWpr !== null
  ) {
    currentSide =
      closedSignalWpr < midLevel
        ? 'BELOW_50'
        : closedSignalWpr > midLevel
        ? 'ABOVE_50'
        : null;
  }

  return {
    bars,
    currentSide,
    latestStochK: latestBar?.stochK ?? null,
    latestClosedStochK: latestClosedBar?.stochK ?? null,
    latestMa20: latestBar?.ma20 ?? null,
    lastSwitchInfo,
    wprMa20AlertState: alertState,
    wprM30PullbackAlertState: pullbackState,
  };
}

/**
 * Ultra-fast incremental live tick update: updates ONLY the final forming bar's OHLC, WPR(14), and MA(20)
 * without cloning or recomputing all historical bars. Returns the exact same reference
 * when price did not change the forming bar.
 */
export function updateFormingBarWprOnly(
  prev: StochDetectionResult,
  price: number,
  period: number = WPR_DEFAULT_PERIOD,
  maPeriod: number = 20
): StochDetectionResult {
  const n = prev.bars.length;
  if (n === 0 || !Number.isFinite(price) || price <= 0) return prev;
  const lastIdx = n - 1;
  const lastBar = prev.bars[lastIdx];
  const nextHigh = Math.max(lastBar.high, price);
  const nextLow = Math.min(lastBar.low, price);
  if (
    price === lastBar.close &&
    nextHigh === lastBar.high &&
    nextLow === lastBar.low
  ) {
    return prev;
  }

  let nextWpr: number | null = lastBar.stochK;
  if (n >= period) {
    let highestHigh = nextHigh;
    let lowestLow = nextLow;
    const startIdx = n - period;
    for (let j = startIdx; j < lastIdx; j++) {
      const b = prev.bars[j];
      if (b.high > highestHigh) highestHigh = b.high;
      if (b.low < lowestLow) lowestLow = b.low;
    }
    const denom = highestHigh - lowestLow;
    const rawWpr = denom > 0 ? -100 * ((highestHigh - price) / denom) : -50;
    nextWpr = Math.max(-100, Math.min(0, Math.round(rawWpr * 100) / 100));
  }

  let nextWpr42 = lastBar.wpr42;
  if (lastBar.wpr42 !== undefined && n >= 42) {
    let hh42 = nextHigh;
    let ll42 = nextLow;
    const start42 = n - 42;
    for (let j = start42; j < lastIdx; j++) {
      const b = prev.bars[j];
      if (b.high > hh42) hh42 = b.high;
      if (b.low < ll42) ll42 = b.low;
    }
    const denom42 = hh42 - ll42;
    const rawWpr42 = denom42 > 0 ? -100 * ((hh42 - price) / denom42) : -50;
    nextWpr42 = Math.max(-100, Math.min(0, Math.round(rawWpr42 * 100) / 100));
  }

  let nextMa20: number | null = lastBar.ma20;
  if (n >= maPeriod) {
    let sum = price;
    for (let j = n - maPeriod; j < lastIdx; j++) {
      sum += prev.bars[j].close;
    }
    nextMa20 = Number((sum / maPeriod).toFixed(4));
  }

  const nextBars = prev.bars.slice();
  nextBars[lastIdx] = {
    ...lastBar,
    close: price,
    high: nextHigh,
    low: nextLow,
    stochK: nextWpr,
    ...(lastBar.wpr42 !== undefined ? { wpr42: nextWpr42 } : {}),
    ma20: nextMa20,
  };

  return {
    ...prev,
    bars: nextBars,
    latestStochK: nextWpr,
    latestMa20: nextMa20,
  };
}
