// Vercel serverless endpoint: /api/widget
// Runtime: Node.js 22+ (uses the built-in WebSocket implementation).
// Set WIDGET_TOKEN in Vercel Project Settings > Environment Variables.

const CONFIG = {
  WS_URL: "wss://api.derivws.com/trading/v1/options/ws/public",
  TIMEFRAMES: { h1: 3600, h4: 14400 },
  HISTORY_COUNT: 1000,
  EMA_MID: 50,
  EMA_SLOW: 200,
  SLOPE_LOOKBACK: 5,
  ATR_LEN: 14,
  SLOPE_ATR_MULT: 0.1,
  ADX_LEN: 14,
  ADX_TH: 25,
  REQUEST_GAP_MS: 220,
  REQUEST_TIMEOUT_MS: 20000,
  CANDLE_SETTLE_SEC: 5
};

const CONFIGURED_SYMBOLS = {
  volatility: [
    "Volatility 10 Index", "Volatility 25 Index", "Volatility 50 Index",
    "Volatility 75 Index", "Volatility 100 Index",
    "Volatility 10 (1s) Index", "Volatility 15 (1s) Index", "Volatility 25 (1s) Index",
    "Volatility 30 (1s) Index", "Volatility 50 (1s) Index", "Volatility 75 (1s) Index",
    "Volatility 90 (1s) Index", "Volatility 100 (1s) Index"
  ],
  jump: [
    "Jump 10 Index", "Jump 25 Index", "Jump 50 Index", "Jump 75 Index", "Jump 100 Index"
  ],
  step: [
    { label: "Step Index", names: ["Step Index"], codes: ["stpRNG"] },
    { label: "Step 200 Index", names: ["Step 200 Index"], codes: ["stpRNG2"] },
    { label: "Step 300 Index", names: ["Step 300 Index"], codes: ["stpRNG3"] },
    { label: "Step 400 Index", names: ["Step 400 Index"], codes: ["stpRNG4"] },
    { label: "Step 500 Index", names: ["Step 500 Index"], codes: ["stpRNG5"] }
  ],
  gold: [
    { label: "Gold/USD", names: ["Gold/USD", "Gold / USD", "AUXUSD", "XAUUSD"], codes: ["frxXAUUSD", "AUXUSD", "XAUUSD"] }
  ]
};
const GROUP_ORDER = ["volatility", "jump", "step", "gold"];

