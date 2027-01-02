import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { atr } from './indicators.js';
import { transpilePineScript } from './pineScript.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const QJS_WORKER_PATH = path.join(__dirname, 'qjsWorker.js');

export const MAX_CODE_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 1200;
const MAX_USER_RUNS = 2;
const MAX_BOT_RUNS = 1;

let activeUserRuns = 0;
let activeBotRuns = 0;
const activeUserIds = new Set();

// Single-source-of-truth pure JS indicator library loaded as text and evaluated INSIDE QuickJS WASM.
// Zero host functions, objects, or callbacks ever cross the WebAssembly boundary.
const INDICATOR_GUEST_SOURCE = fs
  .readFileSync(path.join(__dirname, 'indicators.js'), 'utf8')
  .replace(/\bexport\s+function\s+/g, 'function ');

export const CUSTOM_CODE_TEMPLATES = [
  {
    id: 'ema_rsi_pro',
    name: 'EMA + RSI Trend Filter',
    description: 'Plots fast/slow EMAs and enters on crossovers confirmed by Wilder RSI momentum.',
    defaultTimeframe: '15m',
    defaultParams: {
      fast: 9,
      slow: 21,
      rsiPeriod: 14,
      stopLossPct: 1.5,
      takeProfitPct: 3.2,
    },
    code: `// Custom Strategy: EMA Crossover + RSI Filter (isolated QuickJS WASM sandbox)
// Available helpers: indicators.{sma,ema,rsi,macd,bollingerBands,atr,supertrend,vwap,donchian,adx,stochastic,crossAbove,crossBelow}
// Output helpers: signal(i, 'long' | 'short', reason), plot(name, series, '#hex'), log(...)

const fastEma = indicators.ema(closes, params.fast);
const slowEma = indicators.ema(closes, params.slow);
const rsiArr = indicators.rsi(closes, params.rsiPeriod);

plot('EMA Fast', fastEma, '#38bdf8');
plot('EMA Slow', slowEma, '#f59e0b');

let count = 0;
for (let i = 1; i < candles.length; i++) {
  const r = rsiArr[i];
  if (r === null) continue;

  if (indicators.crossAbove(fastEma, slowEma, i) && r > 48 && r < 74) {
    signal(i, 'long', \`EMA \${params.fast}/\${params.slow} cross up • RSI \${r.toFixed(1)}\`);
    count++;
  } else if (indicators.crossBelow(fastEma, slowEma, i) && r < 52 && r > 26) {
    signal(i, 'short', \`EMA \${params.fast}/\${params.slow} cross down • RSI \${r.toFixed(1)}\`);
    count++;
  }
}

log(\`Evaluated \${candles.length} bars -> \${count} signals generated.\`);
`,
  },
  {
    id: 'donchian_breakout',
    name: 'Donchian Turtle Breakout',
    description: 'Classic trend breakout when price clears the N-bar Donchian Channel high/low.',
    defaultTimeframe: '1h',
    defaultParams: {
      entryBars: 20,
      trendEma: 50,
      stopLossPct: 2.0,
      takeProfitPct: 5.0,
    },
    code: `// Donchian Channel Breakout with Trend Filter
const dc = indicators.donchian(candles, params.entryBars);
const trend = indicators.ema(closes, params.trendEma);

plot('Donchian High', dc.upper, '#10b981');
plot('Donchian Low', dc.lower, '#ef4444');
plot('Trend EMA', trend, '#f59e0b');

let hits = 0;
for (let i = params.entryBars; i < candles.length; i++) {
  const prevHigh = dc.upper[i - 1];
  const prevLow = dc.lower[i - 1];
  const emaVal = trend[i];
  if (prevHigh === null || prevLow === null) continue;

  if (closes[i] > prevHigh && (emaVal === null || closes[i] > emaVal)) {
    signal(i, 'long', \`Breakout above \${params.entryBars}-bar high \${prevHigh.toFixed(2)}\`);
    hits++;
  } else if (closes[i] < prevLow && (emaVal === null || closes[i] < emaVal)) {
    signal(i, 'short', \`Breakdown below \${params.entryBars}-bar low \${prevLow.toFixed(2)}\`);
    hits++;
  }
}
log('Donchian breakout signals:', hits);
`,
  },
  {
    id: 'vwap_reversion',
    name: 'VWAP Deviation Reversion',
    description: 'Fades stretched moves away from intraday session VWAP when RSI confirms exhaustion.',
    defaultTimeframe: '15m',
    defaultParams: {
      deviationPct: 1.2,
      rsiPeriod: 14,
      oversold: 34,
      overbought: 66,
      stopLossPct: 1.4,
      takeProfitPct: 2.4,
    },
    code: `// VWAP Mean Reversion
const vwapLine = indicators.vwap(candles);
const rsiArr = indicators.rsi(closes, params.rsiPeriod);

plot('VWAP', vwapLine, '#38bdf8');

const dev = params.deviationPct / 100;
let entries = 0;
for (let i = 1; i < candles.length; i++) {
  if (vwapLine[i] === null || rsiArr[i] === null) continue;
  const dist = (closes[i] - vwapLine[i]) / vwapLine[i];

  if (dist < -dev && rsiArr[i] >= params.oversold && rsiArr[i - 1] < params.oversold) {
    signal(i, 'long', \`Reclaim below VWAP (\${(dist * 100).toFixed(2)}%)\`);
    entries++;
  } else if (dist > dev && rsiArr[i] <= params.overbought && rsiArr[i - 1] > params.overbought) {
    signal(i, 'short', \`Rejection above VWAP (+\${(dist * 100).toFixed(2)}%)\`);
    entries++;
  }
}
log(\`VWAP signals: \${entries}\`);
`,
  },
  {
    id: 'triple_ema_adx',
    name: 'Triple EMA + ADX Strength',
    description: 'Trades pullbacks inside strong trends filtered by ADX > threshold.',
    defaultTimeframe: '30m',
    defaultParams: {
      fast: 8,
      mid: 21,
      slow: 55,
      minAdx: 20,
      stopLossPct: 1.8,
      takeProfitPct: 4.0,
    },
    code: `// Triple EMA Trend Pullback filtered by ADX
const eFast = indicators.ema(closes, params.fast);
const eMid = indicators.ema(closes, params.mid);
const eSlow = indicators.ema(closes, params.slow);
const adxData = indicators.adx(candles, 14);

plot('EMA Fast', eFast, '#38bdf8');
plot('EMA Mid', eMid, '#10b981');
plot('EMA Slow', eSlow, '#f59e0b');

let signalsCount = 0;
for (let i = 1; i < candles.length; i++) {
  const strength = adxData.adx[i];
  if (eSlow[i] === null || strength === null || strength < params.minAdx) continue;

  const bullStack = eFast[i] > eMid[i] && eMid[i] > eSlow[i];
  const bearStack = eFast[i] < eMid[i] && eMid[i] < eSlow[i];

  if (bullStack && lows[i] <= eMid[i] && closes[i] > eFast[i]) {
    signal(i, 'long', \`Bull pullback • ADX \${strength.toFixed(1)}\`);
    signalsCount++;
  } else if (bearStack && highs[i] >= eMid[i] && closes[i] < eFast[i]) {
    signal(i, 'short', \`Bear pullback • ADX \${strength.toFixed(1)}\`);
    signalsCount++;
  }
}
log('Triple EMA + ADX entries:', signalsCount);
`,
  },
  {
    id: 'stoch_supertrend',
    name: 'SuperTrend + Stochastic Timing',
    description: 'Aligns Stochastic %K/%D crossovers with the active SuperTrend bias.',
    defaultTimeframe: '15m',
    defaultParams: {
      atrPeriod: 10,
      multiplier: 2.6,
      kPeriod: 14,
      dPeriod: 3,
      stopLossPct: 1.6,
      takeProfitPct: 3.4,
    },
    code: `// SuperTrend Bias + Stochastic Trigger
const st = indicators.supertrend(candles, params.atrPeriod, params.multiplier);
const stoch = indicators.stochastic(candles, params.kPeriod, params.dPeriod);

plot('SuperTrend', st.line, '#10b981');

let count = 0;
for (let i = 1; i < candles.length; i++) {
  if (!st.direction[i] || stoch.k[i] === null || stoch.d[i] === null) continue;

  if (st.direction[i] === 1 && indicators.crossAbove(stoch.k, stoch.d, i) && stoch.k[i] < 45) {
    signal(i, 'long', \`Bull ST + Stoch %K cross (\${stoch.k[i].toFixed(1)})\`);
    count++;
  } else if (st.direction[i] === -1 && indicators.crossBelow(stoch.k, stoch.d, i) && stoch.k[i] > 55) {
    signal(i, 'short', \`Bear ST + Stoch %K cross (\${stoch.k[i].toFixed(1)})\`);
    count++;
  }
}
log('Generated signals:', count);
`,
  },
  {
    id: 'blank_starter',
    name: 'Blank Starter',
    description: 'Minimal scaffold ready for your own quantitative rules.',
    defaultTimeframe: '15m',
    defaultParams: {
      period: 14,
      stopLossPct: 1.5,
      takeProfitPct: 3.0,
    },
    code: `// Write your own JavaScript strategy below (runs inside QuickJS WebAssembly sandbox).
// Call signal(barIndex, 'long' | 'short', 'Reason text')
// Call plot('Label', valuesArray, '#38bdf8') to draw on the chart.

const basis = indicators.sma(closes, params.period);
plot('SMA Basis', basis, '#38bdf8');

for (let i = 1; i < candles.length; i++) {
  if (indicators.crossAbove(closes, basis, i)) {
    signal(i, 'long', 'Price closed above SMA');
  } else if (indicators.crossBelow(closes, basis, i)) {
    signal(i, 'short', 'Price closed below SMA');
  }
}

log('Ready. Bars:', candles.length);
`,
  },
];

