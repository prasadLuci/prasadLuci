/**
 * Pine Script v5 transpiler, metadata extractor, TradingView alert generator,
 * and starter templates for DeltaForge.
 *
 * Transpiled JavaScript runs strictly inside the isolated QuickJS WebAssembly
 * worker sandbox (never via host eval/Function).
 */

export const MAX_PINE_BYTES = 16 * 1024;

const PINE_COLORS = {
  green: '#10b981',
  lime: '#22c55e',
  emerald: '#10b981',
  teal: '#14b8a6',
  red: '#ef4444',
  maroon: '#b91c1c',
  blue: '#3b82f6',
  navy: '#1d4ed8',
  aqua: '#38bdf8',
  orange: '#f59e0b',
  yellow: '#eab308',
  fuchsia: '#ec4899',
  purple: '#a855f7',
  white: '#e8eef6',
  silver: '#cbd5e1',
  gray: '#94a3b8',
  black: '#0f172a',
};

const DEFAULT_PLOT_PALETTE = ['#38bdf8', '#f59e0b', '#10b981', '#ef4444', '#22d3ee', '#eab308'];

export const PINE_TEMPLATES = [
  {
    id: 'pine_ema_rsi',
    name: 'EMA Cross + RSI Filter',
    language: 'pinescript',
    description: 'Classic dual EMA crossover filtered by Wilder RSI momentum with TradingView alert messages.',
    defaultTimeframe: '15m',
    defaultParams: {
      fastLen: 9,
      slowLen: 21,
      rsiLen: 14,
      stopLossPct: 1.5,
      takeProfitPct: 3.2,
    },
    code: `//@version=5
strategy("EMA Cross + RSI Filter", overlay=true, initial_capital=10000)

fastLen = input.int(9, "Fast EMA", minval=2, maxval=200)
slowLen = input.int(21, "Slow EMA", minval=5, maxval=400)
rsiLen  = input.int(14, "RSI Length", minval=2, maxval=100)

fastEma = ta.ema(close, fastLen)
slowEma = ta.ema(close, slowLen)
rsiVal  = ta.rsi(close, rsiLen)

plot(fastEma, "Fast EMA", color=color.aqua)
plot(slowEma, "Slow EMA", color=color.orange)

longCond  = ta.crossover(fastEma, slowEma) and rsiVal > 48 and rsiVal < 74
shortCond = ta.crossunder(fastEma, slowEma) and rsiVal < 52 and rsiVal > 26

if longCond
    strategy.entry("Long", strategy.long, comment="EMA Cross Up")

if shortCond
    strategy.entry("Short", strategy.short, comment="EMA Cross Down")

alertcondition(longCond, title="Delta Long", message="EMA Cross Up")
alertcondition(shortCond, title="Delta Short", message="EMA Cross Down")
`,
  },
  {
    id: 'pine_supertrend',
    name: 'SuperTrend Trend Rider',
    language: 'pinescript',
    description: 'Follows TradingView SuperTrend flips with a 200-EMA directional bias filter.',
    defaultTimeframe: '1h',
    defaultParams: {
      factor: 3.0,
      atrLen: 10,
      biasLen: 100,
      stopLossPct: 2.0,
      takeProfitPct: 4.5,
    },
    code: `//@version=5
strategy("SuperTrend Trend Rider", overlay=true, initial_capital=10000)

factor  = input.float(3.0, "Factor", step=0.1, minval=0.5, maxval=10.0)
atrLen  = input.int(10, "ATR Period", minval=2, maxval=100)
biasLen = input.int(100, "Bias EMA", minval=10, maxval=400)

[stLine, stDir] = ta.supertrend(factor, atrLen)
biasEma = ta.ema(close, biasLen)

plot(stLine, "SuperTrend", color=color.green)
plot(biasEma, "Bias EMA", color=color.orange)

// Note: Pine v5 SuperTrend direction < 0 is bullish (uptrend), > 0 is bearish
longCond  = ta.change(stDir) < 0 and close > biasEma
shortCond = ta.change(stDir) > 0 and close < biasEma

if longCond
    strategy.entry("Long", strategy.long, comment="SuperTrend Flip Long")

if shortCond
    strategy.entry("Short", strategy.short, comment="SuperTrend Flip Short")

alertcondition(longCond, title="ST Long", message="SuperTrend bullish flip")
alertcondition(shortCond, title="ST Short", message="SuperTrend bearish flip")
`,
  },
  {
    id: 'pine_bb_reversion',
    name: 'Bollinger Mean Reversion',
    language: 'pinescript',
    description: 'Enters when price reclaims inside Bollinger Bands confirmed by RSI extreme zones.',
    defaultTimeframe: '15m',
    defaultParams: {
      bbLen: 20,
      bbMult: 2.0,
      rsiLen: 14,
      oversold: 34,
      overbought: 66,
      stopLossPct: 1.4,
      takeProfitPct: 2.6,
    },
    code: `//@version=5
strategy("Bollinger Mean Reversion", overlay=true, initial_capital=10000)

bbLen      = input.int(20, "BB Length", minval=5, maxval=100)
bbMult     = input.float(2.0, "BB StdDev", step=0.1, minval=0.5, maxval=4.0)
rsiLen     = input.int(14, "RSI Length", minval=2, maxval=50)
oversold   = input.int(34, "RSI Oversold", minval=5, maxval=50)
overbought = input.int(66, "RSI Overbought", minval=50, maxval=95)

[basis, upper, lower] = ta.bb(close, bbLen, bbMult)
rsiVal = ta.rsi(close, rsiLen)

plot(basis, "BB Basis", color=color.aqua)
plot(upper, "BB Upper", color=color.red)
plot(lower, "BB Lower", color=color.green)

longCond  = close[1] < lower[1] and close > lower and rsiVal <= oversold + 8
shortCond = close[1] > upper[1] and close < upper and rsiVal >= overbought - 8

if longCond
    strategy.entry("Long", strategy.long, comment="BB Lower Reclaim")

if shortCond
    strategy.entry("Short", strategy.short, comment="BB Upper Reject")

if strategy.position_size > 0 and ta.crossover(close, basis)
    strategy.close("Long", comment="Mean Target")

if strategy.position_size < 0 and ta.crossunder(close, basis)
    strategy.close("Short", comment="Mean Target")
`,
  },
  {
    id: 'pine_macd_momentum',
    name: 'MACD Momentum Cross',
    language: 'pinescript',
    description: 'Captures MACD line crossovers with trend confirmation from a 50-bar EMA.',
    defaultTimeframe: '30m',
    defaultParams: {
      fastLen: 12,
      slowLen: 26,
      sigLen: 9,
      trendLen: 50,
      stopLossPct: 1.8,
      takeProfitPct: 3.6,
    },
    code: `//@version=5
strategy("MACD Momentum Cross", overlay=false, initial_capital=10000)

fastLen  = input.int(12, "Fast Length", minval=2, maxval=100)
slowLen  = input.int(26, "Slow Length", minval=5, maxval=200)
sigLen   = input.int(9, "Signal Length", minval=2, maxval=50)
trendLen = input.int(50, "Trend EMA", minval=10, maxval=300)

[macdLine, sigLine, histLine] = ta.macd(close, fastLen, slowLen, sigLen)
trendEma = ta.ema(close, trendLen)

plot(trendEma, "Trend EMA", color=color.orange)

longCond  = ta.crossover(macdLine, sigLine) and close > trendEma
shortCond = ta.crossunder(macdLine, sigLine) and close < trendEma

if longCond
    strategy.entry("Long", strategy.long, comment="MACD Bull Cross")

if shortCond
    strategy.entry("Short", strategy.short, comment="MACD Bear Cross")
`,
  },
  {
    id: 'pine_donchian',
    name: 'Donchian Turtle Breakout',
    language: 'pinescript',
    description: 'Breakout system buying N-bar highs and shorting N-bar lows with ATR stop awareness.',
    defaultTimeframe: '1h',
    defaultParams: {
      entryLen: 20,
      exitLen: 10,
      stopLossPct: 2.0,
      takeProfitPct: 5.0,
    },
    code: `//@version=5
strategy("Donchian Turtle Breakout", overlay=true, initial_capital=10000)

entryLen = input.int(20, "Entry Breakout Bars", minval=5, maxval=120)
exitLen  = input.int(10, "Exit Lookback Bars", minval=3, maxval=60)

upper = ta.highest(high, entryLen)
lower = ta.lowest(low, entryLen)
mid   = (upper + lower) / 2

plot(upper, "Donchian High", color=color.green)
plot(lower, "Donchian Low", color=color.red)
plot(mid, "Donchian Mid", color=color.aqua)

longCond  = close > upper[1]
shortCond = close < lower[1]

exitLong  = close < ta.lowest(low, exitLen)[1]
exitShort = close > ta.highest(high, exitLen)[1]

if longCond
    strategy.entry("Long", strategy.long, comment="Donchian High Breakout")

if shortCond
    strategy.entry("Short", strategy.short, comment="Donchian Low Breakdown")

if strategy.position_size > 0 and exitLong
    strategy.close("Long", comment="Channel Exit")

if strategy.position_size < 0 and exitShort
    strategy.close("Short", comment="Channel Exit")
`,
  },
  {
    id: 'pine_blank',
    name: 'Blank Pine v5 Starter',
    language: 'pinescript',
    description: 'Minimal TradingView Pine Script v5 scaffold ready for custom rules and webhooks.',
    defaultTimeframe: '15m',
    defaultParams: {
      len: 20,
      stopLossPct: 1.5,
      takeProfitPct: 3.0,
    },
    code: `//@version=5
strategy("My Delta Pine Strategy", overlay=true, initial_capital=10000)

len = input.int(20, "SMA Length", minval=2, maxval=200)
basis = ta.sma(close, len)

plot(basis, "SMA Basis", color=color.aqua)

if ta.crossover(close, basis)
    strategy.entry("Long", strategy.long, comment="Close crossed above SMA")

if ta.crossunder(close, basis)
    strategy.entry("Short", strategy.short, comment="Close crossed below SMA")
`,
  },
];