function emaSeries(values, len) {
  const out = new Array(values.length).fill(null);
  if (values.length < len) return out;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += values[i];
  let prev = sum / len;
  out[len - 1] = prev;
  const alpha = 2 / (len + 1);
  for (let i = len; i < values.length; i++) {
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

function rmaSeries(values, len) {
  const out = new Array(values.length).fill(null);
  const alpha = 1 / len;
  let prev = null, run = 0, count = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (prev === null) {
      if (value === null) { run = 0; count = 0; continue; }
      run += value;
      count++;
      if (count === len) { prev = run / len; out[i] = prev; }
    } else {
      prev = alpha * value + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

function trSeries(candles) {
  return candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const previousClose = candles[i - 1].close;
    return Math.max(
      c.high - c.low,
      Math.abs(c.high - previousClose),
      Math.abs(c.low - previousClose)
    );
  });
}

function adxSeries(candles, len) {
  const tr = trSeries(candles);
  const plusDM = new Array(candles.length).fill(null);
  const minusDM = new Array(candles.length).fill(null);

  for (let i = 1; i < candles.length; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    plusDM[i] = (up > down && up > 0) ? up : 0;
    minusDM[i] = (down > up && down > 0) ? down : 0;
  }

  const trR = rmaSeries(tr, len);
  const plusR = rmaSeries(plusDM, len);
  const minusR = rmaSeries(minusDM, len);

  const dx = candles.map((_, i) => {
    if (trR[i] === null || plusR[i] === null || minusR[i] === null) return null;
    const plus = trR[i] === 0 ? 0 : 100 * plusR[i] / trR[i];
    const minus = trR[i] === 0 ? 0 : 100 * minusR[i] / trR[i];
    const sum = plus + minus;
    return Math.abs(plus - minus) / (sum === 0 ? 1 : sum);
  });

  return rmaSeries(dx, len).map(v => v === null ? null : 100 * v);
}

function computeTrend(candles) {
  const n = candles.length;
  if (n < CONFIG.EMA_SLOW + CONFIG.SLOPE_LOOKBACK + 1) return null;

  const close = candles.map(c => c.close);
  const ema50 = emaSeries(close, CONFIG.EMA_MID);
  const ema200 = emaSeries(close, CONFIG.EMA_SLOW);
  const atr = rmaSeries(trSeries(candles), CONFIG.ATR_LEN);
  const adx = adxSeries(candles, CONFIG.ADX_LEN);

  const i = n - 1;
  const j = i - CONFIG.SLOPE_LOOKBACK;
  if ([ema50[i], ema200[i], ema200[j], atr[i], adx[i]].some(v => v === null || !Number.isFinite(v))) return null;

  let score = 0;
  score += close[i] > ema200[i] ? 1 : -1;
  score += ema50[i] > ema200[i] ? 1 : -1;

  const slope = ema200[i] - ema200[j];
  const epsilon = atr[i] * CONFIG.SLOPE_ATR_MULT;
  if (slope > epsilon) score += 1;
  else if (slope < -epsilon) score -= 1;

  return {
    score,
    adx: Number(adx[i].toFixed(2)),
    direction: score >= 2 ? "bullish" : score <= -2 ? "bearish" : "mixed",
    bias: score === 3 ? "Strong Bullish" :
      score === 2 ? "Bullish" :
      score <= -3 ? "Strong Bearish" :
      score === -2 ? "Bearish" : "Mixed",
    market: adx[i] > CONFIG.ADX_TH ? "Trending" : "Ranging"
  };
}

function buildSymbolList(activeSymbols) {
  const byName = new Map();
  const byCode = new Map();

  for (const entry of activeSymbols || []) {
    const name = (entry.underlying_symbol_name || entry.display_name || "").trim().toLowerCase();
    if (name && !byName.has(name)) byName.set(name, entry);
    const code = (entry.underlying_symbol || entry.symbol || "").trim().toUpperCase();
    if (code && !byCode.has(code)) byCode.set(code, entry);
  }

  const symbols = [];
  const unavailable = [];

  for (const group of GROUP_ORDER) {
    for (const item of CONFIGURED_SYMBOLS[group]) {
      const isObject = typeof item === "object";
      const label = isObject ? item.label : item;
      const names = isObject ? (item.names || [item.label]) : [item];
      const codes = isObject ? (item.codes || []) : [];
      let entry = null;

      for (const name of names) {
        entry = byName.get(name.trim().toLowerCase());
        if (entry) break;
      }
      if (!entry) {
        for (const code of codes) {
          entry = byCode.get(code.trim().toUpperCase());
          if (entry) break;
        }
      }

      if (!entry) {
        unavailable.push(label);
        continue;
      }
      symbols.push({
        symbol: entry.underlying_symbol || entry.symbol,
        label: entry.underlying_symbol_name || entry.display_name || label,
        group
      });
    }
  }
  return { symbols, unavailable };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class DerivSocket {
  constructor() {
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.serverOffset = 0;
    this.closed = false;
  }

  async connect() {
    if (typeof WebSocket === "undefined") {
      throw new Error("This Vercel runtime does not provide the WebSocket API. Set the project Node.js runtime to 22.x.");
    }

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(CONFIG.WS_URL);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error("Timed out connecting to Deriv.")), 15000);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });

      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Could not connect to Deriv public market-data WebSocket."));
      }, { once: true });

      ws.addEventListener("message", event => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }

        if (message.msg_type === "time" && typeof message.time === "number") {
          this.serverOffset = message.time - Date.now() / 1000;
        }

        if (message.req_id !== undefined && this.pending.has(message.req_id)) {
          const item = this.pending.get(message.req_id);
          this.pending.delete(message.req_id);
          clearTimeout(item.timer);
          if (message.error) item.reject(new Error(message.error.message || "Deriv request failed."));
          else item.resolve(message);
        }
      });

      ws.addEventListener("close", () => {
        for (const item of this.pending.values()) {
          clearTimeout(item.timer);
          item.reject(new Error("Deriv WebSocket closed unexpectedly."));
        }
        this.pending.clear();
      });
    });

    // Obtain Deriv's server clock to exclude candles that are still forming.
    await this.request({ time: 1 });
  }

  request(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Deriv WebSocket is not connected."));
    }
    const req_id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(req_id);
        reject(new Error("Deriv request timed out."));
      }, CONFIG.REQUEST_TIMEOUT_MS);
      this.pending.set(req_id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ ...payload, req_id }));
    });
  }

  nowSec() {
    return Math.floor(Date.now() / 1000 + this.serverOffset);
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
  }
}

