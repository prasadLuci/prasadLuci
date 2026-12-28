import { RESOLUTION_SECONDS } from './deltaClient.js';

/**
 * Deterministic fallback market catalog and synthetic OHLCV generator used ONLY when
 * Delta Exchange public endpoints cannot be reached from the current network.
 * Always surfaced to the UI with `source: 'simulated_offline'`.
 */
export const FALLBACK_PRODUCTS = [
  { id: 27, symbol: 'BTCUSD', description: 'Bitcoin Perpetual', contract_type: 'perpetual_futures', contract_value: '0.001', tick_size: '0.5', underlying_asset: { symbol: 'BTC' }, quoting_asset: { symbol: 'USD' }, default_leverage: '100', spot_price: 94250 },
  { id: 3136, symbol: 'ETHUSD', description: 'Ethereum Perpetual', contract_type: 'perpetual_futures', contract_value: '0.01', tick_size: '0.05', underlying_asset: { symbol: 'ETH' }, quoting_asset: { symbol: 'USD' }, default_leverage: '100', spot_price: 3380 },
  { id: 14969, symbol: 'SOLUSD', description: 'Solana Perpetual', contract_type: 'perpetual_futures', contract_value: '1', tick_size: '0.01', underlying_asset: { symbol: 'SOL' }, quoting_asset: { symbol: 'USD' }, default_leverage: '50', spot_price: 196.4 },
  { id: 17120, symbol: 'XRPUSD', description: 'XRP Perpetual', contract_type: 'perpetual_futures', contract_value: '10', tick_size: '0.0001', underlying_asset: { symbol: 'XRP' }, quoting_asset: { symbol: 'USD' }, default_leverage: '50', spot_price: 2.41 },
  { id: 18540, symbol: 'BNBUSD', description: 'BNB Perpetual', contract_type: 'perpetual_futures', contract_value: '0.1', tick_size: '0.05', underlying_asset: { symbol: 'BNB' }, quoting_asset: { symbol: 'USD' }, default_leverage: '50', spot_price: 688.5 },
  { id: 19220, symbol: 'DOGEUSD', description: 'Dogecoin Perpetual', contract_type: 'perpetual_futures', contract_value: '100', tick_size: '0.00001', underlying_asset: { symbol: 'DOGE' }, quoting_asset: { symbol: 'USD' }, default_leverage: '25', spot_price: 0.342 },
  { id: 21040, symbol: 'AVAXUSD', description: 'Avalanche Perpetual', contract_type: 'perpetual_futures', contract_value: '1', tick_size: '0.005', underlying_asset: { symbol: 'AVAX' }, quoting_asset: { symbol: 'USD' }, default_leverage: '25', spot_price: 41.2 },
  { id: 22410, symbol: 'ADAUSD', description: 'Cardano Perpetual', contract_type: 'perpetual_futures', contract_value: '10', tick_size: '0.0001', underlying_asset: { symbol: 'ADA' }, quoting_asset: { symbol: 'USD' }, default_leverage: '25', spot_price: 0.945 },
];

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) >>> 0;
}

function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateFallbackTickers() {
  const bucket = Math.floor(Date.now() / 5000);
  return FALLBACK_PRODUCTS.map((p) => {
    const rand = mulberry32(hashSeed(`${p.symbol}-${bucket}`));
    const drift = (rand() - 0.5) * 0.004;
    const close = p.spot_price * (1 + drift);
    const open = p.spot_price * (1 - ((hashSeed(p.symbol) % 7) - 3) * 0.008);
    return {
      symbol: p.symbol,
      product_id: p.id,
      contract_type: p.contract_type,
      close: Number(close.toFixed(p.spot_price < 1 ? 5 : p.spot_price < 50 ? 3 : 2)),
      mark_price: Number((close * (1 + (rand() - 0.5) * 0.0005)).toFixed(p.spot_price < 1 ? 5 : 2)),
      spot_price: p.spot_price,
      open: Number(open.toFixed(2)),
      high: Number((Math.max(close, open) * 1.018).toFixed(2)),
      low: Number((Math.min(close, open) * 0.982).toFixed(2)),
      volume: Math.round(12000 + rand() * 85000),
      turnover_usd: Math.round(4500000 + rand() * 32000000),
      funding_rate: Number(((rand() - 0.48) * 0.0004).toFixed(6)),
      oi_value_usd: Math.round(8000000 + rand() * 45000000),
      quotes: {
        best_bid: Number((close * 0.9997).toFixed(p.spot_price < 1 ? 5 : 2)),
        best_ask: Number((close * 1.0003).toFixed(p.spot_price < 1 ? 5 : 2)),
      },
      change_24h_pct: Number((((close - open) / open) * 100).toFixed(2)),
      contract_value: p.contract_value,
      tick_size: p.tick_size,
      description: p.description,
    };
  });
}

export function generateFallbackCandles({ symbol = 'BTCUSD', resolution = '15m', limit = 200 } = {}) {
  const product = FALLBACK_PRODUCTS.find((p) => p.symbol === symbol) || FALLBACK_PRODUCTS[0];
  const step = RESOLUTION_SECONDS[resolution] || 900;
  const count = Math.max(40, Math.min(500, limit));
  const nowBucket = Math.floor(Date.now() / 1000 / step) * step;
  const rand = mulberry32(hashSeed(`${symbol}-${resolution}-series`));

  const candles = [];
  let price = product.spot_price * 0.93;
  const volScale = 0.0038 * Math.sqrt(step / 900);
  const precision = product.spot_price < 1 ? 5 : product.spot_price < 50 ? 3 : 2;

  for (let i = count - 1; i >= 0; i--) {
    const t = nowBucket - i * step;
    const regimeWave = Math.sin((count - i) / 14) * volScale * 0.55;
    const shock = (rand() - 0.49) * volScale * 2.2;
    const open = price;
    const close = Math.max(product.spot_price * 0.5, open * (1 + regimeWave + shock));
    const spread = Math.abs(close - open) + open * volScale * (0.4 + rand() * 0.9);
    const high = Math.max(open, close) + spread * rand() * 0.55;
    const low = Math.min(open, close) - spread * rand() * 0.55;
    const volume = Math.round((80 + rand() * 420) * (1 + Math.abs(close - open) / (open * volScale + 1e-6) * 0.4));

    candles.push({
      time: t,
      open: Number(open.toFixed(precision)),
      high: Number(high.toFixed(precision)),
      low: Number(low.toFixed(precision)),
      close: Number(close.toFixed(precision)),
      volume,
    });
    price = close;
  }

  return candles;
}

export function generateFallbackOrderbook(symbol = 'BTCUSD', depth = 12) {
  const ticker = generateFallbackTickers().find((t) => t.symbol === symbol) || generateFallbackTickers()[0];
  const mid = ticker.close;
  const rand = mulberry32(hashSeed(`${symbol}-book-${Math.floor(Date.now() / 3000)}`));
  const precision = mid < 1 ? 5 : mid < 50 ? 3 : 2;
  const stepPct = mid > 10000 ? 0.00018 : 0.00035;

  const buy = [];
  const sell = [];
  for (let i = 1; i <= depth; i++) {
    const bp = mid * (1 - i * stepPct);
    const ap = mid * (1 + i * stepPct);
    buy.push({ price: Number(bp.toFixed(precision)), size: Math.round(5 + rand() * 140) });
    sell.push({ price: Number(ap.toFixed(precision)), size: Math.round(5 + rand() * 140) });
  }
  return { symbol, buy, sell, mark_price: mid };
}
