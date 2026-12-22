import { SYMBOL_SPECS, type TradingSymbol } from './aoSimulator';
import {
  type M30CisdBias,
  type StochDetectionResult,
  type StochM1Bar,
  type StochRawOhlcBar,
  type StochSide,
  type StochSignalMode,
  type StochTimeframe,
  detectStochOnBars,
  getTimeframeBucketMinutes,
} from './stochDetector';

function signalModeForTf(timeframe: StochTimeframe): StochSignalMode {
  if (timeframe === 'M5') return 'wpr_80_20_flip';
  return 'wpr_50_cross';
}

function signalPeriodForTf(timeframe: StochTimeframe): number {
  return timeframe === 'M5' ? 42 : 14;
}

function roundToDigits(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function formatM1Time(date: Date, timeframe: StochTimeframe = 'M5'): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (timeframe === 'H4' || timeframe === 'H1') {
    const dd = String(date.getDate()).padStart(2, '0');
    const mo = String(date.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mo} ${hh}:${mm}`;
  }
  return `${hh}:${mm}`;
}

// Cyclic price pattern designed to swing Williams' Percent Range WPR(14) smoothly across -50 (-20 to -80)
const STOCH_M1_CYCLE = [
  0.55, 0.72, 0.85, 0.92, 0.78, 0.65, 0.45,
  -0.25, -0.45, -0.68, -0.82, -0.95, -0.88, -0.72,
  -0.55, -0.35, 0.15, 0.35, 0.58, 0.78, 0.92,
  0.84, 0.62, -0.18, -0.52, -0.78, -0.92, -0.64,
];

function getIntervalMs(timeframe: StochTimeframe = 'M5'): number {
  return getTimeframeBucketMinutes(timeframe) * 60 * 1000;
}

function getTfStepMult(timeframe: StochTimeframe = 'M5'): number {
  switch (timeframe) {
    case 'H4':
      return 3.1;
    case 'H1':
      return 1.85;
    case 'M30':
      return 1.35;
    case 'M15':
      return 1.0;
    case 'M5':
      return 0.65;
    case 'M1':
      return 0.35;
  }
}

export function planNextStochM1CloseDelta(
  barTimestampOrIndex: string | number,
  symbol: TradingSymbol = 'US100',
  timeframe: StochTimeframe = 'M5'
): number {
  const spec = SYMBOL_SPECS[symbol];
  const tfMult = getTfStepMult(timeframe);
  const barStep = spec.stepSize * tfMult;
  const intervalMs = getIntervalMs(timeframe);
  const waveIdx =
    typeof barTimestampOrIndex === 'string'
      ? Math.round(new Date(barTimestampOrIndex).getTime() / intervalMs)
      : barTimestampOrIndex;
  const len = STOCH_M1_CYCLE.length;
  const phase = ((waveIdx % len) + len) % len;
  const macroWave = Math.sin((waveIdx / 36) * Math.PI * 2) * 0.55;
  return (STOCH_M1_CYCLE[phase] + macroWave) * barStep;
}

export function generateInitialStochM1Series(
  symbol: TradingSymbol = 'US100',
  count = 360,
  timeframe: StochTimeframe = 'M5',
  m30Bias: M30CisdBias = 'BUY'
): StochDetectionResult {
  const spec = SYMBOL_SPECS[symbol];
  const tfMult = getTfStepMult(timeframe);
  const barStep = spec.stepSize * tfMult;
  const intervalMs = getIntervalMs(timeframe);
  const rawBars: StochRawOhlcBar[] = [];

  const nowMs = Math.floor(Date.now() / intervalMs) * intervalMs;
  let price = spec.basePrice;

  for (let i = 0; i < count; i++) {
    const barTime = new Date(nowMs - (count - 1 - i) * intervalMs);
    const delta = planNextStochM1CloseDelta(barTime.toISOString(), symbol, timeframe);
    const open = roundToDigits(price, spec.digits);
    const close = roundToDigits(open + delta, spec.digits);
    const wickUp = Math.abs(Math.sin(i * 1.9)) * barStep * 0.35 + barStep * 0.08;
    const wickDown = Math.abs(Math.cos(i * 1.7)) * barStep * 0.35 + barStep * 0.08;
    const high = roundToDigits(Math.max(open, close) + wickUp, spec.digits);
    const low = roundToDigits(Math.min(open, close) - wickDown, spec.digits);

    rawBars.push({
      index: i,
      timeLabel: formatM1Time(barTime, timeframe),
      timestampIso: barTime.toISOString(),
      open,
      high,
      low,
      close,
    });

    price = close;
  }

  const biasSpan =
    timeframe === 'M1'
      ? 90
      : timeframe === 'M5'
      ? 36
      : timeframe === 'M15'
      ? 24
      : timeframe === 'M30'
      ? 16
      : timeframe === 'H1'
      ? 12
      : 8;
  const m30BiasByBar: M30CisdBias[] = rawBars.map((_, idx) =>
    Math.floor(idx / biasSpan) % 2 === 0 ? 'BUY' : 'SELL'
  );

  return detectStochOnBars(rawBars, {
    excludeLastBar: true,
    signalMode: signalModeForTf(timeframe),
    signalPeriod: signalPeriodForTf(timeframe),
    includeWpr42: timeframe === 'M5' || timeframe === 'M1',
    m30BiasByBar,
    fixedM30Bias: m30Bias,
  });
}

export function tickFormingStochM1Bar(
  existingBars: StochM1Bar[],
  nextPrice: number,
  symbol: TradingSymbol = 'US100',
  timeframe: StochTimeframe = 'M5',
  m30Bias: M30CisdBias = 'BUY'
): StochDetectionResult {
  const spec = SYMBOL_SPECS[symbol];
  if (existingBars.length === 0) {
    return generateInitialStochM1Series(symbol, 360, timeframe, m30Bias);
  }

  const rawBars: StochRawOhlcBar[] = [];
  const biasArray: M30CisdBias[] = [];

  for (let idx = 0; idx < existingBars.length; idx++) {
    const b = existingBars[idx];
    biasArray.push(b.m30Bias ?? m30Bias ?? null);
    if (idx !== existingBars.length - 1) {
      rawBars.push({
        index: idx,
        timeLabel: b.timeLabel,
        timestampIso: b.timestampIso,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    } else {
      const clampedClose = roundToDigits(nextPrice, spec.digits);
      rawBars.push({
        index: idx,
        timeLabel: b.timeLabel,
        timestampIso: b.timestampIso,
        open: b.open,
        high: roundToDigits(Math.max(b.high, clampedClose), spec.digits),
        low: roundToDigits(Math.min(b.low, clampedClose), spec.digits),
        close: clampedClose,
      });
    }
  }

  return detectStochOnBars(rawBars, {
    excludeLastBar: true,
    signalMode: signalModeForTf(timeframe),
    signalPeriod: signalPeriodForTf(timeframe),
    includeWpr42: timeframe === 'M5' || timeframe === 'M1',
    m30BiasByBar: biasArray,
    fixedM30Bias: m30Bias,
  });
}

export function finalizeStochM1BarAndOpenNext(
  existingBars: StochM1Bar[],
  finalClose: number,
  symbol: TradingSymbol = 'US100',
  timeframe: StochTimeframe = 'M5',
  m30Bias: M30CisdBias = 'BUY'
): StochDetectionResult {
  const spec = SYMBOL_SPECS[symbol];
  const intervalMs = getIntervalMs(timeframe);
  if (existingBars.length === 0) {
    return generateInitialStochM1Series(symbol, 360, timeframe, m30Bias);
  }

  const rawBars: StochRawOhlcBar[] = [];
  const biasArray: M30CisdBias[] = [];

  for (let idx = 0; idx < existingBars.length; idx++) {
    const b = existingBars[idx];
    biasArray.push(idx === existingBars.length - 1 ? m30Bias : (b.m30Bias ?? m30Bias ?? null));
    if (idx !== existingBars.length - 1) {
      rawBars.push({
        index: idx,
        timeLabel: b.timeLabel,
        timestampIso: b.timestampIso,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    } else {
      const closedVal = roundToDigits(finalClose, spec.digits);
      rawBars.push({
        index: idx,
        timeLabel: b.timeLabel,
        timestampIso: b.timestampIso,
        open: b.open,
        high: roundToDigits(Math.max(b.high, b.open, closedVal), spec.digits),
        low: roundToDigits(Math.min(b.low, b.open, closedVal), spec.digits),
        close: closedVal,
      });
    }
  }

  const lastClosed = rawBars[rawBars.length - 1];
  const nextDate = new Date(new Date(lastClosed.timestampIso).getTime() + intervalMs);
  rawBars.push({
    index: rawBars.length,
    timeLabel: formatM1Time(nextDate, timeframe),
    timestampIso: nextDate.toISOString(),
    open: lastClosed.close,
    high: lastClosed.close,
    low: lastClosed.close,
    close: lastClosed.close,
  });
  biasArray.push(m30Bias);

  const trimStart = Math.max(0, rawBars.length - 360);
  const trimmed = rawBars.slice(trimStart).map((b, idx) => ({ ...b, index: idx }));
  const trimmedBias = biasArray.slice(trimStart);
  return detectStochOnBars(trimmed, {
    excludeLastBar: true,
    signalMode: signalModeForTf(timeframe),
    signalPeriod: signalPeriodForTf(timeframe),
    includeWpr42: timeframe === 'M5' || timeframe === 'M1',
    m30BiasByBar: trimmedBias,
    fixedM30Bias: m30Bias,
  });
}

export function appendNextStochM1Bar(
  existingBars: StochM1Bar[],
  symbol: TradingSymbol = 'US100',
  forceTarget?: StochSide,
  timeframe: StochTimeframe = 'M5',
  m30Bias: M30CisdBias = 'BUY'
): StochDetectionResult {
  const spec = SYMBOL_SPECS[symbol];
  const tfMult = getTfStepMult(timeframe);
  const barStep = spec.stepSize * tfMult;
  const intervalMs = getIntervalMs(timeframe);

  const closedPrefix = existingBars.slice(0, -1);
  const sourceBars = closedPrefix.length >= 18 ? closedPrefix : existingBars;
  const rawBars: StochRawOhlcBar[] = sourceBars.map((b) => ({
    index: b.index,
    timeLabel: b.timeLabel,
    timestampIso: b.timestampIso,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
  }));
  const biasArray: M30CisdBias[] = sourceBars.map((b) => b.m30Bias ?? m30Bias ?? null);

  const activeSimBias: M30CisdBias =
    forceTarget === 'ABOVE_50' ? 'BUY' : forceTarget === 'BELOW_50' ? 'SELL' : m30Bias;

  const pushClosedBar = (open: number, close: number, biasOverride: M30CisdBias = activeSimBias) => {
    const last = rawBars[rawBars.length - 1];
    const nextDate = new Date(new Date(last.timestampIso).getTime() + intervalMs);
    const high = roundToDigits(Math.max(open, close) + barStep * 0.16, spec.digits);
    const low = roundToDigits(Math.min(open, close) - barStep * 0.16, spec.digits);
    rawBars.push({
      index: rawBars.length,
      timeLabel: formatM1Time(nextDate, timeframe),
      timestampIso: nextDate.toISOString(),
      open: roundToDigits(open, spec.digits),
      high,
      low,
      close: roundToDigits(close, spec.digits),
    });
    biasArray.push(biasOverride);
  };

  const sigMode = signalModeForTf(timeframe);
  const sigPeriod = signalPeriodForTf(timeframe);
  const needWpr42 = timeframe === 'M5' || timeframe === 'M1';

  if (forceTarget) {
    if (sigMode === 'wpr_80_20_flip') {
      const wantSignal = forceTarget === 'ABOVE_50' ? 'BUY' : 'SELL';
      let check = detectStochOnBars(rawBars, {
        excludeLastBar: false,
        signalMode: sigMode,
        signalPeriod: sigPeriod,
        includeWpr42: needWpr42,
      });

      // If currently on the same side, push to opposite extreme first so the new side flip is allowed
      if (check.currentSide === forceTarget) {
        const oppDir = forceTarget === 'ABOVE_50' ? 1 : -1;
        for (let step = 0; step < 50; step++) {
          const lastClose = rawBars[rawBars.length - 1].close;
          pushClosedBar(lastClose, lastClose + oppDir * barStep * 2.4);
          check = detectStochOnBars(rawBars, {
            excludeLastBar: false,
            signalMode: sigMode,
            signalPeriod: sigPeriod,
            includeWpr42: needWpr42,
          });
          if (check.currentSide !== forceTarget) {
            break;
          }
        }
      }

      // Now drive into target extreme (< -80 for BUY / > -20 for SELL)
      const targetDir = wantSignal === 'BUY' ? -1 : 1;
      for (let step = 0; step < 50; step++) {
        const lastClose = rawBars[rawBars.length - 1].close;
        pushClosedBar(lastClose, lastClose + targetDir * barStep * 2.4);
        check = detectStochOnBars(rawBars, {
          excludeLastBar: false,
          signalMode: sigMode,
          signalPeriod: sigPeriod,
          includeWpr42: needWpr42,
        });
        const lastBar = check.bars[check.bars.length - 1];
        if (lastBar?.stochSignal === wantSignal) {
          break;
        }
      }
    } else if (sigMode === 'wpr_m30_pullback') {
      const wantSignal = forceTarget === 'ABOVE_50' ? 'BUY' : 'SELL';
      const targetBias: M30CisdBias = wantSignal;
      let check = detectStochOnBars(rawBars, {
        excludeLastBar: false,
        signalMode: sigMode,
        m30BiasByBar: biasArray,
      });
      let pbState = check.wprM30PullbackAlertState;

      // Reset across -50 if already locked in the target M30 bias
      if (
        (wantSignal === 'BUY' && pbState?.lastM30Bias === 'BUY' && !pbState.buyArmed) ||
        (wantSignal === 'SELL' && pbState?.lastM30Bias === 'SELL' && !pbState.sellArmed)
      ) {
        const resetDir = wantSignal === 'BUY' ? 1 : -1;
        for (let step = 0; step < 22; step++) {
          const lastClose = rawBars[rawBars.length - 1].close;
          pushClosedBar(lastClose, lastClose + resetDir * barStep * 2.4, targetBias);
          check = detectStochOnBars(rawBars, {
            excludeLastBar: false,
            signalMode: sigMode,
            m30BiasByBar: biasArray,
          });
          pbState = check.wprM30PullbackAlertState;
          if (
            (wantSignal === 'BUY' && pbState?.buyArmed) ||
            (wantSignal === 'SELL' && pbState?.sellArmed)
          ) {
            break;
          }
        }
      }

      // Now pull back into extreme: < -80 for M30 BUY, > -20 for M30 SELL
      const pullbackDir = wantSignal === 'BUY' ? -1 : 1;
      for (let step = 0; step < 26; step++) {
        const lastClose = rawBars[rawBars.length - 1].close;
        pushClosedBar(lastClose, lastClose + pullbackDir * barStep * 2.4, targetBias);
        check = detectStochOnBars(rawBars, {
          excludeLastBar: false,
          signalMode: sigMode,
          m30BiasByBar: biasArray,
        });
        const lastBar = check.bars[check.bars.length - 1];
        if (lastBar?.stochSignal === wantSignal) {
          break;
        }
      }
    } else if (sigMode === 'wpr_m1_m30_50_cross') {
      const wantSignal = forceTarget === 'ABOVE_50' ? 'BUY' : 'SELL';
      const targetBias: M30CisdBias = wantSignal;
      let check = detectStochOnBars(rawBars, {
        excludeLastBar: false,
        signalMode: sigMode,
        m30BiasByBar: biasArray,
      });
      let pbState = check.wprM30PullbackAlertState;

      // Step 1: Arm in extreme zone (< -80 for BUY, > -20 for SELL) under target M30 bias
      const isArmed =
        pbState?.lastM30Bias === targetBias &&
        (wantSignal === 'BUY' ? pbState.buyArmed : pbState.sellArmed);
      if (!isArmed) {
        const extremeDir = wantSignal === 'BUY' ? -1 : 1;
        for (let step = 0; step < 24; step++) {
          const lastClose = rawBars[rawBars.length - 1].close;
          pushClosedBar(lastClose, lastClose + extremeDir * barStep * 2.4, targetBias);
          check = detectStochOnBars(rawBars, {
            excludeLastBar: false,
            signalMode: sigMode,
            m30BiasByBar: biasArray,
          });
          pbState = check.wprM30PullbackAlertState;
          if (
            pbState?.lastM30Bias === targetBias &&
            (wantSignal === 'BUY' ? pbState.buyArmed : pbState.sellArmed)
          ) {
            break;
          }
        }
      }

      // Step 2: Reverse back across -50 (> -50 for BUY, < -50 for SELL)
      const crossDir = wantSignal === 'BUY' ? 1 : -1;
      for (let step = 0; step < 26; step++) {
        const lastClose = rawBars[rawBars.length - 1].close;
        pushClosedBar(lastClose, lastClose + crossDir * barStep * 2.4, targetBias);
        check = detectStochOnBars(rawBars, {
          excludeLastBar: false,
          signalMode: sigMode,
          m30BiasByBar: biasArray,
        });
        const lastBar = check.bars[check.bars.length - 1];
        if (lastBar?.stochSignal === wantSignal) {
          break;
        }
      }
    } else {
      const currentRes = detectStochOnBars(rawBars, { excludeLastBar: false, signalMode: sigMode });
      if (currentRes.currentSide === forceTarget) {
        const oppDir = forceTarget === 'ABOVE_50' ? -1 : 1;
        for (let step = 0; step < 20; step++) {
          const lastClose = rawBars[rawBars.length - 1].close;
          pushClosedBar(lastClose, lastClose + oppDir * barStep * 2.1);
          const check = detectStochOnBars(rawBars, { excludeLastBar: false, signalMode: sigMode });
          const oppWpr = check.bars[check.bars.length - 1]?.stochK;
          if (
            check.currentSide !== forceTarget &&
            oppWpr !== null &&
            ((forceTarget === 'BELOW_50' && oppWpr > -44) ||
              (forceTarget === 'ABOVE_50' && oppWpr < -56))
          ) {
            break;
          }
        }
      }

      const dir = forceTarget === 'ABOVE_50' ? 1 : -1;
      for (let step = 0; step < 24; step++) {
        const lastClose = rawBars[rawBars.length - 1].close;
        pushClosedBar(lastClose, lastClose + dir * barStep * 2.2);
        const check = detectStochOnBars(rawBars, { excludeLastBar: false, signalMode: sigMode });
        const lastWpr = check.bars[check.bars.length - 1]?.stochK;
        if (
          lastWpr !== null &&
          ((forceTarget === 'ABOVE_50' && lastWpr > -45) ||
            (forceTarget === 'BELOW_50' && lastWpr < -55))
        ) {
          break;
        }
      }
    }
  } else {
    const last = rawBars[rawBars.length - 1];
    const delta = planNextStochM1CloseDelta(last.timestampIso, symbol, timeframe);
    pushClosedBar(last.close, last.close + delta, m30Bias);
  }

  const latestClosed = rawBars[rawBars.length - 1];
  const openNextDate = new Date(new Date(latestClosed.timestampIso).getTime() + intervalMs);
  rawBars.push({
    index: rawBars.length,
    timeLabel: formatM1Time(openNextDate, timeframe),
    timestampIso: openNextDate.toISOString(),
    open: latestClosed.close,
    high: latestClosed.close,
    low: latestClosed.close,
    close: latestClosed.close,
  });
  biasArray.push(activeSimBias);

  const trimStart = Math.max(0, rawBars.length - 360);
  const trimmed = rawBars.slice(trimStart).map((b, idx) => ({ ...b, index: idx }));
  const trimmedBias = biasArray.slice(trimStart);
  return detectStochOnBars(trimmed, {
    excludeLastBar: true,
    signalMode: sigMode,
    signalPeriod: sigPeriod,
    includeWpr42: needWpr42,
    m30BiasByBar: trimmedBias,
    fixedM30Bias: activeSimBias,
  });
}
