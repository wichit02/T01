#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const SYMBOLS = ['US100', 'BTCUSD', 'XAUUSD'];

const BROKER_MAP = {
  US100: ['PEPPERSTONE:NAS100', 'BLACKBULL:NAS100', 'FOREXCOM:NAS100'],
  BTCUSD: ['COINBASE:BTCUSD', 'BITSTAMP:BTCUSD', 'BINANCE:BTCUSDT', 'OANDA:BTCUSD'],
  XAUUSD: ['OANDA:XAUUSD', 'PEPPERSTONE:XAUUSD', 'FOREXCOM:XAUUSD', 'BLACKBULL:XAUUSD'],
};

const YAHOO_MAP = {
  US100: 'NQ=F',
  BTCUSD: 'BTC-USD',
  XAUUSD: 'GC=F',
};

const WPR_PERIOD = 42;
const WPR_UPPER = -20; // > 80 on 0..100 scale -> SELL
const WPR_LOWER = -80; // < 20 on 0..100 scale -> BUY
const BUCKET_MS = 5 * 60 * 1000;
const MAX_CATCHUP_AGE_MIN = 25;

const DRY_RUN = process.argv.includes('--dry-run');
const STATE_FILE = process.env.WPR_STATE_FILE || path.resolve('.data', 'wpr-monitor-state.json');

function packTv(body) {
  return `~m~${body.length}~m~${body}`;
}

function sendTv(ws, method, params) {
  const payload = JSON.stringify({ m: method, p: params });
  ws.send(packTv(payload));
}

function randId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}`;
}

async function fetchTradingViewM5(symbol, timeoutMs = 10000) {
  const brokers = BROKER_MAP[symbol];
  for (const broker of brokers) {
    const bars = await new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore
        }
        resolve(val);
      };

      let ws;
      const timer = setTimeout(() => done(null), timeoutMs);
      try {
        ws = new WebSocket('wss://data.tradingview.com/socket.io/websocket?from=chart%2F', {
          headers: {
            Origin: 'https://www.tradingview.com',
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
          },
        });
      } catch {
        done(null);
        return;
      }

      const cs = randId('cs');
      ws.addEventListener('open', () => {
        sendTv(ws, 'set_auth_token', ['unauthorized_user_token']);
        sendTv(ws, 'chart_create_session', [cs, '']);
        sendTv(
          ws,
          'resolve_symbol',
          [cs, 'sds_sym_1', `={"symbol":"${broker}","adjustment":"splits","session":"extended"}`]
        );
        sendTv(ws, 'create_series', [cs, 'sds_1', 's1', 'sds_sym_1', '5', 160, '']);
      });

      ws.addEventListener('message', (ev) => {
        const raw = String(ev.data || '');
        let pos = 0;
        while (pos < raw.length) {
          if (!raw.startsWith('~m~', pos)) break;
          const end = raw.indexOf('~m~', pos + 3);
          if (end < 0) break;
          const len = parseInt(raw.slice(pos + 3, end), 10);
          if (!Number.isFinite(len) || len <= 0) break;
          const start = end + 3;
          const body = raw.slice(start, start + len);
          pos = start + len;

          if (body.startsWith('~h~')) {
            try {
              ws.send(packTv(body));
            } catch {
              // ignore
            }
            continue;
          }

          try {
            const msg = JSON.parse(body);
            if ((msg.m === 'timescale_update' || msg.m === 'du') && msg.p?.[1]?.sds_1?.s) {
              const items = msg.p[1].sds_1.s;
              const out = [];
              for (const item of items) {
                const v = item?.v;
                if (!Array.isArray(v) || v.length < 5) continue;
                const tsSec = Number(v[0]);
                const open = Number(v[1]);
                const high = Number(v[2]);
                const low = Number(v[3]);
                const close = Number(v[4]);
                if (
                  Number.isFinite(tsSec) &&
                  Number.isFinite(open) &&
                  Number.isFinite(high) &&
                  Number.isFinite(low) &&
                  Number.isFinite(close) &&
                  close > 0
                ) {
                  out.push({ tsSec, open, high, low, close });
                }
              }
              if (out.length >= WPR_PERIOD + 5) {
                out.sort((a, b) => a.tsSec - b.tsSec);
                done({ source: broker, bars: out });
                return;
              }
            } else if (msg.m === 'symbol_error' || msg.m === 'series_error') {
              done(null);
              return;
            }
          } catch {
            // ignore non-JSON
          }
        }
      });

      ws.addEventListener('error', () => done(null));
      ws.addEventListener('close', () => done(null));
    });

    if (bars && bars.bars.length >= WPR_PERIOD + 5) {
      return bars;
    }
  }
  return null;
}

async function fetchYahooM5(symbol) {
  const ticker = YAHOO_MAP[symbol];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?interval=5m&range=5d`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return null;
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  if (!Array.isArray(timestamps) || !quote) return null;

  const out = [];
  for (let i = 0; i < timestamps.length; i++) {
    const tsSec = Number(timestamps[i]);
    const open = Number(quote.open?.[i]);
    const high = Number(quote.high?.[i]);
    const low = Number(quote.low?.[i]);
    const close = Number(quote.close?.[i]);
    if (
      Number.isFinite(tsSec) &&
      Number.isFinite(open) &&
      Number.isFinite(high) &&
      Number.isFinite(low) &&
      Number.isFinite(close) &&
      close > 0
    ) {
      out.push({ tsSec, open, high, low, close });
    }
  }
  if (out.length < WPR_PERIOD + 5) return null;
  out.sort((a, b) => a.tsSec - b.tsSec);
  return { source: `Yahoo:${ticker}`, bars: out };
}