async function fetchCandles(client, symbol, granularity) {
  const response = await client.request({
    ticks_history: symbol,
    style: "candles",
    granularity,
    count: CONFIG.HISTORY_COUNT,
    end: "latest",
    adjust_start_time: 1
  });

  const now = client.nowSec();
  return (response.candles || [])
    .map(c => ({
      epoch: Number(c.epoch),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close)
    }))
    .sort((a, b) => a.epoch - b.epoch)
    .filter(c => c.epoch + granularity <= now);
}

function qualifies(h1, h4) {
  if (!h1 || !h4) return false;
  const sameDirection =
    (h4.score === 3 && h1.score >= 2) ||
    (h4.score === -3 && h1.score <= -2);

  return sameDirection &&
    h4.adx > CONFIG.ADX_TH &&
    h1.adx <= CONFIG.ADX_TH;
}

async function scanAll(client, symbols) {
  const matches = [];
  const errors = [];

  for (let i = 0; i < symbols.length; i++) {
    const item = symbols[i];
    try {
      const h1Candles = await fetchCandles(client, item.symbol, CONFIG.TIMEFRAMES.h1);
      await sleep(CONFIG.REQUEST_GAP_MS);
      const h4Candles = await fetchCandles(client, item.symbol, CONFIG.TIMEFRAMES.h4);

      const h1 = computeTrend(h1Candles);
      const h4 = computeTrend(h4Candles);

      if (qualifies(h1, h4)) {
        matches.push({
          symbol: item.symbol,
          label: item.label,
          group: item.group,
          direction: h4.score > 0 ? "bullish" : "bearish",
          h1: { score: h1.score, bias: h1.bias, adx: h1.adx, market: h1.market },
          h4: { score: h4.score, bias: h4.bias, adx: h4.adx, market: h4.market }
        });
      }
    } catch (error) {
      errors.push({ symbol: item.symbol, message: error.message });
    }
    if (i < symbols.length - 1) await sleep(CONFIG.REQUEST_GAP_MS);
  }

  return { matches, errors };
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET." });

  const expectedToken = process.env.WIDGET_TOKEN;
  const suppliedToken = req.headers.authorization?.replace(/^Bearer\s+/i, "") ||
    req.query?.token;

  if (!expectedToken) {
    return res.status(503).json({
      error: "WIDGET_TOKEN is not configured. Add it in Vercel Environment Variables and redeploy."
    });
  }
  if (suppliedToken !== expectedToken) {
    return res.status(401).json({ error: "Unauthorized. Check the Scriptable widget token." });
  }

  const started = Date.now();
  let client;

  try {
    client = new DerivSocket();
    await client.connect();

    const active = await client.request({ active_symbols: "brief" });
    const { symbols, unavailable } = buildSymbolList(active.active_symbols || []);
    const { matches, errors } = await scanAll(client, symbols);

    return res.status(200).json({
      ok: true,
      generatedAt: new Date().toISOString(),
      source: "Deriv public market-data WebSocket",
      filter: {
        h4: "Strong Bullish (+3) or Strong Bearish (-3), ADX > 25 (Trending)",
        h1: "Same directional bias, score at least +2 or at most -2, ADX <= 25 (Ranging)"
      },
      scanned: symbols.length,
      matchCount: matches.length,
      matches,
      unavailable,
      errorCount: errors.length,
      errors: errors.slice(0, 8),
      elapsedMs: Date.now() - started
    });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message || "Scanner request failed." });
  } finally {
    client?.close();
  }
}
