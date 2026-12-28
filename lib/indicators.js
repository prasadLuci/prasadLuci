/**
 * Pure technical indicator library shared by backtesting, screener, built-in strategies,
 * and sandboxed custom-code strategies.
 * All series functions return arrays aligned 1:1 with the input candle/value series (null for warmup bars).
 */

export function sma(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Number(values[i]);
    if (i >= period) sum -= Number(values[i - period]);
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += Number(values[i]);
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < n; i++) {
    prev = Number(values[i]) * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsi(values, period = 14) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = Number(values[i]) - Number(values[i - 1]);
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = Number(values[i]) - Number(values[i - 1]);
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function macd(values, fast = 12, slow = 26, signal = 9) {
  const fastEma = ema(values, fast);
  const slowEma = ema(values, slow);
  const n = values.length;
  const line = new Array(n).fill(null);
  const validValues = [];
  const validIdx = [];

  for (let i = 0; i < n; i++) {
    if (fastEma[i] !== null && slowEma[i] !== null) {
      const val = fastEma[i] - slowEma[i];
      line[i] = val;
      validValues.push(val);
      validIdx.push(i);
    }
  }

  const sigCompact = ema(validValues, signal);
  const signalLine = new Array(n).fill(null);
  const histogram = new Array(n).fill(null);

  for (let j = 0; j < validIdx.length; j++) {
    const idx = validIdx[j];
    if (sigCompact[j] !== null) {
      signalLine[idx] = sigCompact[j];
      histogram[idx] = line[idx] - sigCompact[j];
    }
  }

  return { line, signal: signalLine, histogram };
}

export function bollingerBands(values, period = 20, stdMult = 2) {
  const n = values.length;
  const middle = sma(values, period);
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  const bandwidth = new Array(n).fill(null);

  for (let i = period - 1; i < n; i++) {
    const mean = middle[i];
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = Number(values[j]) - mean;
      variance += d * d;
    }
    const sd = Math.sqrt(variance / period);
    upper[i] = mean + stdMult * sd;
    lower[i] = mean - stdMult * sd;
    bandwidth[i] = mean !== 0 ? ((upper[i] - lower[i]) / mean) * 100 : 0;
  }

  return { upper, middle, lower, bandwidth };
}

export function atr(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;

  const tr = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const h = Number(candles[i].high);
    const l = Number(candles[i].low);
    const pc = Number(candles[i - 1].close);
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  let prev = sum / period;
  out[period] = prev;

  for (let i = period + 1; i < n; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function supertrend(candles, period = 10, multiplier = 3) {
  const n = candles.length;
  const atrArr = atr(candles, period);
  const line = new Array(n).fill(null);
  const direction = new Array(n).fill(0);
  const upperBand = new Array(n).fill(null);
  const lowerBand = new Array(n).fill(null);

  for (let i = period; i < n; i++) {
    const hl2 = (Number(candles[i].high) + Number(candles[i].low)) / 2;
    const basicUpper = hl2 + multiplier * atrArr[i];
    const basicLower = hl2 - multiplier * atrArr[i];

    if (i === period) {
      upperBand[i] = basicUpper;
      lowerBand[i] = basicLower;
      direction[i] = Number(candles[i].close) >= hl2 ? 1 : -1;
      line[i] = direction[i] === 1 ? lowerBand[i] : upperBand[i];
      continue;
    }

    const prevClose = Number(candles[i - 1].close);
    upperBand[i] = basicUpper < upperBand[i - 1] || prevClose > upperBand[i - 1] ? basicUpper : upperBand[i - 1];
    lowerBand[i] = basicLower > lowerBand[i - 1] || prevClose < lowerBand[i - 1] ? basicLower : lowerBand[i - 1];

    const close = Number(candles[i].close);
    if (direction[i - 1] === 1) {
      direction[i] = close < lowerBand[i] ? -1 : 1;
    } else {
      direction[i] = close > upperBand[i] ? 1 : -1;
    }
    line[i] = direction[i] === 1 ? lowerBand[i] : upperBand[i];
  }

  return { line, direction, upperBand, lowerBand };
}

export function vwap(candles) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  let cumPV = 0;
  let cumV = 0;
  let prevDay = '';
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const day = new Date(Number(c.time) * 1000).toISOString().slice(0, 10);
    if (day !== prevDay) {
      cumPV = 0;
      cumV = 0;
      prevDay = day;
    }
    const typical = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
    const vol = Math.max(0, Number(c.volume || 0));
    cumPV += typical * vol;
    cumV += vol;
    out[i] = cumV > 0 ? cumPV / cumV : typical;
  }
  return out;
}