export function validateCustomCode(code) {
  if (typeof code !== 'string') {
    throw new Error('Strategy code must be a string.');
  }
  if (!code.trim()) {
    throw new Error('Strategy code cannot be empty.');
  }
  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    throw new Error(`Strategy code exceeds maximum size of ${MAX_CODE_BYTES / 1024} KB.`);
  }
  return code;
}

export function sanitizeCustomParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
  const clean = Object.create(null);
  for (const [k, v] of Object.entries(params).slice(0, 24)) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(k)) continue;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
    else if (typeof v === 'boolean') clean[k] = v;
    else if (typeof v === 'string') clean[k] = v.slice(0, 64);
  }
  return { ...clean };
}

/**
 * Runs user-authored JS inside QuickJS WebAssembly (true linear-memory sandbox with zero host bindings),
 * hosted inside a dedicated OS worker thread so the main Express event loop (kill switch, cancels) never stalls.
 */
export async function runCustomStrategyCode({ code, language = 'javascript', candles, params = {}, timeoutMs = DEFAULT_TIMEOUT_MS, isBot = false, ownerId = null }) {
  const cleanLang = language === 'pinescript' ? 'pinescript' : 'javascript';
  const cleanCode = validateCustomCode(code);
  const cleanParams = sanitizeCustomParams(params);
  let executableCode = cleanCode;
  let effectiveParams = cleanParams;
  let pineMeta = null;
  let warnings = [];
  if (cleanLang === 'pinescript') {
    const transpiled = transpilePineScript(cleanCode, cleanParams);
    executableCode = transpiled.compiledJs;
    effectiveParams = sanitizeCustomParams(transpiled.params);
    pineMeta = transpiled.meta;
    warnings = transpiled.warnings || [];
  }
  if (!Array.isArray(candles) || candles.length < 10) {
    throw new Error('At least 10 candles are required to evaluate strategy code.');
  }
  const trackUid = !isBot && typeof ownerId === 'string' && ownerId ? ownerId : null;
  if (isBot) {
    if (activeBotRuns >= MAX_BOT_RUNS) {
      throw new Error('Automated strategy sandbox is busy — skipping tick.');
    }
  } else {
    if (trackUid && activeUserIds.has(trackUid)) {
      throw new Error('You already have a strategy test running — please wait for it to finish.');
    }
    if (activeUserRuns >= MAX_USER_RUNS) {
      throw new Error('Strategy sandbox is busy — please retry in a moment.');
    }
  }

  const safeCandles = candles.slice(-600).map((c) => ({
    time: Number(c.time),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume || 0),
  }));

  const payloadLiteral = JSON.stringify(JSON.stringify({ candles: safeCandles, params: effectiveParams }));
  const boundedTimeout = Math.min(2500, Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  const guestProgram = `
(function() {
  'use strict';
  const __safeStringify = JSON.stringify;
  const __input = JSON.parse(${payloadLiteral});
  const candles = __input.candles;
  const params = __input.params;
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  const volumes = candles.map(c => c.volume);
  const __n = candles.length;
  const __signals = new Array(__n).fill(null);
  const __reasons = new Array(__n).fill('');
  const __overlays = Object.create(null);
  const __logs = [];

  ${INDICATOR_GUEST_SOURCE}

  const indicators = Object.freeze({
    sma, ema, rsi, macd, bollingerBands, atr, supertrend, vwap, donchian, adx, stochastic, crossAbove, crossBelow
  });

  function log() {
    if (__logs.length >= 40) return;
    const parts = [];
    for (let a = 0; a < arguments.length; a++) {
      const v = arguments[a];
      try { parts.push(typeof v === 'object' ? __safeStringify(v) : String(v)); } catch (e) { parts.push('[obj]'); }
    }
    __logs.push(parts.join(' ').slice(0, 240));
  }
  const console = Object.freeze({ log, warn: log, info: log, error: log });

  function plot(name, values, color) {
    const keys = Object.keys(__overlays);
    const label = String(name || '').slice(0, 40) || ('line_' + (keys.length + 1));
    if (label === '__proto__' || label === 'constructor' || label === 'prototype') return;
    if (!Object.prototype.hasOwnProperty.call(__overlays, label) && keys.length >= 6) return;
    if (!Array.isArray(values)) return;
    const col = /^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(String(color || '')) ? String(color) : '#38bdf8';
    const arr = new Array(__n).fill(null);
    for (let i = 0; i < Math.min(__n, values.length); i++) {
      const num = Number(values[i]);
      arr[i] = values[i] !== null && values[i] !== undefined && Number.isFinite(num) ? num : null;
    }
    __overlays[label] = { label, color: col, values: arr };
  }

  function signal(idx, sig, reason) {
    const i = Math.trunc(Number(idx));
    if (!Number.isFinite(i) || i < 0 || i >= __n) return;
    const s = String(sig || '').toLowerCase();
    if (s !== 'long' && s !== 'short' && s !== 'close' && s !== 'flat') return;
    __signals[i] = s === 'flat' ? null : s;
    __reasons[i] = String(reason || 'Custom rule signal').slice(0, 180);
  }

  ${executableCode}

  if (typeof strategy === 'function') {
    const __res = strategy({ candles, closes, highs, lows, volumes, params, indicators, plot, signal, log });
    if (__res && typeof __res === 'object' && Array.isArray(__res.signals)) {
      for (let __i = 0; __i < Math.min(__n, __res.signals.length); __i++) {
        const __s = __res.signals[__i];
        if (__s === 'long' || __s === 'short' || __s === 'close') {
          signal(__i, __s, (__res.reasons && __res.reasons[__i]) || 'Custom strategy');
        }
      }
    }
  }

  return __safeStringify({ signals: __signals, reasons: __reasons, overlays: __overlays, logs: __logs });
})();
`;

  if (isBot) activeBotRuns++;
  else {
    activeUserRuns++;
    if (trackUid) activeUserIds.add(trackUid);
  }
  let worker = null;
  try {
    worker = new Worker(QJS_WORKER_PATH, {
      workerData: { guestProgram, timeoutMs: boundedTimeout },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });

    const workerRes = await new Promise((resolve, reject) => {
      let settled = false;

      const killTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Strategy execution timed out after ${boundedTimeout}ms.`));
      }, boundedTimeout + 300);

      worker.once('message', (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        if (!msg?.ok) return reject(new Error(msg?.error || 'Custom strategy failed.'));
        resolve(msg);
      });

      worker.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        reject(new Error(err?.message || 'Sandbox worker error.'));
      });

      worker.once('exit', (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        reject(new Error(`Sandbox worker exited unexpectedly (code ${exitCode}).`));
      });
    });

    if (typeof workerRes.rawJson !== 'string' || Buffer.byteLength(workerRes.rawJson, 'utf8') > 512_000) {
      throw new Error('Invalid or oversized strategy output payload.');
    }

    const parsed = JSON.parse(workerRes.rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Strategy sandbox returned an invalid payload shape.');
    }
    const n = safeCandles.length;
    const signals = Array.isArray(parsed.signals)
      ? parsed.signals.slice(0, n).map((s) => (s === 'long' || s === 'short' || s === 'close' ? s : null))
      : new Array(n).fill(null);
    const reasons = Array.isArray(parsed.reasons)
      ? parsed.reasons.slice(0, n).map((r) => (typeof r === 'string' ? r.slice(0, 180) : ''))
      : new Array(n).fill('');

    const safeOverlays = Object.create(null);
    if (parsed.overlays && typeof parsed.overlays === 'object' && !Array.isArray(parsed.overlays)) {
      for (const [k, v] of Object.entries(parsed.overlays).slice(0, 6)) {
        const cleanKey = typeof k === 'string' ? k.slice(0, 40) : '';
        if (!cleanKey || cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') continue;
        if (!v || typeof v !== 'object' || Array.isArray(v) || !Array.isArray(v.values)) continue;
        const rawLabel = typeof v.label === 'string' ? v.label.slice(0, 40) : cleanKey;
        const rawColor = typeof v.color === 'string' && /^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(v.color) ? v.color : '#38bdf8';
        safeOverlays[cleanKey] = {
          label: rawLabel,
          color: rawColor,
          values: v.values.slice(0, n).map((val) => (typeof val === 'number' && Number.isFinite(val) ? val : null)),
        };
      }
    }

    const logs = Array.isArray(parsed.logs)
      ? parsed.logs.slice(0, 40).map((ln) => (typeof ln === 'string' ? ln.slice(0, 240) : typeof ln === 'number' || typeof ln === 'boolean' ? String(ln) : '[obj]'))
      : [];

    const atrArr = atr(safeCandles, 14);
    return {
      language: cleanLang,
      pineMeta,
      warnings,
      params: effectiveParams,
      signals,
      reasons,
      overlays: { ...safeOverlays },
      logs,
      durationMs: workerRes.durationMs || 0,
      latestAtr: atrArr[n - 1] || null,
    };
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
    if (isBot) activeBotRuns = Math.max(0, activeBotRuns - 1);
    else {
      activeUserRuns = Math.max(0, activeUserRuns - 1);
      if (trackUid) activeUserIds.delete(trackUid);
    }
  }
}