function computeWpr42(bars) {
  return bars.map((bar, i) => {
    if (i < WPR_PERIOD - 1) return { ...bar, wpr42: null };
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - (WPR_PERIOD - 1); j <= i; j++) {
      if (bars[j].high > hh) hh = bars[j].high;
      if (bars[j].low < ll) ll = bars[j].low;
    }
    const denom = hh - ll;
    const raw = denom > 0 ? -100 * ((hh - bar.close) / denom) : -50;
    const wpr42 = Math.max(-100, Math.min(0, Math.round(raw * 100) / 100));
    return { ...bar, wpr42 };
  });
}

function stepWpr8020FlipBar(prevSide, wpr42) {
  if (wpr42 === null || !Number.isFinite(wpr42)) {
    return { nextSide: prevSide, firedSignal: null };
  }
  if (wpr42 > WPR_UPPER) {
    if (prevSide !== 'BELOW_50') return { nextSide: 'BELOW_50', firedSignal: 'SELL' };
    return { nextSide: prevSide, firedSignal: null };
  }
  if (wpr42 < WPR_LOWER) {
    if (prevSide !== 'ABOVE_50') return { nextSide: 'ABOVE_50', firedSignal: 'BUY' };
    return { nextSide: prevSide, firedSignal: null };
  }
  return { nextSide: prevSide, firedSignal: null };
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch {
    // ignore corrupt state
  }
  return { bySymbol: {}, dispatchedKeys: [] };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  state.dispatchedKeys = (state.dispatchedKeys || []).slice(-200);
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function formatBkkTime(tsMs) {
  return new Date(tsMs).toLocaleString('th-TH', {
    timeZone: 'Asia/Bangkok',
    hour12: false,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function sendTelegramAlert(token, chatId, payload) {
  const isSell = payload.signal === 'SELL';
  const condText = isSell ? 'ปิดสูงกว่า 80 (-20)' : 'ปิดต่ำกว่า 20 (-80)';
  const icon = isSell ? '🔴' : '🟢';
  const text = [
    `${icon} <b>${payload.symbol} · M5 ${isSell ? 'ปิดสูง 80' : 'ปิดต่ำ 20'} (${payload.signal})</b>`,
    `เงื่อนไข: WPR(42) ${condText}`,
    `ค่า WPR(42): <code>${payload.wpr42.toFixed(2)}</code>`,
    `ราคาปิดแท่ง: <code>${payload.close.toFixed(2)}</code>`,
    `เวลาแท่ง: ${formatBkkTime(payload.barMs)} น.`,
    `แหล่งข้อมูล: ${payload.source}`,
  ].join('\n');

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) return { ok: true };
      if (res.status === 401 || res.status === 400 || res.status === 403) {
        return { ok: false, error: json.description || `HTTP ${res.status}` };
      }
    } catch (err) {
      if (attempt === 2) return { ok: false, error: err?.message || 'network_error' };
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  return { ok: false, error: 'telegram_send_failed' };
}

async function main() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!DRY_RUN && (!token || !chatId)) {
    console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID environment variables.');
    process.exit(1);
  }

  const state = loadState();
  state.bySymbol = state.bySymbol || {};
  state.dispatchedKeys = Array.isArray(state.dispatchedKeys) ? state.dispatchedKeys : [];
  const dispatchedSet = new Set(state.dispatchedKeys);
  const nowMs = Date.now();

  let alertsSent = 0;

  for (const symbol of SYMBOLS) {
    const feed = (await fetchTradingViewM5(symbol)) || (await fetchYahooM5(symbol));
    if (!feed || feed.bars.length < WPR_PERIOD + 5) {
      console.log(`[${symbol}] Feed unavailable, skipping.`);
      continue;
    }

    const enriched = computeWpr42(feed.bars);
    // Filter strictly to closed bars (bar close <= nowMs - 2s)
    const closedBars = enriched.filter((b) => b.tsSec * 1000 + BUCKET_MS <= nowMs - 2000);
    if (closedBars.length < WPR_PERIOD + 2) {
      console.log(`[${symbol}] Not enough closed bars yet.`);
      continue;
    }

    const symState = state.bySymbol[symbol] || {
      lastSide: null,
      lastProcessedBarIso: null,
      lastAlertBarIso: null,
    };

    const isInitialSeed = !symState.lastProcessedBarIso;
    if (isInitialSeed) {
      let side = null;
      let lastIso = null;
      for (const b of closedBars) {
        if (b.wpr42 === null) continue;
        const stepped = stepWpr8020FlipBar(side, b.wpr42);
        side = stepped.nextSide;
        lastIso = new Date(b.tsSec * 1000).toISOString();
      }
      symState.lastSide = side;
      symState.lastProcessedBarIso = lastIso;
      state.bySymbol[symbol] = symState;
      const latestClosed = closedBars[closedBars.length - 1];
      console.log(
        `[${symbol}] Seeded (${feed.source}) -> side=${side} latestClosed=${formatBkkTime(
          latestClosed.tsSec * 1000
        )} wpr42=${latestClosed.wpr42} close=${latestClosed.close}`
      );
      continue;
    }

    const lastProcMs = new Date(symState.lastProcessedBarIso).getTime();
    const pendingBars = closedBars.filter((b) => b.tsSec * 1000 > lastProcMs);

    if (pendingBars.length === 0) {
      const latestClosed = closedBars[closedBars.length - 1];
      console.log(
        `[${symbol}] Up to date (${feed.source}) side=${symState.lastSide} wpr42=${latestClosed.wpr42} close=${latestClosed.close}`
      );
      continue;
    }

    for (const bar of pendingBars) {
      if (bar.wpr42 === null) continue;
      const barMs = bar.tsSec * 1000;
      const barIso = new Date(barMs).toISOString();
      const closeAgeMin = (nowMs - (barMs + BUCKET_MS)) / 60000;

      symState.lastProcessedBarIso = barIso;
      const { nextSide, firedSignal } = stepWpr8020FlipBar(symState.lastSide, bar.wpr42);

      if (!firedSignal || !nextSide) continue;
      symState.lastSide = nextSide;

      if (closeAgeMin > MAX_CATCHUP_AGE_MIN) {
        console.log(`[${symbol}] Stale flip skipped (${closeAgeMin.toFixed(1)}m old): ${firedSignal} ${barIso}`);
        continue;
      }

      const key = `M5-WPR42-${symbol}-${barIso}-${firedSignal}`;
      if (dispatchedSet.has(key) || symState.lastAlertBarIso === barIso) continue;

      if (DRY_RUN) {
        console.log(
          `[${symbol}] [DRY-RUN] WOULD SEND ${firedSignal} wpr42=${bar.wpr42} close=${bar.close} bar=${barIso}`
        );
        continue;
      }

      const sendRes = await sendTelegramAlert(token, chatId, {
        symbol,
        signal: firedSignal,
        wpr42: bar.wpr42,
        close: bar.close,
        barMs,
        source: feed.source,
      });

      if (sendRes.ok) {
        symState.lastAlertBarIso = barIso;
        dispatchedSet.add(key);
        state.dispatchedKeys.push(key);
        alertsSent += 1;
        console.log(`[${symbol}] Sent Telegram alert: ${firedSignal} wpr42=${bar.wpr42} bar=${barIso}`);
      } else {
        console.error(`[${symbol}] Failed to send Telegram alert: ${sendRes.error}`);
      }
    }

    state.bySymbol[symbol] = symState;
  }

  if (!DRY_RUN) {
    saveState(state);
  }
  console.log(`Done. alertsSent=${alertsSent}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
