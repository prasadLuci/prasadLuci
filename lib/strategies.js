import { ema, rsi, macd, bollingerBands, supertrend, atr } from './indicators.js';

export const STRATEGY_CATALOG = [
  {
    id: 'ema_cross',
    name: 'EMA Crossover Momentum',
    category: 'Trend Following',
    summary: 'Enters when the fast EMA crosses the slow EMA, optionally filtered by Wilder RSI to avoid exhausted breakouts.',
    defaultTimeframe: '15m',
    params: [
      { key: 'fastPeriod', label: 'Fast EMA', type: 'number', default: 9, min: 3, max: 60, step: 1 },
      { key: 'slowPeriod', label: 'Slow EMA', type: 'number', default: 21, min: 8, max: 200, step: 1 },
      { key: 'rsiFilter', label: 'RSI Filter (0=off)', type: 'number', default: 50, min: 0, max: 70, step: 1 },
      { key: 'stopLossPct', label: 'Stop Loss %', type: 'number', default: 1.5, min: 0.2, max: 20, step: 0.1 },
      { key: 'takeProfitPct', label: 'Take Profit %', type: 'number', default: 3.0, min: 0.4, max: 50, step: 0.1 },
    ],
  },
  {
    id: 'supertrend_trend',
    name: 'SuperTrend + EMA Bias',
    category: 'Volatility Trend',
    summary: 'Follows ATR-based SuperTrend flips aligned with a higher-period EMA directional filter.',
    defaultTimeframe: '15m',
    params: [
      { key: 'atrPeriod', label: 'ATR Period', type: 'number', default: 10, min: 5, max: 30, step: 1 },
      { key: 'multiplier', label: 'ATR Multiplier', type: 'number', default: 3.0, min: 1.0, max: 6.0, step: 0.2 },
      { key: 'biasEma', label: 'Trend Filter EMA', type: 'number', default: 50, min: 0, max: 200, step: 5 },
      { key: 'stopLossPct', label: 'Stop Loss %', type: 'number', default: 2.0, min: 0.3, max: 20, step: 0.1 },
      { key: 'takeProfitPct', label: 'Take Profit %', type: 'number', default: 4.5, min: 0.5, max: 50, step: 0.1 },
    ],
  },
  {
    id: 'rsi_reversion',
    name: 'RSI Mean Reversion',
    category: 'Mean Reversion',
    summary: 'Buys rebound exits from oversold RSI zones and shorts rejections from overbought zones.',
    defaultTimeframe: '5m',
    params: [
      { key: 'rsiPeriod', label: 'RSI Period', type: 'number', default: 14, min: 4, max: 35, step: 1 },
      { key: 'oversold', label: 'Oversold Level', type: 'number', default: 30, min: 10, max: 45, step: 1 },
      { key: 'overbought', label: 'Overbought Level', type: 'number', default: 70, min: 55, max: 90, step: 1 },
      { key: 'stopLossPct', label: 'Stop Loss %', type: 'number', default: 1.2, min: 0.2, max: 15, step: 0.1 },
      { key: 'takeProfitPct', label: 'Take Profit %', type: 'number', default: 2.2, min: 0.3, max: 30, step: 0.1 },
    ],
  },
  {
    id: 'bollinger_breakout',
    name: 'Bollinger Squeeze Breakout',
    category: 'Breakout',
    summary: 'Captures expansion moves when price closes outside Bollinger Bands following low volatility compression.',
    defaultTimeframe: '1h',
    params: [
      { key: 'bbPeriod', label: 'Band Period', type: 'number', default: 20, min: 8, max: 60, step: 1 },
      { key: 'stdMult', label: 'Std Deviation', type: 'number', default: 2.0, min: 1.0, max: 3.5, step: 0.1 },
      { key: 'maxBandwidthPct', label: 'Max Squeeze BW %', type: 'number', default: 8.0, min: 1.0, max: 30.0, step: 0.5 },
      { key: 'stopLossPct', label: 'Stop Loss %', type: 'number', default: 1.8, min: 0.3, max: 20, step: 0.1 },
      { key: 'takeProfitPct', label: 'Take Profit %', type: 'number', default: 4.0, min: 0.5, max: 50, step: 0.1 },
    ],
  },
  {
    id: 'macd_momentum',
    name: 'MACD Signal Divergence',
    category: 'Momentum',
    summary: 'Executes MACD/Signal crossovers confirmed by an optional trend EMA slope filter.',
    defaultTimeframe: '30m',
    params: [
      { key: 'fastPeriod', label: 'MACD Fast', type: 'number', default: 12, min: 5, max: 30, step: 1 },
      { key: 'slowPeriod', label: 'MACD Slow', type: 'number', default: 26, min: 12, max: 60, step: 1 },
      { key: 'signalPeriod', label: 'Signal Period', type: 'number', default: 9, min: 3, max: 20, step: 1 },
      { key: 'stopLossPct', label: 'Stop Loss %', type: 'number', default: 1.6, min: 0.3, max: 20, step: 0.1 },
      { key: 'takeProfitPct', label: 'Take Profit %', type: 'number', default: 3.5, min: 0.5, max: 50, step: 0.1 },
    ],
  },
  {
    id: 'grid_trading',
    name: 'Adaptive Range Grid',
    category: 'Market Making',
    summary: 'Buys lower grid steps and takes profit at upper grid steps within a user-defined percentage band around the anchor.',
    defaultTimeframe: '5m',
    params: [
      { key: 'lookback', label: 'Anchor SMA Bars', type: 'number', default: 30, min: 10, max: 120, step: 5 },
      { key: 'rangePct', label: 'Band Half-Width %', type: 'number', default: 3.5, min: 0.5, max: 20, step: 0.25 },
      { key: 'gridLevels', label: 'Grid Steps', type: 'number', default: 5, min: 2, max: 12, step: 1 },
      { key: 'stopLossPct', label: 'Stop Loss %', type: 'number', default: 4.5, min: 0.5, max: 25, step: 0.25 },
      { key: 'takeProfitPct', label: 'Take Profit %', type: 'number', default: 1.8, min: 0.3, max: 20, step: 0.1 },
    ],
  },
];