// --- Argument parsing helpers ---

function splitTopLevelArgs(argStr) {
  const args = [];
  let cur = '';
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;
  let escape = false;

  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (quote) {
      cur += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      if (cur.trim()) args.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) args.push(cur.trim());
  return args;
}

function parseNamedArgs(rawArgs) {
  const positional = [];
  const named = Object.create(null);
  for (const part of rawArgs) {
    // Match top-level `key = value` (not `==`, `!=`, `<=`, `>=`, `:=`)
    let eqIdx = -1;
    let dp = 0;
    let db = 0;
    let q = null;
    let esc = false;
    for (let i = 0; i < part.length; i++) {
      const ch = part[i];
      if (q) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === q) q = null;
        continue;
      }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === '(') dp++;
      else if (ch === ')') dp = Math.max(0, dp - 1);
      else if (ch === '[') db++;
      else if (ch === ']') db = Math.max(0, db - 1);
      else if (ch === '=' && dp === 0 && db === 0) {
        const prev = part[i - 1];
        const next = part[i + 1];
        if (prev !== '=' && prev !== '!' && prev !== '<' && prev !== '>' && prev !== ':' && next !== '=') {
          eqIdx = i;
          break;
        }
      }
    }
    if (eqIdx > 0) {
      const key = part.slice(0, eqIdx).trim();
      const val = part.slice(eqIdx + 1).trim();
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) && key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
        named[key] = val;
        continue;
      }
    }
    positional.push(part);
  }
  return { positional, named };
}

function unquoteString(expr) {
  if (!expr) return '';
  const t = expr.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  }
  return t;
}

function parseScalarLiteral(raw) {
  const s = String(raw ?? '').trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return unquoteString(s);
  }
  return s;
}

function resolveColorLiteral(raw, fallbackIdx = 0) {
  if (!raw) return DEFAULT_PLOT_PALETTE[fallbackIdx % DEFAULT_PLOT_PALETTE.length];
  const s = String(raw).trim();
  const hexMatch = s.match(/^#[0-9a-fA-F]{3,8}$/);
  if (hexMatch) return hexMatch[0];
  const newMatch = s.match(/^color\.new\s*\(\s*([^,)]+)/);
  if (newMatch) return resolveColorLiteral(newMatch[1].trim(), fallbackIdx);
  const named = s.match(/^color\.([a-z]+)$/i);
  if (named && PINE_COLORS[named[1].toLowerCase()]) return PINE_COLORS[named[1].toLowerCase()];
  if (s === 'red') return PINE_COLORS.red;
  if (s === 'green') return PINE_COLORS.green;
  return DEFAULT_PLOT_PALETTE[fallbackIdx % DEFAULT_PLOT_PALETTE.length];
}

// Find matching closing paren starting at openIdx
function findMatchingParen(str, openIdx) {
  let depth = 0;
  let q = null;
  let esc = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (q) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Strip // and /* */ comments while preserving string literals and line count
function stripPineComments(source) {
  let out = '';
  let q = null;
  let esc = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (q) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      if (i < source.length) out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

// Join continuation lines where parens/brackets remain open
function joinContinuedLines(rawLines) {
  const logical = [];
  let buf = '';
  let startLine = 1;
  let indent = 0;
  let depth = 0;

  const countBalance = (line) => {
    let q = null;
    let esc = false;
    let delta = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === q) q = null;
        continue;
      }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === '(' || ch === '[') delta++;
      else if (ch === ')' || ch === ']') delta--;
    }
    return delta;
  };

  for (let idx = 0; idx < rawLines.length; idx++) {
    const expanded = rawLines[idx].replace(/\t/g, '    ');
    if (!expanded.trim()) {
      if (depth > 0) continue;
      continue;
    }
    if (depth === 0) {
      startLine = idx + 1;
      indent = expanded.length - expanded.trimStart().length;
      buf = expanded.trim();
    } else {
      buf += ' ' + expanded.trim();
    }
    depth = Math.max(0, depth + countBalance(expanded));
    if (depth === 0) {
      logical.push({ lineNo: startLine, indent, text: buf });
      buf = '';
    }
  }
  if (buf.trim()) {
    logical.push({ lineNo: startLine, indent, text: buf });
  }
  return logical;
}

/**
 * Inspects Pine Script metadata (version, title, overlay, input declarations, alertconditions)
 * without executing the script. Safe to run on the backend or preview.
 */
export function extractPineMetadata(source) {
  if (typeof source !== 'string') return { version: 5, kind: 'strategy', title: 'Untitled Pine Strategy', overlay: true, inputs: [], alerts: [] };
  const versionMatch = source.match(/\/\/@version\s*=\s*(\d+)/);
  const version = versionMatch ? Number(versionMatch[1]) : 5;
  const cleaned = stripPineComments(source);
  const lines = joinContinuedLines(cleaned.split(/\r?\n/));

  let kind = 'strategy';
  let title = 'Pine Strategy';
  let overlay = true;
  const inputs = [];
  const alerts = [];

  for (const { text } of lines) {
    const declMatch = text.match(/^(strategy|indicator|study)\s*\(([\s\S]*)\)$/);
    if (declMatch) {
      kind = declMatch[1] === 'strategy' ? 'strategy' : 'indicator';
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(declMatch[2]));
      const rawTitle = named.title || positional[0];
      if (rawTitle) title = unquoteString(rawTitle).slice(0, 80);
      if (named.overlay !== undefined) overlay = named.overlay === 'true';
      continue;
    }

    const inputMatch = text.match(/^(?:var\s+)?(?:(?:int|float|bool|string)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*input(?:\.(int|float|bool|string|source|symbol|timeframe))?\s*\(([\s\S]*)\)$/);
    if (inputMatch) {
      const varName = inputMatch[1];
      const explicitType = inputMatch[2] || 'auto';
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(inputMatch[3]));
      const rawDef = named.defval !== undefined ? named.defval : positional[0];
      const defVal = parseScalarLiteral(rawDef);
      const label = unquoteString(named.title || positional[1] || varName).slice(0, 60);
      let inferredType = explicitType;
      if (inferredType === 'auto') {
        if (typeof defVal === 'boolean') inferredType = 'bool';
        else if (typeof defVal === 'number') inferredType = Number.isInteger(defVal) ? 'int' : 'float';
        else inferredType = 'string';
      }
      inputs.push({
        key: varName,
        type: inferredType,
        label,
        defaultValue: defVal,
        min: named.minval !== undefined ? Number(named.minval) : undefined,
        max: named.maxval !== undefined ? Number(named.maxval) : undefined,
        step: named.step !== undefined ? Number(named.step) : undefined,
      });
      continue;
    }

    const alertMatch = text.match(/^alertcondition\s*\(([\s\S]*)\)$/);
    if (alertMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(alertMatch[1]));
      alerts.push({
        title: unquoteString(named.title || positional[1] || 'Alert').slice(0, 60),
        message: unquoteString(named.message || positional[2] || '').slice(0, 180),
      });
    }
  }

  return { version, kind, title, overlay, inputs, alerts };
}

