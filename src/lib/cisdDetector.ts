export type CisdSignalType = 'BUY' | 'SELL';

export interface RawOhlcBar {
  index: number;
  timeLabel: string;
  timestampIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface CisdLevelSegment {
  id: string;
  /** 'bearish_break' = CISD line from up-delivery open (triggers SELL when closed below); 'bullish_break' = CISD line from down-delivery open (triggers BUY when closed above) */
  kind: 'bearish_break' | 'bullish_break';
  level: number;
  originIndex: number;
  originTimeLabel: string;
  endIndex: number;
  triggeredIndex: number | null;
  triggeredDirection: CisdSignalType | null;
}

export interface M15CisdBar extends RawOhlcBar {
  cisdSignal: CisdSignalType | null;
  cisdLevel: number | null;
  closedBelowCisd: boolean;
  closedAboveCisd: boolean;
  activeBearCisdLevel: number | null;
  activeBullCisdLevel: number | null;
}

export type CisdTimeframe = 'M30' | 'H4';

export const CISD_TIMEFRAME_ORDER: CisdTimeframe[] = ['M30'];
export const ALL_CISD_CHART_TIMEFRAMES: CisdTimeframe[] = ['H4', 'M30'];

export interface LastCisdSignalInfo {
  signal: CisdSignalType;
  level: number;
  price: number;
  timeLabel: string;
  timestampIso: string;
}

export interface CisdDetectionResult {
  bars: M15CisdBar[];
  segments: CisdLevelSegment[];
  latestBearCisdLevel: number | null;
  latestBullCisdLevel: number | null;
  currentTrend: CisdSignalType | null;
  lastSignalInfo: LastCisdSignalInfo | null;
}

interface PendingLeg {
  originIndex: number;
  originTimeLabel: string;
  open: number;
  extremeHigh: number;
  extremeLow: number;
  candles: number;
  bodySum: number;
}

interface ActiveCisdTarget {
  id: string;
  level: number;
  originIndex: number;
  originTimeLabel: string;
  triggered: boolean;
  triggeredIndex: number | null;
  segmentIndex: number;
}

export interface DetectCisdOptions {
  /** Set true on live feeds where the final candle is still open/forming */
  excludeLastBar?: boolean;
}

export function detectCisdOnBars(
  rawBars: RawOhlcBar[],
  options?: DetectCisdOptions
): CisdDetectionResult {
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

  const excludeLastBar = Boolean(options?.excludeLastBar);
  const bodies = rawBars.map((b) => Math.abs(b.close - b.open));
  const bars: M15CisdBar[] = [];
  const segments: CisdLevelSegment[] = [];

  let bullLeg: PendingLeg | null = null;
  let bearLeg: PendingLeg | null = null;

  let activeBearCisd: ActiveCisdTarget | null = null;
  let activeBullCisd: ActiveCisdTarget | null = null;
  let currentTrend: CisdSignalType | null = null;
  let lastSignalInfo: LastCisdSignalInfo | null = null;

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
    const isOpenFormingBar = excludeLastBar && i === n - 1;

    if (isOpenFormingBar) {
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

    // Finalize pending bullish leg when a bearish candle closes -> sets Bearish CISD watch level
    if (isBear && bullLeg) {
      const isValidLeg =
        bullLeg.candles >= 2 ||
        bullLeg.extremeHigh >= recentHighBefore(bullLeg.originIndex) ||
        bullLeg.bodySum >= avgBody * 0.45;

      if (isValidLeg) {
        const segId = `bear-cisd-${bullLeg.originIndex}-${bar.index}`;
        const segIdx = segments.length;
        segments.push({
          id: segId,
          kind: 'bearish_break',
          level: bullLeg.open,
          originIndex: bullLeg.originIndex,
          originTimeLabel: bullLeg.originTimeLabel,
          endIndex: i,
          triggeredIndex: null,
          triggeredDirection: null,
        });
        activeBearCisd = {
          id: segId,
          level: bullLeg.open,
          originIndex: bullLeg.originIndex,
          originTimeLabel: bullLeg.originTimeLabel,
          triggered: false,
          triggeredIndex: null,
          segmentIndex: segIdx,
        };
      }
      bullLeg = null;
    }

    // Finalize pending bearish leg when a bullish candle closes -> sets Bullish CISD watch level
    if (isBull && bearLeg) {
      const isValidLeg =
        bearLeg.candles >= 2 ||
        bearLeg.extremeLow <= recentLowBefore(bearLeg.originIndex) ||
        bearLeg.bodySum >= avgBody * 0.45;

      if (isValidLeg) {
        const segId = `bull-cisd-${bearLeg.originIndex}-${bar.index}`;
        const segIdx = segments.length;
        segments.push({
          id: segId,
          kind: 'bullish_break',
          level: bearLeg.open,
          originIndex: bearLeg.originIndex,
          originTimeLabel: bearLeg.originTimeLabel,
          endIndex: i,
          triggeredIndex: null,
          triggeredDirection: null,
        });
        activeBullCisd = {
          id: segId,
          level: bearLeg.open,
          originIndex: bearLeg.originIndex,
          originTimeLabel: bearLeg.originTimeLabel,
          triggered: false,
          triggeredIndex: null,
          segmentIndex: segIdx,
        };
      }
      bearLeg = null;
    }

    // Accumulate consecutive delivery blocks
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

    let cisdSignal: CisdSignalType | null = null;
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
          activeBearCisd.triggeredIndex = i;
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
          activeBullCisd.triggeredIndex = i;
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

    if (cisdSignal && cisdLevel !== null) {
      lastSignalInfo = {
        signal: cisdSignal,
        level: cisdLevel,
        price: bar.close,
        timeLabel: bar.timeLabel,
        timestampIso: bar.timestampIso,
      };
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

export interface M15CandleForceAnalysis {
  winner: 'BUY' | 'SELL' | 'TIE';
  pct: number;
  winnerLabel: string;
  reason: string;
  buyScore: number;
  sellScore: number;
}

export function analyzeM15CandleForce(
  bars: M15CisdBar[],
  targetIdx: number
): M15CandleForceAnalysis {
  const bar = bars[targetIdx];
  if (!bar) {
    return {
      winner: 'TIE',
      pct: 50,
      winnerLabel: 'สูสี',
      reason: 'รอข้อมูลแท่งเทียน',
      buyScore: 1,
      sellScore: 1,
    };
  }

  const prev = targetIdx > 0 ? bars[targetIdx - 1] : null;
  const range = Math.max(bar.high - bar.low, 1e-9);
  const body = Math.abs(bar.close - bar.open);
  const bodyTop = Math.max(bar.open, bar.close);
  const bodyBot = Math.min(bar.open, bar.close);
  const upperWick = Math.max(0, bar.high - bodyTop);
  const lowerWick = Math.max(0, bodyBot - bar.low);
  const bodyRatio = body / range;
  const upperRatio = upperWick / range;
  const lowerRatio = lowerWick / range;
  const closePos = (bar.close - bar.low) / range;

  const isBull = bar.close > bar.open;
  const isBear = bar.close < bar.open;

  let buyScore = 2.0;
  let sellScore = 2.0;

  interface ReasonCandidate {
    side: 'BUY' | 'SELL';
    weight: number;
    text: string;
  }
  const reasons: ReasonCandidate[] = [];

  // 1. CISD confirmation
  if (bar.closedAboveCisd || bar.cisdSignal === 'BUY') {
    buyScore += 2.6;
    reasons.push({ side: 'BUY', weight: 3.3, text: 'ปิดเหนือ CISD' });
  } else if (bar.closedBelowCisd || bar.cisdSignal === 'SELL') {
    sellScore += 2.6;
    reasons.push({ side: 'SELL', weight: 3.3, text: 'ปิดต่ำกว่า CISD' });
  }

  // 2. Prior High/Low Breakout, Liquidity Sweeps & Engulfing
  if (prev) {
    const prevBody = Math.abs(prev.close - prev.open);
    const prevTop = Math.max(prev.open, prev.close);
    const prevBot = Math.min(prev.open, prev.close);
    const isBullEngulf =
      isBull && bodyTop >= prevTop && bodyBot <= prevBot && body > prevBody * 1.05;
    const isBearEngulf =
      isBear && bodyTop >= prevTop && bodyBot <= prevBot && body > prevBody * 1.05;

    if (isBullEngulf) {
      buyScore += 2.2;
      reasons.push({ side: 'BUY', weight: 2.95, text: 'กลืนกินฝั่งซื้อ' });
    } else if (isBearEngulf) {
      sellScore += 2.2;
      reasons.push({ side: 'SELL', weight: 2.95, text: 'กลืนกินฝั่งขาย' });
    }

    if (bar.high > prev.high && bar.close <= prev.high && (!isBearEngulf || upperWick > body * 0.5)) {
      const rejectStrength = isBear || upperRatio >= 0.28 ? 2.1 : 1.5;
      sellScore += rejectStrength;
      reasons.push({ side: 'SELL', weight: isBearEngulf ? 2.5 : 2.9, text: 'กวาด High กดลง' });
    } else if (bar.close > prev.high) {
      buyScore += 2.0;
      reasons.push({ side: 'BUY', weight: 2.75, text: 'ปิดทะลุ High แท่งก่อน' });
    }

    if (bar.low < prev.low && bar.close >= prev.low && (!isBullEngulf || lowerWick > body * 0.5)) {
      const bounceStrength = isBull || lowerRatio >= 0.28 ? 2.1 : 1.5;
      buyScore += bounceStrength;
      reasons.push({ side: 'BUY', weight: isBullEngulf ? 2.5 : 2.9, text: 'กวาด Low ดึงขึ้น' });
    } else if (bar.close < prev.low) {
      sellScore += 2.0;
      reasons.push({ side: 'SELL', weight: 2.75, text: 'ปิดหลุด Low แท่งก่อน' });
    }

    if (bar.close > prev.close && bodyRatio >= 0.35) {
      buyScore += 0.45;
    } else if (bar.close < prev.close && bodyRatio >= 0.35) {
      sellScore += 0.45;
    }
  }

  // 4. Wick Rejection & Candle Body Force
  if (lowerRatio >= 0.34 && lowerWick > upperWick * 1.3) {
    buyScore += 1.65 + lowerRatio * 1.25;
    reasons.push({ side: 'BUY', weight: 2.35, text: 'ไส้ล่างดันซื้อ' });
  }
  if (upperRatio >= 0.34 && upperWick > lowerWick * 1.3) {
    sellScore += 1.65 + upperRatio * 1.25;
    reasons.push({ side: 'SELL', weight: 2.35, text: 'ไส้บนกดขาย' });
  }

  if (isBull) {
    buyScore += 0.75 + bodyRatio * 1.1 + Math.max(0, closePos - 0.5) * 0.9;
    if (bodyRatio >= 0.62) {
      reasons.push({ side: 'BUY', weight: 1.85, text: 'แรงซื้อคุมแท่ง' });
    }
  } else if (isBear) {
    sellScore += 0.75 + bodyRatio * 1.1 + Math.max(0, 0.5 - closePos) * 0.9;
    if (bodyRatio >= 0.62) {
      reasons.push({ side: 'SELL', weight: 1.85, text: 'แรงขายคุมแท่ง' });
    }
  }

  // 5. Consecutive Bars Streak
  let bullStreak = 0;
  let bearStreak = 0;
  for (let k = targetIdx; k >= Math.max(0, targetIdx - 5); k--) {
    const b = bars[k];
    if (b.close > b.open) {
      if (bearStreak > 0) break;
      bullStreak++;
    } else if (b.close < b.open) {
      if (bullStreak > 0) break;
      bearStreak++;
    } else {
      break;
    }
  }
  if (bullStreak >= 2) {
    buyScore += Math.min(2.0, 0.7 + (bullStreak - 1) * 0.45);
    reasons.push({
      side: 'BUY',
      weight: bullStreak >= 3 ? 2.15 : 1.55,
      text: `แท่งซื้อต่อเนื่อง ${bullStreak} แท่ง`,
    });
  }
  if (bearStreak >= 2) {
    sellScore += Math.min(2.0, 0.7 + (bearStreak - 1) * 0.45);
    reasons.push({
      side: 'SELL',
      weight: bearStreak >= 3 ? 2.15 : 1.55,
      text: `แท่งขายต่อเนื่อง ${bearStreak} แท่ง`,
    });
  }

  const total = buyScore + sellScore;
  const buyPct = Math.round((buyScore / total) * 100);
  const sellPct = 100 - buyPct;

  if (buyPct >= 55) {
    const bestBuy = reasons
      .filter((r) => r.side === 'BUY')
      .sort((a, b) => b.weight - a.weight)[0];
    return {
      winner: 'BUY',
      pct: buyPct,
      winnerLabel: 'ฝั่งซื้อชนะ',
      reason: bestBuy?.text ?? 'แรงซื้อเหนือกว่า',
      buyScore,
      sellScore,
    };
  }

  if (sellPct >= 55) {
    const bestSell = reasons
      .filter((r) => r.side === 'SELL')
      .sort((a, b) => b.weight - a.weight)[0];
    return {
      winner: 'SELL',
      pct: sellPct,
      winnerLabel: 'ฝั่งขายชนะ',
      reason: bestSell?.text ?? 'แรงขายเหนือกว่า',
      buyScore,
      sellScore,
    };
  }

  const tiedBothWicks = upperRatio >= 0.28 && lowerRatio >= 0.28;
  return {
    winner: 'TIE',
    pct: Math.max(buyPct, sellPct),
    winnerLabel: 'สูสี',
    reason: tiedBothWicks ? 'ไส้ชนกันสูสี' : 'แรงซื้อขายสมดุล',
    buyScore,
    sellScore,
  };
}

export const analyzeCisdCandleForce = analyzeM15CandleForce;