export function getStrategyMeta(strategyType) {
  return STRATEGY_CATALOG.find((s) => s.id === strategyType) || STRATEGY_CATALOG[0];
}

export function normalizeStrategyParams(strategyType, inputParams = {}) {
  const meta = getStrategyMeta(strategyType);
  const out = {};
  for (const field of meta.params) {
    const raw = inputParams[field.key];
    const num = raw !== undefined && raw !== null && raw !== '' ? Number(raw) : field.default;
    if (!Number.isFinite(num)) {
      out[field.key] = field.default;
    } else {
      out[field.key] = Math.min(field.max, Math.max(field.min, num));
    }
  }
  return out;
}

/**
 * Computes full indicator series and per-bar discrete signals for a strategy over candles.
 * Signal values: 'long', 'short', 'flat', or null (no action).
 */
export function evaluateStrategySeries(strategyType, candles, rawParams = {}) {
  const params = normalizeStrategyParams(strategyType, rawParams);
  const n = candles.length;
  const closes = candles.map((c) => Number(c.close));
  const signals = new Array(n).fill(null);
  const reasons = new Array(n).fill('');
  const overlays = {};

  if (n < 5) {
    return { params, signals, reasons, overlays };
  }

  if (strategyType === 'ema_cross') {
    const fastP = Math.min(params.fastPeriod, Math.max(2, params.slowPeriod - 1));
    const slowP = Math.max(fastP + 1, params.slowPeriod);
    const fastEma = ema(closes, fastP);
    const slowEma = ema(closes, slowP);
    const rsiArr = params.rsiFilter > 0 ? rsi(closes, 14) : null;
    overlays.emaFast = { label: `EMA ${fastP}`, color: '#38bdf8', values: fastEma };
    overlays.emaSlow = { label: `EMA ${slowP}`, color: '#f59e0b', values: slowEma };

    for (let i = 1; i < n; i++) {
      if (fastEma[i - 1] === null || slowEma[i - 1] === null || fastEma[i] === null || slowEma[i] === null) continue;
      const crossedUp = fastEma[i - 1] <= slowEma[i - 1] && fastEma[i] > slowEma[i];
      const crossedDown = fastEma[i - 1] >= slowEma[i - 1] && fastEma[i] < slowEma[i];
      const r = rsiArr ? rsiArr[i] : 50;
      if (crossedUp && (params.rsiFilter === 0 || (r !== null && r >= params.rsiFilter && r < 78))) {
        signals[i] = 'long';
        reasons[i] = `EMA(${fastP}) crossed above EMA(${slowP})${rsiArr ? ` • RSI ${r.toFixed(1)}` : ''}`;
      } else if (crossedDown && (params.rsiFilter === 0 || (r !== null && r <= 100 - params.rsiFilter && r > 22))) {
        signals[i] = 'short';
        reasons[i] = `EMA(${fastP}) crossed below EMA(${slowP})${rsiArr ? ` • RSI ${r.toFixed(1)}` : ''}`;
      }
    }
  } else if (strategyType === 'supertrend_trend') {
    const st = supertrend(candles, params.atrPeriod, params.multiplier);
    const bias = params.biasEma > 0 ? ema(closes, params.biasEma) : null;
    overlays.supertrend = { label: `SuperTrend(${params.atrPeriod},${params.multiplier})`, color: '#10b981', values: st.line };
    if (bias) overlays.biasEma = { label: `EMA ${params.biasEma}`, color: '#f59e0b', values: bias };

    for (let i = 1; i < n; i++) {
      if (!st.direction[i] || !st.direction[i - 1]) continue;
      const flippedLong = st.direction[i - 1] === -1 && st.direction[i] === 1;
      const flippedShort = st.direction[i - 1] === 1 && st.direction[i] === -1;
      const bVal = bias ? bias[i] : null;
      if (flippedLong && (!bias || (bVal !== null && closes[i] >= bVal))) {
        signals[i] = 'long';
        reasons[i] = `SuperTrend flipped bullish${bVal ? ` above EMA(${params.biasEma})` : ''}`;
      } else if (flippedShort && (!bias || (bVal !== null && closes[i] <= bVal))) {
        signals[i] = 'short';
        reasons[i] = `SuperTrend flipped bearish${bVal ? ` below EMA(${params.biasEma})` : ''}`;
      }
    }
  } else if (strategyType === 'rsi_reversion') {
    const r = rsi(closes, params.rsiPeriod);
    const midEma = ema(closes, 20);
    overlays.ema20 = { label: 'EMA 20', color: '#38bdf8', values: midEma };
    for (let i = 1; i < n; i++) {
      if (r[i - 1] === null || r[i] === null) continue;
      if (r[i - 1] < params.oversold && r[i] >= params.oversold) {
        signals[i] = 'long';
        reasons[i] = `RSI(${params.rsiPeriod}) recovered above ${params.oversold} (${r[i].toFixed(1)})`;
      } else if (r[i - 1] > params.overbought && r[i] <= params.overbought) {
        signals[i] = 'short';
        reasons[i] = `RSI(${params.rsiPeriod}) reversed below ${params.overbought} (${r[i].toFixed(1)})`;
      }
    }
  } else if (strategyType === 'bollinger_breakout') {
    const bb = bollingerBands(closes, params.bbPeriod, params.stdMult);
    overlays.bbUpper = { label: 'BB Upper', color: '#38bdf8', values: bb.upper };
    overlays.bbMiddle = { label: 'BB Basis', color: '#94a3b8', values: bb.middle };
    overlays.bbLower = { label: 'BB Lower', color: '#38bdf8', values: bb.lower };

    for (let i = 2; i < n; i++) {
      if (bb.upper[i] === null || bb.bandwidth[i - 1] === null) continue;
      const squeezed = bb.bandwidth[i - 1] <= params.maxBandwidthPct;
      if (squeezed && closes[i - 1] <= bb.upper[i - 1] && closes[i] > bb.upper[i]) {
        signals[i] = 'long';
        reasons[i] = `Upper BB breakout after ${bb.bandwidth[i - 1].toFixed(2)}% squeeze`;
      } else if (squeezed && closes[i - 1] >= bb.lower[i - 1] && closes[i] < bb.lower[i]) {
        signals[i] = 'short';
        reasons[i] = `Lower BB breakdown after ${bb.bandwidth[i - 1].toFixed(2)}% squeeze`;
      }
    }
  } else if (strategyType === 'macd_momentum') {
    const m = macd(closes, params.fastPeriod, params.slowPeriod, params.signalPeriod);
    const trend = ema(closes, 50);
    overlays.ema50 = { label: 'EMA 50', color: '#f59e0b', values: trend };
    for (let i = 1; i < n; i++) {
      if (m.histogram[i - 1] === null || m.histogram[i] === null) continue;
      const bullish = m.histogram[i - 1] <= 0 && m.histogram[i] > 0;
      const bearish = m.histogram[i - 1] >= 0 && m.histogram[i] < 0;
      if (bullish && (trend[i] === null || closes[i] >= trend[i] * 0.995)) {
        signals[i] = 'long';
        reasons[i] = `MACD histogram flipped positive (${m.histogram[i].toFixed(2)})`;
      } else if (bearish && (trend[i] === null || closes[i] <= trend[i] * 1.005)) {
        signals[i] = 'short';
        reasons[i] = `MACD histogram flipped negative (${m.histogram[i].toFixed(2)})`;
      }
    }
  } else if (strategyType === 'grid_trading') {
    const anchor = new Array(n).fill(null);
    const upper = new Array(n).fill(null);
    const lower = new Array(n).fill(null);
    const stepRatio = params.rangePct / 100 / Math.max(1, params.gridLevels);

    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += closes[i];
      if (i >= params.lookback) sum -= closes[i - params.lookback];
      if (i >= params.lookback - 1) {
        anchor[i] = sum / params.lookback;
        upper[i] = anchor[i] * (1 + params.rangePct / 100);
        lower[i] = anchor[i] * (1 - params.rangePct / 100);
      }
    }
    overlays.gridUpper = { label: 'Grid Upper', color: '#ef4444', values: upper };
    overlays.gridAnchor = { label: 'Grid Anchor', color: '#f59e0b', values: anchor };
    overlays.gridLower = { label: 'Grid Lower', color: '#10b981', values: lower };

    for (let i = 1; i < n; i++) {
      if (!anchor[i] || !anchor[i - 1]) continue;
      const devPrev = (closes[i - 1] - anchor[i - 1]) / anchor[i - 1];
      const devCurr = (closes[i] - anchor[i]) / anchor[i];
      const lvlPrev = Math.trunc(devPrev / stepRatio);
      const lvlCurr = Math.trunc(devCurr / stepRatio);
      if (lvlCurr < lvlPrev && Math.abs(lvlCurr) <= params.gridLevels) {
        signals[i] = 'long';
        reasons[i] = `Crossed down into grid level ${lvlCurr} (${(devCurr * 100).toFixed(2)}% vs anchor)`;
      } else if (lvlCurr > lvlPrev && Math.abs(lvlCurr) <= params.gridLevels) {
        signals[i] = 'short';
        reasons[i] = `Crossed up into grid level +${lvlCurr} (${(devCurr * 100).toFixed(2)}% vs anchor)`;
      }
    }
  }

  // Attach ATR series silently for risk reference on the latest bar
  const atrSeries = atr(candles, 14);
  return {
    params,
    signals,
    reasons,
    overlays,
    latestAtr: atrSeries[n - 1] || null,
  };
}