/**
 * Transpiles Pine Script v5 into a deterministic bar-by-bar JavaScript program
 * designed to run inside QuickJS WASM (with lib/indicators.js loaded in guest context).
 */
export function transpilePineScript(source, userParams = {}) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('Pine Script code cannot be empty.');
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_PINE_BYTES) {
    throw new Error(`Pine Script exceeds maximum size of ${MAX_PINE_BYTES / 1024} KB.`);
  }

  const meta = extractPineMetadata(source);
  const cleaned = stripPineComments(source);
  const logicalLines = joinContinuedLines(cleaned.split(/\r?\n/));

  // Track declared series variables & call-site counters
  const seriesVars = new Set(['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'bar_index', 'time']);
  const varVars = new Set();
  const userFuncs = new Map();
  let taCallSeq = 0;
  let plotSeq = 0;
  let alertSeq = 0;
  const warnings = [];
  const pineInputDefaults = Object.create(null);
  for (const inp of meta.inputs) {
    if (typeof inp.defaultValue === 'number' || typeof inp.defaultValue === 'boolean' || typeof inp.defaultValue === 'string') {
      pineInputDefaults[inp.key] = inp.defaultValue;
    }
  }

  // First pass: collect variable declarations and single-line user functions
  for (const ln of logicalLines) {
    const t = ln.text;
    const fnMatch = t.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*=>\s*([\s\S]+)$/);
    if (fnMatch) {
      userFuncs.set(fnMatch[1], {
        args: fnMatch[2].split(',').map((a) => a.trim()).filter(Boolean),
        body: fnMatch[3].trim(),
      });
      continue;
    }
    const tupleMatch = t.match(/^\[([^\]]+)\]\s*=\s*/);
    if (tupleMatch) {
      for (const id of tupleMatch[1].split(',')) {
        const cleanId = id.trim();
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanId)) seriesVars.add(cleanId);
      }
      continue;
    }
    const varMatch = t.match(/^(?:varip|var)\s+(?:(?:int|float|bool|string|color|series)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*/);
    if (varMatch) {
      seriesVars.add(varMatch[1]);
      varVars.add(varMatch[1]);
      continue;
    }
    const assignMatch = t.match(/^(?:(?:int|float|bool|string|color)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?!=)/);
    if (assignMatch) {
      seriesVars.add(assignMatch[1]);
    }
  }

  // Rewrite expression from Pine Script to sandboxed JS inside bar loop
  function rewriteExpr(expr, localParams = new Set(), lineNo = 0) {
    let s = String(expr ?? '').trim();
    if (!s) return 'null';

    // Replace ta.* / math.* / str.* / nz / na / fixnan / color.* calls recursively using paren matching
    const builtins = [
      'ta.crossover', 'ta.crossunder', 'ta.cross',
      'ta.sma', 'ta.ema', 'ta.rma', 'ta.wma',
      'ta.rsi', 'ta.macd', 'ta.bb', 'ta.atr',
      'ta.supertrend', 'ta.vwap', 'ta.highest', 'ta.lowest',
      'ta.stdev', 'ta.change', 'ta.stoch', 'ta.dmi',
      'ta.cum', 'ta.valuewhen', 'ta.barssince',
      'request.security',
      'math.abs', 'math.max', 'math.min', 'math.round',
      'math.floor', 'math.ceil', 'math.sqrt', 'math.pow', 'math.log', 'math.avg',
      'str.tostring', 'color.new', 'nz', 'na', 'fixnan',
    ];

    // Mask string literals into placeholders while transforming
    const strings = [];
    s = s.replace(/(["'])(?:\\.|(?!\1)[^\\])*\1/g, (m) => {
      const idx = strings.length;
      strings.push(m);
      return `__STR_${idx}__`;
    });

    // Replace color.* constants
    s = s.replace(/\bcolor\.([a-zA-Z]+)\b/g, (m, cName) => {
      const hex = PINE_COLORS[cName.toLowerCase()];
      return hex ? `"${hex}"` : m;
    });

    // Replace standalone hex colors like #38bdf8
    s = s.replace(/#[0-9a-fA-F]{3,8}\b/g, (m) => `"${m}"`);

    // Replace strategy constants
    s = s.replace(/\bstrategy\.long\b/g, '"long"');
    s = s.replace(/\bstrategy\.short\b/g, '"short"');
    s = s.replace(/\bstrategy\.position_size\b/g, '__posSize');
    s = s.replace(/\bstrategy\.position_avg_price\b/g, '__posEntry');
    s = s.replace(/\bstrategy\.equity\b/g, '10000');
    s = s.replace(/\bsyminfo\.ticker\b/g, '"DELTA"');
    s = s.replace(/\btimestamp\b/g, '__barTime');
    s = s.replace(/\balert\.freq_once_per_bar_close\b/g, '"bar_close"');
    s = s.replace(/\balert\.freq_once_per_bar\b/g, '"bar"');
    s = s.replace(/\balert\.freq_all\b/g, '"all"');
    s = s.replace(/\bta\.tr\b(?!\s*\()/g, '__tr(__i)');
    s = s.replace(/\bta\.vwap\b(?!\s*\()/g, '__taVwap("vwap_prop", hlc3, __i)');

    // Replace Pine boolean operators
    s = s.replace(/\band\b/g, '&&');
    s = s.replace(/\bor\b/g, '||');
    s = s.replace(/\bnot\b/g, '!');
    s = s.replace(/\bna\b(?!\s*\()/g, 'NaN');

    // Recursively transform function calls
    function transformCalls(input) {
      let result = '';
      let i = 0;
      while (i < input.length) {
        let matched = null;
        for (const fn of builtins) {
          if (input.startsWith(fn, i)) {
            const prevChar = i > 0 ? input[i - 1] : '';
            const afterIdx = i + fn.length;
            if (!/[a-zA-Z0-9_.]/.test(prevChar)) {
              const rest = input.slice(afterIdx);
              const wsMatch = rest.match(/^\s*\(/);
              if (wsMatch) {
                matched = { fn, openIdx: afterIdx + wsMatch[0].length - 1 };
                break;
              }
            }
          }
        }
        // Also check user-defined functions
        if (!matched) {
          const idMatch = input.slice(i).match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
          const prevChar = i > 0 ? input[i - 1] : '';
          if (idMatch && !/[a-zA-Z0-9_.]/.test(prevChar) && userFuncs.has(idMatch[1])) {
            matched = { fn: idMatch[1], isUser: true, openIdx: i + idMatch[0].length - 1 };
          }
        }

        if (!matched) {
          result += input[i++];
          continue;
        }

        const closeIdx = findMatchingParen(input, matched.openIdx);
        if (closeIdx === -1) {
          throw new Error(`Line ${lineNo}: Unclosed "(" in call to ${matched.fn}.`);
        }
        const rawInner = input.slice(matched.openIdx + 1, closeIdx);
        const rawArgList = splitTopLevelArgs(rawInner);
        const { positional, named } = parseNamedArgs(rawArgList);

        // Restore string literals inside raw args before recursively rewriting
        const trArg = (a) => rewriteExprFragment(transformCalls(a));

        // Optional history lookback suffix like ta.highest(high, 20)[1]
        let lookbackExpr = null;
        let nextCursor = closeIdx + 1;
        const lbMatch = input.slice(nextCursor).match(/^\s*\[([^\]]+)\]/);
        if (lbMatch && !matched.fn.startsWith('math.') && !matched.fn.startsWith('str.') && !matched.fn.startsWith('color.')) {
          lookbackExpr = rewriteExprFragment(transformCalls(lbMatch[1]));
          nextCursor += lbMatch[0].length;
        }

        if (matched.isUser) {
          const uFn = userFuncs.get(matched.fn);
          const compiledArgs = positional.map(trArg).join(', ');
          result += `__uf_${matched.fn}(${compiledArgs})`;
          i = nextCursor;
          continue;
        }

        const id = `c${++taCallSeq}`;
        const wrapLb = (callCode) => (lookbackExpr ? `__taHist("${id}", (${callCode}), __i, (${lookbackExpr}))` : `__taHist("${id}", (${callCode}), __i, 0)`);

        switch (matched.fn) {
          case 'ta.sma':
            result += wrapLb(`__taSma("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '14')}, __i)`);
            break;
          case 'ta.ema':
            result += wrapLb(`__taEma("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '14')}, __i)`);
            break;
          case 'ta.rma':
            result += wrapLb(`__taRma("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '14')}, __i)`);
            break;
          case 'ta.wma':
            result += wrapLb(`__taWma("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '14')}, __i)`);
            break;
          case 'ta.rsi':
            result += wrapLb(`__taRsi("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '14')}, __i)`);
            break;
          case 'ta.stdev':
            result += wrapLb(`__taStdev("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '20')}, __i)`);
            break;
          case 'ta.atr':
            result += wrapLb(`__taAtr("${id}", ${trArg(positional[0] ?? '14')}, __i)`);
            break;
          case 'ta.vwap':
            result += wrapLb(`__taVwap("${id}", ${positional[0] ? trArg(positional[0]) : '__hlc3(__i)'}, __i)`);
            break;
          case 'ta.highest':
            if (positional.length >= 2) {
              result += wrapLb(`__taHighest("${id}", ${trArg(positional[0])}, ${trArg(positional[1])}, __i)`);
            } else {
              result += wrapLb(`__taHighest("${id}", highs[__i], ${trArg(positional[0] ?? '14')}, __i)`);
            }
            break;
          case 'ta.lowest':
            if (positional.length >= 2) {
              result += wrapLb(`__taLowest("${id}", ${trArg(positional[0])}, ${trArg(positional[1])}, __i)`);
            } else {
              result += wrapLb(`__taLowest("${id}", lows[__i], ${trArg(positional[0] ?? '14')}, __i)`);
            }
            break;
          case 'ta.crossover':
            result += wrapLb(`__taCrossover("${id}", ${trArg(positional[0] ?? '0')}, ${trArg(positional[1] ?? '0')}, __i)`);
            break;
          case 'ta.crossunder':
            result += wrapLb(`__taCrossunder("${id}", ${trArg(positional[0] ?? '0')}, ${trArg(positional[1] ?? '0')}, __i)`);
            break;
          case 'ta.cross':
            result += wrapLb(`__taCross("${id}", ${trArg(positional[0] ?? '0')}, ${trArg(positional[1] ?? '0')}, __i)`);
            break;
          case 'ta.change':
            result += wrapLb(`__taChange("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '1')}, __i)`);
            break;
          case 'ta.macd':
            result += `__taMacd("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '12')}, ${trArg(positional[2] ?? '26')}, ${trArg(positional[3] ?? '9')}, __i)`;
            break;
          case 'ta.bb':
            result += `__taBb("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? '20')}, ${trArg(positional[2] ?? '2')}, __i)`;
            break;
          case 'ta.supertrend':
            result += `__taSupertrend("${id}", ${trArg(positional[0] ?? '3')}, ${trArg(positional[1] ?? '10')}, __i)`;
            break;
          case 'ta.dmi':
            result += `__taDmi("${id}", ${trArg(positional[0] ?? '14')}, ${trArg(positional[1] ?? positional[0] ?? '14')}, __i)`;
            break;
          case 'ta.stoch':
            result += wrapLb(`__taStoch("${id}", ${trArg(positional[0] ?? 'close')}, ${trArg(positional[1] ?? 'high')}, ${trArg(positional[2] ?? 'low')}, ${trArg(positional[3] ?? '14')}, __i)`);
            break;
          case 'ta.cum':
            result += wrapLb(`__taCum("${id}", ${trArg(positional[0] ?? '0')}, __i)`);
            break;
          case 'ta.valuewhen':
            result += wrapLb(`__taValuewhen("${id}", ${trArg(positional[0] ?? 'false')}, ${trArg(positional[1] ?? 'close')}, ${trArg(positional[2] ?? '0')}, __i)`);
            break;
          case 'ta.barssince':
            result += wrapLb(`__taBarssince("${id}", ${trArg(positional[0] ?? 'false')}, __i)`);
            break;
          case 'request.security':
            warnings.push(`Line ${lineNo}: request.security() is approximated with current chart timeframe in local backtests; use TradingView Webhooks for live multi-timeframe signals.`);
            result += trArg(positional[2] ?? named.expression ?? 'close');
            break;
          case 'math.abs': result += `__mAbs(${trArg(positional[0])})`; break;
          case 'math.max': result += `__mMax(${positional.map(trArg).join(', ')})`; break;
          case 'math.min': result += `__mMin(${positional.map(trArg).join(', ')})`; break;
          case 'math.round': result += `__mRound(${trArg(positional[0])})`; break;
          case 'math.floor': result += `Math.floor(${trArg(positional[0])})`; break;
          case 'math.ceil': result += `Math.ceil(${trArg(positional[0])})`; break;
          case 'math.sqrt': result += `Math.sqrt(${trArg(positional[0])})`; break;
          case 'math.pow': result += `Math.pow(${trArg(positional[0])}, ${trArg(positional[1])})`; break;
          case 'math.log': result += `Math.log(${trArg(positional[0])})`; break;
          case 'math.avg': result += `__mAvg(${positional.map(trArg).join(', ')})`; break;
          case 'str.tostring': result += `String(${trArg(positional[0])} ?? '')`; break;
          case 'color.new': result += JSON.stringify(resolveColorLiteral(positional[0] || named.color)); break;
          case 'nz': result += `__nz(${trArg(positional[0])}, ${positional[1] !== undefined ? trArg(positional[1]) : '0'})`; break;
          case 'na': result += `(${trArg(positional[0])} === null || ${trArg(positional[0])} === undefined || Number.isNaN(${trArg(positional[0])}))`; break;
          case 'fixnan': result += wrapLb(`__fixnan("${id}", ${trArg(positional[0])}, __i)`); break;
          default:
            result += `${matched.fn}(${rawInner})`;
        }
        i = nextCursor;
      }
      return result;
    }

    function rewriteExprFragment(frag) {
      // Do NOT touch already-emitted helper calls like __taEma("c1", ...)
      // Only rewrite Pine identifiers & lookbacks outside __... tokens and string tokens
      let out = '';
      let i = 0;
      while (i < frag.length) {
        const ch = frag[i];
        // Skip string literals inside emitted helper args
        if (ch === '"' || ch === "'") {
          const q = ch;
          let j = i + 1;
          while (j < frag.length) {
            if (frag[j] === '\\') { j += 2; continue; }
            if (frag[j] === q) { j++; break; }
            j++;
          }
          out += frag.slice(i, j);
          i = j;
          continue;
        }
        // Identifiers
        if (/[a-zA-Z_]/.test(ch)) {
          let j = i + 1;
          while (j < frag.length && /[a-zA-Z0-9_]/.test(frag[j])) j++;
          const ident = frag.slice(i, j);
          const prevChar = i > 0 ? frag[i - 1] : '';

          // Skip object properties (e.g. foo.bar) or already-internal runtime symbols or placeholders
          if (prevChar === '.' || ident.startsWith('__') || ident === 'Math' || ident === 'String' || ident === 'Number' || ident === 'true' || ident === 'false' || ident === 'null' || ident === 'undefined' || ident === 'params') {
            out += ident;
            i = j;
            continue;
          }
          if (localParams.has(ident)) {
            out += ident;
            i = j;
            continue;
          }
          // Check optional [offset] lookback
          let offsetCode = null;
          let nextIdx = j;
          if (seriesVars.has(ident)) {
            const lb = frag.slice(j).match(/^\s*\[([^\]]+)\]/);
            if (lb) {
              offsetCode = rewriteExprFragment(lb[1].trim());
              nextIdx = j + lb[0].length;
            }
            const ref = builtinSeriesRef(ident);
            if (ref) {
              out += offsetCode !== null ? `__at(${ref}, __i, (${offsetCode}))` : `${ref}[__i]`;
            } else if (ident === 'hl2') {
              out += offsetCode !== null ? `__hl2(__i - (${offsetCode}))` : '__hl2(__i)';
            } else if (ident === 'hlc3') {
              out += offsetCode !== null ? `__hlc3(__i - (${offsetCode}))` : '__hlc3(__i)';
            } else if (ident === 'ohlc4') {
              out += offsetCode !== null ? `__ohlc4(__i - (${offsetCode}))` : '__ohlc4(__i)';
            } else if (ident === 'bar_index') {
              out += offsetCode !== null ? `(__i - (${offsetCode}))` : '__i';
            } else if (ident === 'time') {
              out += offsetCode !== null ? `__at(__times, __i, (${offsetCode}))` : '__times[__i]';
            } else {
              out += offsetCode !== null ? `__get(__s["${ident}"], __i, (${offsetCode}))` : `__get(__s["${ident}"], __i, 0)`;
            }
            i = nextIdx;
            continue;
          }
          out += ident;
          i = j;
          continue;
        }
        out += ch;
        i++;
      }
      return out;
    }

    function builtinSeriesRef(ident) {
      if (ident === 'open') return 'opens';
      if (ident === 'high') return 'highs';
      if (ident === 'low') return 'lows';
      if (ident === 'close') return 'closes';
      if (ident === 'volume') return 'volumes';
      return null;
    }

    let transformed = transformCalls(s);
    transformed = rewriteExprFragment(transformed);

    // Restore masked string literals
    transformed = transformed.replace(/__STR_(\d+)__/g, (_, idx) => strings[Number(idx)]);
    return transformed;
  }

  // Emit statements with indentation-to-brace conversion
  const bodyLines = [];
  const funcLines = [];
  const indentStack = [0];

  function closeBlocksTo(targetIndent) {
    while (indentStack.length > 1 && targetIndent < indentStack[indentStack.length - 1]) {
      indentStack.pop();
      bodyLines.push('  }');
    }
  }

  for (let idx = 0; idx < logicalLines.length; idx++) {
    const ln = logicalLines[idx];
    const t = ln.text;

    if (!t) continue;
    closeBlocksTo(ln.indent);

    // Skip strategy()/indicator()/study() header declarations
    if (/^(strategy|indicator|study)\s*\([\s\S]*\)$/.test(t)) continue;
    // Skip purely visual Pine calls
    if (/^(hline|fill|bgcolor|plotshape|plotchar|barcolor|plotcandle|table\.new|table\.cell|label\.new|line\.new)\s*\([\s\S]*\)$/.test(t)) {
      continue;
    }

    // User-defined single-line function: name(a, b) => expr
    const fnMatch = t.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*=>\s*([\s\S]+)$/);
    if (fnMatch) {
      const fName = fnMatch[1];
      const fArgs = fnMatch[2].split(',').map((a) => a.trim()).filter(Boolean);
      const localSet = new Set(fArgs);
      funcLines.push(`  function __uf_${fName}(${fArgs.join(', ')}) { return (${rewriteExpr(fnMatch[3], localSet, ln.lineNo)}); }`);
      continue;
    }

    // if / else if / else blocks
    const ifMatch = t.match(/^if\s+([\s\S]+)$/);
    if (ifMatch) {
      bodyLines.push(`  if (${rewriteExpr(ifMatch[1], new Set(), ln.lineNo)}) {`);
      const next = logicalLines[idx + 1];
      if (next && next.indent > ln.indent) {
        indentStack.push(next.indent);
      } else {
        bodyLines.push('  }');
      }
      continue;
    }
    const elifMatch = t.match(/^else\s+if\s+([\s\S]+)$/);
    if (elifMatch) {
      bodyLines.push(`  else if (${rewriteExpr(elifMatch[1], new Set(), ln.lineNo)}) {`);
      const next = logicalLines[idx + 1];
      if (next && next.indent > ln.indent) {
        indentStack.push(next.indent);
      } else {
        bodyLines.push('  }');
      }
      continue;
    }
    if (t === 'else') {
      bodyLines.push('  else {');
      const next = logicalLines[idx + 1];
      if (next && next.indent > ln.indent) {
        indentStack.push(next.indent);
      } else {
        bodyLines.push('  }');
      }
      continue;
    }

    // Simple for loop: for i = 0 to 10 [by 1]
    const forMatch = t.match(/^for\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+?)\s+to\s+(.+?)(?:\s+by\s+(.+))?$/);
    if (forMatch) {
      const iter = forMatch[1];
      const startE = rewriteExpr(forMatch[2], new Set(), ln.lineNo);
      const endE = rewriteExpr(forMatch[3], new Set(), ln.lineNo);
      const stepE = forMatch[4] ? rewriteExpr(forMatch[4], new Set(), ln.lineNo) : '1';
      seriesVars.add(iter);
      bodyLines.push(`  for (let __iter_${iter} = (${startE}); __iter_${iter} <= (${endE}); __iter_${iter} += (${stepE})) { __s["${iter}"][__i] = __iter_${iter};`);
      const next = logicalLines[idx + 1];
      if (next && next.indent > ln.indent) {
        indentStack.push(next.indent);
      } else {
        bodyLines.push('  }');
      }
      continue;
    }

    // plot(...)
    const plotMatch = t.match(/^plot\s*\(([\s\S]*)\)$/);
    if (plotMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(plotMatch[1]));
      const valExpr = rewriteExpr(positional[0] || named.series || 'null', new Set(), ln.lineNo);
      const label = unquoteString(named.title || positional[1] || `Plot ${plotSeq + 1}`).slice(0, 40);
      const color = resolveColorLiteral(named.color || positional[2], plotSeq);
      const pid = `p${++plotSeq}`;
      bodyLines.push(`  __recordPlot("${pid}", ${JSON.stringify(label)}, ${JSON.stringify(color)}, (${valExpr}), __i);`);
      continue;
    }

    // alertcondition(...)
    const alertCondMatch = t.match(/^alertcondition\s*\(([\s\S]*)\)$/);
    if (alertCondMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(alertCondMatch[1]));
      const condExpr = rewriteExpr(positional[0] || named.condition || 'false', new Set(), ln.lineNo);
      const aTitle = unquoteString(named.title || positional[1] || `Alert ${alertSeq + 1}`).slice(0, 60);
      const aMsg = unquoteString(named.message || positional[2] || aTitle).slice(0, 140);
      bodyLines.push(`  if (${condExpr}) __recordAlert(${JSON.stringify(aTitle)}, ${JSON.stringify(aMsg)}, __i);`);
      alertSeq++;
      continue;
    }

    // alert(...)
    const alertCallMatch = t.match(/^alert\s*\(([\s\S]*)\)$/);
    if (alertCallMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(alertCallMatch[1]));
      const msgExpr = rewriteExpr(positional[0] || named.message || '""', new Set(), ln.lineNo);
      bodyLines.push(`  log("ALERT:", ${msgExpr});`);
      continue;
    }

    // strategy.entry(id, dir, comment=..., when=...)
    const entryMatch = t.match(/^strategy\.entry\s*\(([\s\S]*)\)$/);
    if (entryMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(entryMatch[1]));
      const entryId = rewriteExpr(positional[0] || named.id || '"Entry"', new Set(), ln.lineNo);
      const dirExpr = rewriteExpr(positional[1] || named.direction || '"long"', new Set(), ln.lineNo);
      const commentExpr = rewriteExpr(named.comment || named.alert_message || positional[0] || '"Pine Entry"', new Set(), ln.lineNo);
      const whenExpr = named.when ? rewriteExpr(named.when, new Set(), ln.lineNo) : 'true';
      bodyLines.push(`  if (${whenExpr}) __entry(${entryId}, ${dirExpr}, ${commentExpr}, __i);`);
      continue;
    }

    // strategy.close(id, comment=..., when=...)
    const closeMatch = t.match(/^strategy\.close\s*\(([\s\S]*)\)$/);
    if (closeMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(closeMatch[1]));
      const idExpr = rewriteExpr(positional[0] || named.id || '""', new Set(), ln.lineNo);
      const commentExpr = rewriteExpr(named.comment || named.alert_message || '"Pine Exit"', new Set(), ln.lineNo);
      const whenExpr = named.when ? rewriteExpr(named.when, new Set(), ln.lineNo) : 'true';
      bodyLines.push(`  if (${whenExpr}) __close(${idExpr}, ${commentExpr}, __i);`);
      continue;
    }

    // strategy.close_all(...)
    const closeAllMatch = t.match(/^strategy\.close_all\s*\(([\s\S]*)\)$/);
    if (closeAllMatch) {
      const { named } = parseNamedArgs(splitTopLevelArgs(closeAllMatch[1]));
      const commentExpr = rewriteExpr(named.comment || named.alert_message || '"Pine Close All"', new Set(), ln.lineNo);
      const whenExpr = named.when ? rewriteExpr(named.when, new Set(), ln.lineNo) : 'true';
      bodyLines.push(`  if (${whenExpr}) __close("", ${commentExpr}, __i);`);
      continue;
    }

    // strategy.exit(id, from_entry=..., stop=..., limit=..., loss=..., profit=...)
    const exitMatch = t.match(/^strategy\.exit\s*\(([\s\S]*)\)$/);
    if (exitMatch) {
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(exitMatch[1]));
      const fromExpr = rewriteExpr(named.from_entry || positional[1] || '""', new Set(), ln.lineNo);
      const stopExpr = named.stop ? rewriteExpr(named.stop, new Set(), ln.lineNo) : 'null';
      const limitExpr = named.limit ? rewriteExpr(named.limit, new Set(), ln.lineNo) : 'null';
      const whenExpr = named.when ? rewriteExpr(named.when, new Set(), ln.lineNo) : 'true';
      bodyLines.push(`  if (${whenExpr}) __setExit(${fromExpr}, (${stopExpr}), (${limitExpr}));`);
      continue;
    }

    // Tuple destructuring: [a, b, c] = expr
    const tupleMatch = t.match(/^\[([^\]]+)\]\s*=\s*([\s\S]+)$/);
    if (tupleMatch) {
      const ids = tupleMatch[1].split(',').map((id) => id.trim());
      const rhs = rewriteExpr(tupleMatch[2], new Set(), ln.lineNo);
      bodyLines.push(`  { const __t = (${rhs}) || []; ${ids.map((id, k) => (id === '_' ? '' : `__s["${id}"][__i] = __t[${k}] ?? null;`)).join(' ')} }`);
      continue;
    }

    // input.* assignment -> bind to params[varName] with default fallback!
    const inputMatch = t.match(/^(?:var\s+)?(?:(?:int|float|bool|string)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*input(?:\.(?:int|float|bool|string|source|symbol|timeframe))?\s*\(([\s\S]*)\)$/);
    if (inputMatch) {
      const varName = inputMatch[1];
      const { positional, named } = parseNamedArgs(splitTopLevelArgs(inputMatch[2]));
      const rawDef = named.defval !== undefined ? named.defval : positional[0];
      const defVal = parseScalarLiteral(rawDef);
      const safeDef = typeof defVal === 'string' && !seriesVars.has(defVal) ? JSON.stringify(defVal) : typeof defVal === 'number' || typeof defVal === 'boolean' ? JSON.stringify(defVal) : rewriteExpr(rawDef || 'null', new Set(), ln.lineNo);
      bodyLines.push(`  __s["${varName}"][__i] = Object.prototype.hasOwnProperty.call(params, ${JSON.stringify(varName)}) ? params[${JSON.stringify(varName)}] : (${safeDef});`);
      continue;
    }

    // var / varip declaration (initialize once on bar 0)
    const varDeclMatch = t.match(/^(?:varip|var)\s+(?:(?:int|float|bool|string|color|series)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([\s\S]+)$/);
    if (varDeclMatch) {
      const varName = varDeclMatch[1];
      const rhs = rewriteExpr(varDeclMatch[2], new Set(), ln.lineNo);
      bodyLines.push(`  if (__i === 0) __s["${varName}"][__i] = (${rhs});`);
      continue;
    }

    // Reassignment: x := expr or x += expr
    const reassignMatch = t.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(:=|\+=|-=|\*=|\/=)\s*([\s\S]+)$/);
    if (reassignMatch) {
      const varName = reassignMatch[1];
      const op = reassignMatch[2];
      const rhs = rewriteExpr(reassignMatch[3], new Set(), ln.lineNo);
      if (op === ':=') {
        bodyLines.push(`  __s["${varName}"][__i] = (${rhs});`);
      } else {
        const arith = op[0];
        bodyLines.push(`  __s["${varName}"][__i] = __nz(__s["${varName}"][__i], 0) ${arith} (${rhs});`);
      }
      continue;
    }

    // Standard variable assignment: [type] name = expr
    const assignMatch = t.match(/^(?:(?:int|float|bool|string|color)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?!=)([\s\S]+)$/);
    if (assignMatch) {
      const varName = assignMatch[1];
      const rhs = rewriteExpr(assignMatch[2], new Set(), ln.lineNo);
      bodyLines.push(`  __s["${varName}"][__i] = (${rhs});`);
      continue;
    }

    throw new Error(`Line ${ln.lineNo}: Unsupported Pine Script syntax: "${t.slice(0, 72)}"`);
  }

  closeBlocksTo(0);

  const mergedParams = { ...pineInputDefaults, ...(userParams || {}) };
  const seriesDeclList = [...seriesVars]
    .filter((k) => !['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'bar_index', 'time'].includes(k))
    .map((k) => `    ${JSON.stringify(k)}: new Array(__n).fill(null)`)
    .join(',\n');
  const carryForwardLines = [...varVars]
    .map((k) => `  if (__i > 0) __s[${JSON.stringify(k)}][__i] = __s[${JSON.stringify(k)}][__i - 1];`)
    .join('\n');

  const compiledJs = `
// Auto-transpiled from Pine Script v${meta.version}: ${meta.title.replace(/[\r\n]/g, ' ')}
(function() {
  const opens = candles.map(c => c.open);
  const __times = candles.map(c => c.time);
  const __s = {
${seriesDeclList}
  };
  const __state = Object.create(null);
  const __taHistMap = Object.create(null);
  const __plots = Object.create(null);
  let __posSide = 0; // 1 = long, -1 = short, 0 = flat
  let __posEntryId = '';
  let __posEntry = null;
  let __posStop = null;
  let __posLimit = null;
  let __posSize = 0;
  let __alertCount = 0;
  let __signalCount = 0;
  let __barTime = 0;

  function __valid(v) { return v !== null && v !== undefined && Number.isFinite(Number(v)); }
  function __nz(v, d) { const n = Number(v); return (v === null || v === undefined || !Number.isFinite(n)) ? (d === undefined ? 0 : d) : n; }
  function __at(arr, i, off) { const idx = i - Math.trunc(Number(off) || 0); if (idx < 0 || idx >= __n) return NaN; const v = arr[idx]; return (v === null || v === undefined) ? NaN : v; }
  function __get(arr, i, off) { return arr ? __at(arr, i, off) : NaN; }
  function __hl2(i) { return (i >= 0 && i < __n) ? (highs[i] + lows[i]) / 2 : NaN; }
  function __hlc3(i) { return (i >= 0 && i < __n) ? (highs[i] + lows[i] + closes[i]) / 3 : NaN; }
  function __ohlc4(i) { return (i >= 0 && i < __n) ? (opens[i] + highs[i] + lows[i] + closes[i]) / 4 : NaN; }
  function __tr(i) {
    if (i <= 0) return highs[0] - lows[0];
    return Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
  }
  function __mAbs(a) { return __valid(a) ? Math.abs(Number(a)) : NaN; }
  function __mRound(a) { return __valid(a) ? Math.round(Number(a)) : NaN; }
  function __mMax() { let m = -Infinity, ok = false; for (let k = 0; k < arguments.length; k++) { if (__valid(arguments[k])) { const v = Number(arguments[k]); if (v > m) m = v; ok = true; } } return ok ? m : NaN; }
  function __mMin() { let m = Infinity, ok = false; for (let k = 0; k < arguments.length; k++) { if (__valid(arguments[k])) { const v = Number(arguments[k]); if (v < m) m = v; ok = true; } } return ok ? m : NaN; }
  function __mAvg() { let s = 0, c = 0; for (let k = 0; k < arguments.length; k++) { if (__valid(arguments[k])) { s += Number(arguments[k]); c++; } } return c > 0 ? s / c : NaN; }

  function __st(id, init) {
    if (!__state[id]) __state[id] = init();
    return __state[id];
  }
  function __taHist(id, val, i, off) {
    let h = __taHistMap[id];
    if (!h) { h = new Array(__n).fill(NaN); __taHistMap[id] = h; }
    h[i] = (val === null || val === undefined) ? NaN : val;
    const o = Math.trunc(Number(off) || 0);
    return o === 0 ? h[i] : __at(h, i, o);
  }
  function __taSma(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ buf: [] }));
    if (__valid(val)) st.buf.push(Number(val));
    if (st.buf.length > L) st.buf.shift();
    if (st.buf.length < L) return NaN;
    let sum = 0; for (let k = 0; k < L; k++) sum += st.buf[k];
    return sum / L;
  }
  function __taWma(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ buf: [] }));
    if (__valid(val)) st.buf.push(Number(val));
    if (st.buf.length > L) st.buf.shift();
    if (st.buf.length < L) return NaN;
    let num = 0, den = 0;
    for (let k = 0; k < L; k++) { num += st.buf[k] * (k + 1); den += (k + 1); }
    return num / den;
  }
  function __taEma(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ count: 0, sum: 0, prev: NaN, k: 2 / (L + 1) }));
    if (!__valid(val)) return st.prev;
    const x = Number(val);
    st.count++;
    if (st.count < L) { st.sum += x; return NaN; }
    if (st.count === L) { st.sum += x; st.prev = st.sum / L; return st.prev; }
    st.prev = x * st.k + st.prev * (1 - st.k);
    return st.prev;
  }
  function __taRma(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ count: 0, sum: 0, prev: NaN, alpha: 1 / L }));
    if (!__valid(val)) return st.prev;
    const x = Number(val);
    st.count++;
    if (st.count < L) { st.sum += x; return NaN; }
    if (st.count === L) { st.sum += x; st.prev = st.sum / L; return st.prev; }
    st.prev = st.alpha * x + (1 - st.alpha) * st.prev;
    return st.prev;
  }
  function __taStdev(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 20));
    const st = __st(id, () => ({ buf: [] }));
    if (__valid(val)) st.buf.push(Number(val));
    if (st.buf.length > L) st.buf.shift();
    if (st.buf.length < L) return NaN;
    let sum = 0; for (let k = 0; k < L; k++) sum += st.buf[k];
    const mean = sum / L;
    let v = 0; for (let k = 0; k < L; k++) { const d = st.buf[k] - mean; v += d * d; }
    return Math.sqrt(v / L);
  }
  function __taRsi(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ prev: null, count: 0, gSum: 0, lSum: 0, avgG: 0, avgL: 0, last: NaN }));
    if (!__valid(val)) return st.last;
    const x = Number(val);
    if (st.prev === null) { st.prev = x; return NaN; }
    const diff = x - st.prev; st.prev = x;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    st.count++;
    if (st.count < L) { st.gSum += gain; st.lSum += loss; return NaN; }
    if (st.count === L) {
      st.avgG = (st.gSum + gain) / L;
      st.avgL = (st.lSum + loss) / L;
    } else {
      st.avgG = (st.avgG * (L - 1) + gain) / L;
      st.avgL = (st.avgL * (L - 1) + loss) / L;
    }
    st.last = st.avgL === 0 ? 100 : 100 - 100 / (1 + st.avgG / st.avgL);
    return st.last;
  }
  function __taAtr(id, len, i) {
    return __taRma(id, __tr(i), len);
  }
  function __taMacd(id, val, fast, slow, sig) {
    const f = __taEma(id + '_f', val, fast);
    const s = __taEma(id + '_s', val, slow);
    const line = (__valid(f) && __valid(s)) ? (f - s) : NaN;
    const signalLine = __taEma(id + '_sig', line, sig);
    const hist = (__valid(line) && __valid(signalLine)) ? (line - signalLine) : NaN;
    return [line, signalLine, hist];
  }
  function __taBb(id, val, len, mult) {
    const mid = __taSma(id + '_m', val, len);
    const sd = __taStdev(id + '_d', val, len);
    if (!__valid(mid) || !__valid(sd)) return [NaN, NaN, NaN];
    const m = Number(mult) || 2;
    return [mid, mid + m * sd, mid - m * sd];
  }
  function __taSupertrend(id, factor, atrLen, i) {
    const atrVal = __taAtr(id + '_atr', atrLen, i);
    const st = __st(id, () => ({ upper: null, lower: null, dir: 1 }));
    if (!__valid(atrVal)) return [NaN, NaN];
    const mult = Number(factor) || 3;
    const hl2v = (highs[i] + lows[i]) / 2;
    const bu = hl2v + mult * atrVal;
    const bl = hl2v - mult * atrVal;
    if (st.upper === null) {
      st.upper = bu; st.lower = bl;
      st.dir = closes[i] >= hl2v ? -1 : 1; // Pine v5: -1 = up, 1 = down
    } else {
      const pc = closes[i - 1];
      st.upper = (bu < st.upper || pc > st.upper) ? bu : st.upper;
      st.lower = (bl > st.lower || pc < st.lower) ? bl : st.lower;
      if (st.dir === -1) st.dir = closes[i] < st.lower ? 1 : -1;
      else st.dir = closes[i] > st.upper ? -1 : 1;
    }
    return [st.dir === -1 ? st.lower : st.upper, st.dir];
  }
  function __taVwap(id, srcVal, i) {
    const st = __st(id, () => ({ day: '', pv: 0, v: 0 }));
    const day = new Date(Number(__times[i]) * 1000).toISOString().slice(0, 10);
    if (day !== st.day) { st.day = day; st.pv = 0; st.v = 0; }
    const vol = Math.max(0, Number(volumes[i] || 0));
    const px = __valid(srcVal) ? Number(srcVal) : __hlc3(i);
    st.pv += px * vol; st.v += vol;
    return st.v > 0 ? st.pv / st.v : px;
  }
  function __taHighest(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ buf: [] }));
    if (__valid(val)) st.buf.push(Number(val));
    if (st.buf.length > L) st.buf.shift();
    if (st.buf.length < L) return NaN;
    let hi = -Infinity; for (let k = 0; k < L; k++) if (st.buf[k] > hi) hi = st.buf[k];
    return hi;
  }
  function __taLowest(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 14));
    const st = __st(id, () => ({ buf: [] }));
    if (__valid(val)) st.buf.push(Number(val));
    if (st.buf.length > L) st.buf.shift();
    if (st.buf.length < L) return NaN;
    let lo = Infinity; for (let k = 0; k < L; k++) if (st.buf[k] < lo) lo = st.buf[k];
    return lo;
  }
  function __taCrossover(id, a, b) {
    const st = __st(id, () => ({ pa: null, pb: null }));
    const ok = st.pa !== null && st.pb !== null && __valid(a) && __valid(b) && st.pa <= st.pb && Number(a) > Number(b);
    st.pa = __valid(a) ? Number(a) : null;
    st.pb = __valid(b) ? Number(b) : null;
    return ok;
  }
  function __taCrossunder(id, a, b) {
    const st = __st(id, () => ({ pa: null, pb: null }));
    const ok = st.pa !== null && st.pb !== null && __valid(a) && __valid(b) && st.pa >= st.pb && Number(a) < Number(b);
    st.pa = __valid(a) ? Number(a) : null;
    st.pb = __valid(b) ? Number(b) : null;
    return ok;
  }
  function __taCross(id, a, b) {
    const st = __st(id, () => ({ pa: null, pb: null }));
    const ok = st.pa !== null && st.pb !== null && __valid(a) && __valid(b) && ((st.pa <= st.pb && Number(a) > Number(b)) || (st.pa >= st.pb && Number(a) < Number(b)));
    st.pa = __valid(a) ? Number(a) : null;
    st.pb = __valid(b) ? Number(b) : null;
    return ok;
  }
  function __taChange(id, val, len) {
    const L = Math.max(1, Math.trunc(Number(len) || 1));
    const st = __st(id, () => ({ buf: [] }));
    const cur = __valid(val) ? Number(val) : null;
    st.buf.push(cur);
    if (st.buf.length <= L) return NaN;
    const prev = st.buf[st.buf.length - 1 - L];
    if (st.buf.length > L + 2) st.buf.shift();
    return (cur !== null && prev !== null) ? (cur - prev) : NaN;
  }
  function __taStoch(id, src, h, l, len) {
    const hi = __taHighest(id + '_h', h, len);
    const lo = __taLowest(id + '_l', l, len);
    if (!__valid(hi) || !__valid(lo) || !__valid(src)) return NaN;
    return hi - lo > 0 ? ((Number(src) - lo) / (hi - lo)) * 100 : 50;
  }
  function __taDmi(id, diLen, adxLen, i) {
    const st = __st(id, () => ({ ph: null, pl: null }));
    let dp = 0, dm = 0;
    if (st.ph !== null) {
      const up = highs[i] - st.ph;
      const dn = st.pl - lows[i];
      dp = (up > dn && up > 0) ? up : 0;
      dm = (dn > up && dn > 0) ? dn : 0;
    }
    st.ph = highs[i]; st.pl = lows[i];
    const trS = __taRma(id + '_tr', __tr(i), diLen);
    const pS = __taRma(id + '_p', dp, diLen);
    const mS = __taRma(id + '_m', dm, diLen);
    if (!__valid(trS) || trS <= 0 || !__valid(pS) || !__valid(mS)) return [NaN, NaN, NaN];
    const pdi = (pS / trS) * 100;
    const mdi = (mS / trS) * 100;
    const sum = pdi + mdi;
    const dx = sum > 0 ? (Math.abs(pdi - mdi) / sum) * 100 : 0;
    const adxVal = __taRma(id + '_adx', dx, adxLen);
    return [pdi, mdi, adxVal];
  }
  function __taCum(id, val) {
    const st = __st(id, () => ({ sum: 0 }));
    if (__valid(val)) st.sum += Number(val);
    return st.sum;
  }
  function __taValuewhen(id, cond, src, occ) {
    const st = __st(id, () => ({ hits: [] }));
    if (cond && __valid(src)) { st.hits.unshift(Number(src)); if (st.hits.length > 32) st.hits.pop(); }
    const idx = Math.max(0, Math.trunc(Number(occ) || 0));
    return idx < st.hits.length ? st.hits[idx] : NaN;
  }
  function __taBarssince(id, cond) {
    const st = __st(id, () => ({ bars: null }));
    if (cond) { st.bars = 0; }
    else if (st.bars !== null) { st.bars++; }
    return st.bars === null ? NaN : st.bars;
  }
  function __fixnan(id, val) {
    const st = __st(id, () => ({ last: NaN }));
    if (__valid(val)) st.last = Number(val);
    return st.last;
  }
  function __recordPlot(pid, label, color, val, i) {
    if (!__plots[pid]) __plots[pid] = { label, color, values: new Array(__n).fill(null) };
    __plots[pid].values[i] = __valid(val) ? Number(val) : null;
  }
  function __recordAlert(title, msg, i) {
    __alertCount++;
    if (i === __n - 1) log('ALERT FIRED [' + title + ']: ' + msg);
  }
  function __entry(id, dir, comment, i) {
    const side = String(dir || '').toLowerCase() === 'short' ? 'short' : 'long';
    signal(i, side, String(comment || id || 'Pine Entry'));
    __posSide = side === 'long' ? 1 : -1;
    __posSize = __posSide;
    __posEntryId = String(id || '');
    __posEntry = closes[i];
    __posStop = null;
    __posLimit = null;
    __signalCount++;
  }
  function __close(id, comment, i) {
    if (__posSide === 0) return;
    if (id && __posEntryId && String(id) !== __posEntryId) return;
    signal(i, 'close', String(comment || 'Pine Exit'));
    __posSide = 0; __posSize = 0; __posEntryId = ''; __posEntry = null; __posStop = null; __posLimit = null;
    __signalCount++;
  }
  function __setExit(fromId, stopPx, limitPx) {
    if (__posSide === 0) return;
    if (fromId && __posEntryId && String(fromId) !== __posEntryId) return;
    if (__valid(stopPx)) __posStop = Number(stopPx);
    if (__valid(limitPx)) __posLimit = Number(limitPx);
  }

${funcLines.join('\n')}

  for (let __i = 0; __i < __n; __i++) {
    __barTime = __times[__i];
    if (__posSide !== 0) {
      if (__posSide === 1) {
        if (__posStop !== null && lows[__i] <= __posStop) {
          __close('', 'Pine Stop Loss', __i);
        } else if (__posLimit !== null && highs[__i] >= __posLimit) {
          __close('', 'Pine Take Profit', __i);
        }
      } else {
        if (__posStop !== null && highs[__i] >= __posStop) {
          __close('', 'Pine Stop Loss', __i);
        } else if (__posLimit !== null && lows[__i] <= __posLimit) {
          __close('', 'Pine Take Profit', __i);
        }
      }
    }
${carryForwardLines}
${bodyLines.join('\n')}
  }

  const __plotKeys = Object.keys(__plots).slice(0, 6);
  for (let __k = 0; __k < __plotKeys.length; __k++) {
    const __p = __plots[__plotKeys[__k]];
    plot(__p.label, __p.values, __p.color);
  }
  log('Pine v${meta.version} "${meta.title.replace(/'/g, '')}" evaluated ' + __n + ' bars • ' + __signalCount + ' strategy action(s)' + (__alertCount ? ' • ' + __alertCount + ' alertcondition hit(s)' : ''));
})();
`;

  return {
    meta,
    params: mergedParams,
    compiledJs,
    warnings: [...new Set(warnings)],
  };
}

/**
 * Generates a ready-to-paste TradingView Alert JSON message and Pine Script v5 webhook helper snippet.
 */
export function buildTradingViewWebhookSnippet({ webhookUrl = '', secret = 'YOUR_WEBHOOK_SECRET', symbol = 'BTCUSD', strategyName = 'Delta Pine Strategy' }) {
  const payload = {
    secret,
    action: '{{strategy.order.action}}',
    symbol: symbol || '{{ticker}}',
    price: '{{strategy.order.price}}',
    comment: '{{strategy.order.comment}}',
    strategy: strategyName,
    bar_time: '{{timenow}}',
  };
  const manualBuyPayload = {
    secret,
    action: 'buy',
    symbol: symbol || '{{ticker}}',
    price: '{{close}}',
    comment: `${strategyName} Long`,
    bar_time: '{{timenow}}',
  };
  const manualSellPayload = {
    secret,
    action: 'sell',
    symbol: symbol || '{{ticker}}',
    price: '{{close}}',
    comment: `${strategyName} Short`,
    bar_time: '{{timenow}}',
  };
  const manualClosePayload = {
    secret,
    action: 'close',
    symbol: symbol || '{{ticker}}',
    price: '{{close}}',
    comment: `${strategyName} Exit`,
    bar_time: '{{timenow}}',
  };
  const pineSnippet = `// Paste into your TradingView Pine v5 script to fire DeltaForge webhooks
// Webhook URL in TradingView Alert dialog: ${webhookUrl || 'https://deltaforge-algo.cloud.run/api/webhooks/tradingview/<YOUR_ID>'}
whSecret = "${secret}"
if longCond
    strategy.entry("Long", strategy.long, alert_message='{"secret":"' + whSecret + '","action":"buy","symbol":"${symbol}","price":"' + str.tostring(close) + '","comment":"Long Entry"}')
if shortCond
    strategy.entry("Short", strategy.short, alert_message='{"secret":"' + whSecret + '","action":"sell","symbol":"${symbol}","price":"' + str.tostring(close) + '","comment":"Short Entry"}')`;

  return {
    webhookUrl,
    strategyAlertMessage: JSON.stringify(payload, null, 2),
    buyAlertMessage: JSON.stringify(manualBuyPayload, null, 2),
    sellAlertMessage: JSON.stringify(manualSellPayload, null, 2),
    closeAlertMessage: JSON.stringify(manualClosePayload, null, 2),
    pineSnippet,
  };
}