export function donchian(candles, period = 20) {
  const n = candles.length;
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  const middle = new Array(n).fill(null);
  if (period <= 0 || n < period) return { upper, lower, middle };

  for (let i = period - 1; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (Number(candles[j].high) > hi) hi = Number(candles[j].high);
      if (Number(candles[j].low) < lo) lo = Number(candles[j].low);
    }
    upper[i] = hi;
    lower[i] = lo;
    middle[i] = (hi + lo) / 2;
  }
  return { upper, lower, middle };
}

export function adx(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  const plusDi = new Array(n).fill(null);
  const minusDi = new Array(n).fill(null);
  if (n < period * 2) return { adx: out, plusDi, minusDi };

  const tr = new Array(n).fill(0);
  const dmPlus = new Array(n).fill(0);
  const dmMinus = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const h = Number(candles[i].high);
    const l = Number(candles[i].low);
    const ph = Number(candles[i - 1].high);
    const pl = Number(candles[i - 1].low);
    const pc = Number(candles[i - 1].close);
    const upMove = h - ph;
    const downMove = pl - l;
    dmPlus[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    dmMinus[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  let trS = 0;
  let pS = 0;
  let mS = 0;
  for (let i = 1; i <= period; i++) {
    trS += tr[i];
    pS += dmPlus[i];
    mS += dmMinus[i];
  }

  const dx = new Array(n).fill(null);
  for (let i = period; i < n; i++) {
    if (i > period) {
      trS = trS - trS / period + tr[i];
      pS = pS - pS / period + dmPlus[i];
      mS = mS - mS / period + dmMinus[i];
    }
    const pdi = trS > 0 ? (pS / trS) * 100 : 0;
    const mdi = trS > 0 ? (mS / trS) * 100 : 0;
    plusDi[i] = pdi;
    minusDi[i] = mdi;
    const sum = pdi + mdi;
    dx[i] = sum > 0 ? (Math.abs(pdi - mdi) / sum) * 100 : 0;
  }

  let dxSum = 0;
  for (let i = period; i < period * 2; i++) dxSum += dx[i] || 0;
  let prevAdx = dxSum / period;
  out[period * 2 - 1] = prevAdx;
  for (let i = period * 2; i < n; i++) {
    prevAdx = (prevAdx * (period - 1) + (dx[i] || 0)) / period;
    out[i] = prevAdx;
  }
  return { adx: out, plusDi, minusDi };
}

export function stochastic(candles, kPeriod = 14, dPeriod = 3) {
  const n = candles.length;
  const k = new Array(n).fill(null);
  for (let i = kPeriod - 1; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (Number(candles[j].high) > hi) hi = Number(candles[j].high);
      if (Number(candles[j].low) < lo) lo = Number(candles[j].low);
    }
    k[i] = hi - lo > 0 ? ((Number(candles[i].close) - lo) / (hi - lo)) * 100 : 50;
  }
  const d = new Array(n).fill(null);
  const validVals = [];
  const validIdx = [];
  for (let i = 0; i < n; i++) {
    if (k[i] !== null) {
      validVals.push(k[i]);
      validIdx.push(i);
    }
  }
  const dCompact = sma(validVals, dPeriod);
  for (let j = 0; j < validIdx.length; j++) {
    if (dCompact[j] !== null) d[validIdx[j]] = dCompact[j];
  }
  return { k, d };
}

export function crossAbove(seriesA, seriesB, i) {
  if (i <= 0 || !seriesA) return false;
  const aPrev = seriesA[i - 1];
  const aCurr = seriesA[i];
  const bPrev = Array.isArray(seriesB) ? seriesB[i - 1] : Number(seriesB);
  const bCurr = Array.isArray(seriesB) ? seriesB[i] : Number(seriesB);
  if (aPrev === null || aCurr === null || bPrev === null || bCurr === null) return false;
  return aPrev <= bPrev && aCurr > bCurr;
}

export function crossBelow(seriesA, seriesB, i) {
  if (i <= 0 || !seriesA) return false;
  const aPrev = seriesA[i - 1];
  const aCurr = seriesA[i];
  const bPrev = Array.isArray(seriesB) ? seriesB[i - 1] : Number(seriesB);
  const bCurr = Array.isArray(seriesB) ? seriesB[i] : Number(seriesB);
  if (aPrev === null || aCurr === null || bPrev === null || bCurr === null) return false;
  return aPrev >= bPrev && aCurr < bCurr;
}
