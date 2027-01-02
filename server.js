import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp as initAdminApp, getApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue } from 'firebase-admin/firestore';

import {
  DELTA_ENVIRONMENTS,
  RESOLUTION_SECONDS,
  DeltaClient,
  DeltaApiError,
  getEnvironment,
} from './lib/deltaClient.js';
import { STRATEGY_CATALOG, evaluateStrategySeries, getStrategyMeta, normalizeStrategyParams } from './lib/strategies.js';
import { runBacktest } from './lib/backtester.js';
import { evaluateRiskGate, DEFAULT_RISK_LIMITS } from './lib/riskEngine.js';
import { encryptSecret, decryptSecret, maskApiKey, getVaultPersistenceMode } from './lib/cryptoVault.js';
import { createInitialPaperAccount, applyPaperOrder, enrichPaperPositions, normalizeDailyPnl } from './lib/paperBroker.js';
import { FALLBACK_PRODUCTS, generateFallbackTickers, generateFallbackCandles, generateFallbackOrderbook } from './lib/marketFallback.js';
import { ema, rsi, atr } from './lib/indicators.js';
import {
  CUSTOM_CODE_TEMPLATES,
  runCustomStrategyCode,
  validateCustomCode,
  sanitizeCustomParams,
} from './lib/customStrategyRunner.js';
import {
  PINE_TEMPLATES,
  extractPineMetadata,
} from './lib/pineScript.js';
import {
  MAX_WEBHOOKS_PER_USER,
  generateWebhookId,
  generateWebhookSecret,
  hashWebhookSecret,
  verifyWebhookSecret,
  getSecretHint,
  normalizeWebhookSymbol,
  parseWebhookPayload,
  buildPublicWebhookUrl,
} from './lib/webhooks.js';
import {
  MAX_DELTA_WEBHOOKS_PER_USER,
  getDefaultDeltaTemplate,
  validateDeltaWebhookUrl,
  maskDeltaWebhookUrl,
  extractStrategyIdHint,
  validateDeltaTemplate,
  renderDeltaWebhookPayload,
  redactOutboundPayload,
  sendDeltaWebhookSignal,
} from './lib/deltaWebhookBridge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase config if provisioned
let firebaseConfig = null;
const configPath = path.join(__dirname, 'firebase-applet-config.json');
if (fs.existsSync(configPath)) {
  try {
    firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    console.warn('Could not parse firebase-applet-config.json:', err.message);
  }
}

let adminAuth = null;
let adminDb = null;
if (firebaseConfig?.projectId && firebaseConfig?.firestoreDatabaseId) {
  try {
    const adminApp = getApps().length
      ? getApps()[0]
      : initAdminApp({ projectId: firebaseConfig.projectId });
    adminAuth = getAdminAuth(adminApp);
    adminDb = getAdminFirestore(adminApp, firebaseConfig.firestoreDatabaseId);
  } catch (err) {
    console.warn('Firebase Admin initialization warning:', err.message);
  }
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '128kb' }));

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://apis.google.com https://accounts.google.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: https://*.googleusercontent.com",
      "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://www.googleapis.com https://apis.google.com https://accounts.google.com",
      "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://apis.google.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'self'",
    ].join('; ')
  );
  next();
});

// Single-replica invariant (--max=1 on Cloud Run): all in-memory locks, vault epochs, caches, rate buckets,
// bot cooldowns, backoff timers, and runnerBusy assume a single Node.js process.
// Bounded in-memory encrypted API key vault cache keyed by `${ownerId}:${env}` (configure VAULT_ENCRYPTION_KEY 32+ chars for persistence)
const MAX_VAULT_ENTRIES = 2000;
const memoryKeyVault = new Map();
function setVaultEntry(key, val) {
  if (memoryKeyVault.has(key)) memoryKeyVault.delete(key);
  memoryKeyVault.set(key, val);
  while (memoryKeyVault.size > MAX_VAULT_ENTRIES) {
    memoryKeyVault.delete(memoryKeyVault.keys().next().value);
  }
}

// Single-operator optional env credentials (strictly gated by DELTA_OPERATOR_UID or verified DELTA_OPERATOR_EMAIL)
const ENV_OPERATOR_KEY = process.env.DELTA_API_KEY || '';
const ENV_OPERATOR_SECRET = process.env.DELTA_API_SECRET || '';
const ENV_OPERATOR_ENV = process.env.DELTA_ENV || 'india_prod';
const ENV_OPERATOR_UID = process.env.DELTA_OPERATOR_UID || '';
const ENV_OPERATOR_EMAIL = (process.env.DELTA_OPERATOR_EMAIL || '').trim().toLowerCase();

// Bounded market data short-lived TTL cache
const MAX_CACHE_ENTRIES = 250;
const cache = new Map();
function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}
function setCached(key, value, ttlMs) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (cache.size > MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) {
      if (v.expiresAt < now) cache.delete(k);
    }
    while (cache.size > MAX_CACHE_ENTRIES) {
      cache.delete(cache.keys().next().value);
    }
  }
}

// Active automated bots last-order timestamps for cooldown enforcement
const MAX_BOT_COOLDOWN_ENTRIES = 2000;
const lastBotOrderMs = new Map();
function setLastBotOrderMs(key, ts) {
  lastBotOrderMs.delete(key);
  lastBotOrderMs.set(key, ts);
  if (lastBotOrderMs.size > MAX_BOT_COOLDOWN_ENTRIES) {
    lastBotOrderMs.delete(lastBotOrderMs.keys().next().value);
  }
}

// Per-owner async lock serializing live/paper trade order checks & placements
const orderLocks = new Map();
async function withUserOrderLock(ownerId, fn) {
  const prev = orderLocks.get(ownerId) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => next, () => next);
  orderLocks.set(ownerId, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (orderLocks.get(ownerId) === tail) orderLocks.delete(ownerId);
  }
}

// Per-owner async lock and monotonic epoch countering in-flight key connect/test vs delete races
const keyVaultLocks = new Map();
const vaultEpochs = new Map();
let vaultEpochCounter = 0;
let vaultEpochFloor = 0;
function getVaultEpoch(vaultKey) {
  return vaultEpochs.has(vaultKey) ? vaultEpochs.get(vaultKey) : vaultEpochFloor;
}
function bumpVaultEpoch(vaultKey) {
  const next = ++vaultEpochCounter;
  vaultEpochs.delete(vaultKey);
  vaultEpochs.set(vaultKey, next);
  if (vaultEpochs.size > 2000) {
    const oldest = vaultEpochs.entries().next().value;
    if (oldest) {
      vaultEpochFloor = Math.max(vaultEpochFloor, oldest[1]);
      vaultEpochs.delete(oldest[0]);
    }
  }
  return next;
}
async function withKeyVaultLock(ownerId, fn) {
  const prev = keyVaultLocks.get(ownerId) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => next, () => next);
  keyVaultLocks.set(ownerId, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (keyVaultLocks.get(ownerId) === tail) keyVaultLocks.delete(ownerId);
  }
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function parseOptionalPositivePrice(raw, label) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    throw new Error(`${label} must be a positive number.`);
  }
  if (typeof raw === 'string' && !raw.trim()) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) {
    throw new Error(`${label} must be a positive number (<= 1,000,000,000).`);
  }
  return n;
}

function makeValidationError(msg, statusCode = 400, code = undefined) {
  const e = new Error(msg);
  e.statusCode = statusCode;
  if (code) e.code = code;
  return e;
}

function handleRouteError(res, err, context, extra = {}) {
  if (err?.statusCode) {
    return res.status(err.statusCode).json({ error: err.message, ...(err.code ? { code: err.code } : {}), ...extra });
  }
  if (err instanceof DeltaApiError) {
    return res.status(err.status === 0 ? 502 : 400).json({ error: err.message, code: err.code, hint: err.hint, ...extra });
  }
  return safeServerError(res, err, context);
}

// Separate sliding-window rate limiters so public IP traffic cannot evict authenticated user buckets
const MAX_RATE_BUCKETS = 2000;
const userRateBuckets = new Map();
const publicRateBuckets = new Map();

function applyRateLimit(buckets, bucketKey, maxRequests, windowMs) {
  const now = Date.now();
  const prev = buckets.get(bucketKey) || [];
  const fresh = prev.filter((ts) => now - ts < windowMs);
  if (fresh.length >= maxRequests) {
    buckets.delete(bucketKey);
    buckets.set(bucketKey, fresh);
    return false;
  }
  fresh.push(now);
  buckets.delete(bucketKey);
  buckets.set(bucketKey, fresh);
  if (buckets.size > MAX_RATE_BUCKETS) {
    for (const [k, arr] of buckets) {
      const kept = arr.filter((ts) => now - ts < 60_000);
      if (kept.length === 0) buckets.delete(k);
    }
    while (buckets.size > MAX_RATE_BUCKETS) {
      buckets.delete(buckets.keys().next().value);
    }
  }
  return true;
}

function checkRateLimit(bucketKey, maxRequests = 12, windowMs = 60_000) {
  return applyRateLimit(userRateBuckets, bucketKey, maxRequests, windowMs);
}

function checkPublicRateLimit(bucketKey, maxRequests = 30, windowMs = 60_000) {
  return applyRateLimit(publicRateBuckets, bucketKey, maxRequests, windowMs);
}

function isValidEnv(id) {
  return typeof id === 'string' && Object.hasOwn(DELTA_ENVIRONMENTS, id);
}

function isValidResolution(tf) {
  return typeof tf === 'string' && Object.hasOwn(RESOLUTION_SECONDS, tf);
}

function isValidSymbol(sym) {
  return typeof sym === 'string' && /^[A-Z0-9_-]{1,32}$/.test(sym);
}

function isValidDocId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function isNumLike(v) {
  return (
    (typeof v === 'number' && Number.isFinite(v)) ||
    (typeof v === 'string' && v.trim().length > 0 && Number.isFinite(Number(v)))
  );
}

function parseStrictSymbol(raw, fallback = 'BTCUSD') {
  if (raw === undefined || raw === null) {
    return fallback && isValidSymbol(fallback) ? fallback : null;
  }
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toUpperCase();
  return isValidSymbol(clean) ? clean : null;
}

function parseStrictStrategyType(raw, { allowCustom = false } = {}) {
  if (typeof raw !== 'string') return null;
  if (allowCustom && raw === 'custom_code') return 'custom_code';
  return STRATEGY_CATALOG.some((s) => s.id === raw) ? raw : null;
}

function parseStrictDirection(raw, fallback = 'both') {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') return null;
  return ['long', 'short', 'both'].includes(raw) ? raw : null;
}

function parseBoundedNumber(raw, { label, fallback, min, max, integer = false }) {
  if (raw === undefined || raw === null) return fallback;
  if (!isNumLike(raw)) {
    throw makeValidationError(`${label} must be a valid ${integer ? 'integer' : 'number'} between ${min} and ${max}.`);
  }
  const n = Number(raw);
  if ((integer && !Number.isInteger(n)) || n < min || n > max) {
    throw makeValidationError(`${label} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}.`);
  }
  return n;
}

function parseBacktestOptions(body, { isCustomTest = false, isSweep = false } = {}) {
  const cleanEnv = parseStrictEnv(body.env, 'india_prod');
  if (!cleanEnv) throw makeValidationError('Invalid Delta Exchange environment.');
  const cleanSym = parseStrictSymbol(body.symbol, 'BTCUSD');
  if (!cleanSym) throw makeValidationError('Invalid trading symbol format.');
  const resolution = body.resolution === undefined ? '15m' : body.resolution;
  if (!isValidResolution(resolution)) throw makeValidationError('Invalid candle resolution.');
  const cleanDirection = parseStrictDirection(body.direction, 'both');
  if (!cleanDirection) throw makeValidationError('Direction must be "long", "short", or "both".');
  let cleanStrategyType = 'custom_code';
  if (!isCustomTest) {
    const rawType = body.strategyType === undefined ? 'ema_cross' : body.strategyType;
    cleanStrategyType = parseStrictStrategyType(rawType, { allowCustom: false });
    if (!cleanStrategyType) throw makeValidationError('Invalid strategyType.');
  }
  const rawParams = isSweep ? body.baseParams : body.params;
  if (rawParams !== undefined && !isPlainObject(rawParams)) {
    throw makeValidationError(`${isSweep ? 'baseParams' : 'params'} must be a JSON object.`);
  }
  return {
    env: cleanEnv,
    symbol: cleanSym,
    resolution,
    limit: parseBoundedNumber(body.limit, { label: 'limit', fallback: isCustomTest ? 220 : 260, min: 40, max: 500, integer: true }),
    strategyType: cleanStrategyType,
    direction: cleanDirection,
    params: isPlainObject(rawParams) ? rawParams : {},
    initialCapital: parseBoundedNumber(body.initialCapital, { label: 'initialCapital', fallback: 10000, min: 100, max: 100_000_000 }),
    positionPct: parseBoundedNumber(body.positionPct, { label: 'positionPct', fallback: isCustomTest || isSweep ? 30 : 25, min: 5, max: 100 }),
    leverage: parseBoundedNumber(body.leverage, { label: 'leverage', fallback: 5, min: 1, max: 50 }),
    feeBps: parseBoundedNumber(body.feeBps, { label: 'feeBps', fallback: 5, min: 0, max: 500 }),
    slippageBps: parseBoundedNumber(body.slippageBps, { label: 'slippageBps', fallback: 2, min: 0, max: 500 }),
  };
}

function parseFillTimestampMs(raw) {
  const toMs = (num) => (num > 1e14 ? num / 1000 : num > 1e12 ? num : num * 1000);
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return toMs(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      return toMs(num);
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function safeServerError(res, err, context = 'API error') {
  console.error(`${context}:`, err?.message || err);
  return res.status(500).json({ error: 'Internal server error' });
}

function emptyLiveArmedEnvs() {
  return { india_prod: false, india_testnet: false, global_prod: false };
}

function normalizeLiveArmedEnvs(raw) {
  const base = emptyLiveArmedEnvs();
  if (raw && typeof raw === 'object') {
    for (const envId of Object.keys(base)) {
      base[envId] = Boolean(raw[envId]);
    }
  }
  return base;
}

function isEnvArmed(ctrl, envId) {
  return Boolean(ctrl?.liveArmedEnvs && Object.hasOwn(ctrl.liveArmedEnvs, envId) && ctrl.liveArmedEnvs[envId] === true);
}

function parseStrictEnv(rawEnv, fallback = null) {
  if (rawEnv === undefined || rawEnv === null || rawEnv === '') {
    if (fallback && isValidEnv(fallback)) return fallback;
    return null;
  }
  if (typeof rawEnv !== 'string') return null;
  const s = rawEnv.trim();
  return isValidEnv(s) ? s : null;
}

const MAX_STRATEGIES_PER_USER = 20;
const MAX_CUSTOM_STRATEGIES_PER_USER = 20;
const MAX_BACKTESTS_PER_USER = 50;

// --- Helpers ---

async function fetchPublicProducts(envId = 'india_prod') {
  const key = `products:${envId}`;
  const hit = getCached(key);
  if (hit) return hit;

  try {
    const client = new DeltaClient({ env: envId, timeoutMs: 5500 });
    const raw = await client.getProducts({ states: 'live' });
    const filtered = raw
      .filter((p) => ['perpetual_futures', 'futures', 'spot'].includes(p.contract_type))
      .slice(0, 120)
      .map((p) => ({
        id: Number(p.id),
        symbol: p.symbol,
        description: p.description || p.symbol,
        contract_type: p.contract_type,
        contract_value: String(p.contract_value || '1'),
        tick_size: String(p.tick_size || '0.01'),
        underlying_asset: p.underlying_asset,
        quoting_asset: p.quoting_asset,
        settling_asset: p.settling_asset,
        default_leverage: String(p.default_leverage || '20'),
      }));
    if (filtered.length > 0) {
      const result = { products: filtered, source: 'delta_live', env: envId, fetchedAt: new Date().toISOString() };
      setCached(key, result, 60_000);
      return result;
    }
    throw new Error('Empty product list returned from Delta Exchange.');
  } catch (err) {
    const fallback = {
      products: FALLBACK_PRODUCTS,
      source: 'simulated_offline',
      env: envId,
      fallbackReason: err.message,
      fetchedAt: new Date().toISOString(),
    };
    setCached(key, fallback, 20_000);
    return fallback;
  }
}

async function fetchPublicTickers(envId = 'india_prod') {
  const key = `tickers:${envId}`;
  const hit = getCached(key);
  if (hit) return hit;

  try {
    const client = new DeltaClient({ env: envId, timeoutMs: 5500 });
    const raw = await client.getTickers();
    const mapped = raw
      .filter((t) => t && t.symbol && (t.contract_type === 'perpetual_futures' || t.contract_type === 'spot' || t.contract_type === 'futures'))
      .map((t) => {
        const close = Number(t.close || t.mark_price || t.spot_price || 0);
        const open = Number(t.open || close);
        const changePct = open > 0 ? ((close - open) / open) * 100 : 0;
        return {
          symbol: t.symbol,
          product_id: Number(t.product_id || 0),
          contract_type: t.contract_type || 'perpetual_futures',
          close,
          mark_price: Number(t.mark_price || close),
          spot_price: Number(t.spot_price || close),
          open,
          high: Number(t.high || close),
          low: Number(t.low || close),
          volume: Number(t.volume || 0),
          turnover_usd: Number(t.turnover_usd || t.turnover || 0),
          funding_rate: Number(t.funding_rate || 0),
          oi_value_usd: Number(t.oi_value_usd || t.oi_contracts || 0),
          quotes: t.quotes || { best_bid: close, best_ask: close },
          change_24h_pct: Number(changePct.toFixed(2)),
          contract_value: String(t.contract_value || '1'),
          tick_size: String(t.tick_size || '0.01'),
          description: t.description || t.symbol,
        };
      })
      .sort((a, b) => b.turnover_usd - a.turnover_usd)
      .slice(0, 60);

    if (mapped.length > 0) {
      const result = { tickers: mapped, source: 'delta_live', env: envId, fetchedAt: new Date().toISOString() };
      setCached(key, result, 4_000);
      return result;
    }
    throw new Error('No perpetual/spot tickers returned.');
  } catch (err) {
    const fallback = {
      tickers: generateFallbackTickers(),
      source: 'simulated_offline',
      env: envId,
      fallbackReason: err.message,
      fetchedAt: new Date().toISOString(),
    };
    setCached(key, fallback, 3_500);
    return fallback;
  }
}

async function fetchPublicOrderbook(symbol, envId = 'india_prod', depth = 12) {
  const cleanSym = String(symbol || 'BTCUSD').trim().toUpperCase();
  if (!isValidSymbol(cleanSym)) {
    throw new Error('Invalid trading symbol format.');
  }
  const cleanDepth = Math.max(5, Math.min(25, Math.round(Number(depth) || 12)));
  const depthBucket = cleanDepth <= 12 ? 12 : 25;
  const key = `ob:${envId}:${cleanSym}:${depthBucket}`;
  const hit = getCached(key);
  if (hit) {
    return { ...hit, buy: hit.buy.slice(0, cleanDepth), sell: hit.sell.slice(0, cleanDepth) };
  }

  try {
    const client = new DeltaClient({ env: envId, timeoutMs: 4500 });
    const raw = await client.getOrderbook(cleanSym, depthBucket);
    const normalizeSide = (arr) =>
      (Array.isArray(arr) ? arr : []).slice(0, depthBucket).map((row) => ({
        price: Number(row.price ?? row[0] ?? 0),
        size: Number(row.size ?? row[1] ?? 0),
      }));
    const result = {
      symbol: cleanSym,
      buy: normalizeSide(raw?.buy),
      sell: normalizeSide(raw?.sell),
      source: 'delta_live',
      env: envId,
      fetchedAt: new Date().toISOString(),
    };
    if (result.buy.length || result.sell.length) {
      setCached(key, result, 2_000);
      return { ...result, buy: result.buy.slice(0, cleanDepth), sell: result.sell.slice(0, cleanDepth) };
    }
    throw new Error('Empty orderbook snapshot.');
  } catch (err) {
    const fb = generateFallbackOrderbook(cleanSym, depthBucket);
    const result = { ...fb, source: 'simulated_offline', env: envId, fallbackReason: err.message, fetchedAt: new Date().toISOString() };
    setCached(key, result, 2_500);
    return { ...result, buy: result.buy.slice(0, cleanDepth), sell: result.sell.slice(0, cleanDepth) };
  }
}

async function fetchPublicCandles(symbol, resolution = '15m', limit = 200, envId = 'india_prod') {
  const cleanSym = String(symbol || 'BTCUSD').trim().toUpperCase();
  if (!isValidSymbol(cleanSym)) {
    throw new Error('Invalid trading symbol format.');
  }
  const cleanRes = isValidResolution(resolution) ? resolution : '15m';
  const cleanLimit = Math.max(40, Math.min(500, Math.round(Number(limit) || 200)));
  const limitBucket = cleanLimit <= 120 ? 120 : cleanLimit <= 260 ? 260 : 500;
  const key = `candles:${envId}:${cleanSym}:${cleanRes}:${limitBucket}`;
  const hit = getCached(key);
  if (hit) {
    return { ...hit, candles: hit.candles.slice(-cleanLimit) };
  }

  try {
    const client = new DeltaClient({ env: envId, timeoutMs: 6500 });
    const candles = await client.getCandles({ symbol: cleanSym, resolution: cleanRes, limit: limitBucket });
    if (candles.length >= 25) {
      const result = { symbol: cleanSym, resolution: cleanRes, candles, source: 'delta_live', env: envId, fetchedAt: new Date().toISOString() };
      setCached(key, result, 10_000);
      return { ...result, candles: result.candles.slice(-cleanLimit) };
    }
    throw new Error(`Insufficient candle history (${candles.length} bars).`);
  } catch (err) {
    const candles = generateFallbackCandles({ symbol: cleanSym, resolution: cleanRes, limit: limitBucket });
    const result = {
      symbol: cleanSym,
      resolution: cleanRes,
      candles,
      source: 'simulated_offline',
      env: envId,
      fallbackReason: err.message,
      fetchedAt: new Date().toISOString(),
    };
    setCached(key, result, 8_000);
    return { ...result, candles: result.candles.slice(-cleanLimit) };
  }
}

// --- Auth Middleware ---

let revocationLookupSkipUntilMs = 0;

async function requireAuth(req, res, next) {
  if (!adminAuth || !adminDb) {
    return res.status(503).json({
      error: 'Cloud authentication and database are not initialized yet.',
    });
  }
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Empty authorization token.' });
  }
  let decoded;
  const checkRevoked = Date.now() >= revocationLookupSkipUntilMs;
  try {
    decoded = await adminAuth.verifyIdToken(token, checkRevoked);
  } catch (err) {
    const code = err?.code || '';
    const msg = String(err?.message || '');
    const isRevocationLookupFailure =
      checkRevoked && (
        code === 'auth/insufficient-permission' ||
        code === 'auth/internal-error' ||
        code === 'auth/invalid-credential' ||
        code === 'app/invalid-credential' ||
        code === 'app/network-error' ||
        code === 'auth/unavailable' ||
        code === 'auth/project-not-found' ||
        /insufficient.?permission|PERMISSION_DENIED|metadata|service.?account|credential|fetch.*user|getUser|identitytoolkit/i.test(msg)
      );

    if (isRevocationLookupFailure) {
      revocationLookupSkipUntilMs = Date.now() + 15 * 60 * 1000;
      console.warn('Auth revocation lookup unavailable for 15m; using cryptographic JWT verification:', code);
      try {
        decoded = await adminAuth.verifyIdToken(token, false);
      } catch (innerErr) {
        console.warn('Auth verifyIdToken(false) failed:', innerErr?.code || 'unknown');
        return res.status(401).json({
          error: 'Invalid or expired session token. Please sign in again.',
          code: innerErr?.code || 'AUTH_INVALID',
        });
      }
    } else {
      console.warn(`Auth verifyIdToken(${checkRevoked}) failed:`, code || 'unknown');
      const isRevoked = code === 'auth/id-token-revoked' || code === 'auth/user-disabled' || code === 'auth/user-not-found';
      return res.status(401).json({
        error: isRevoked
          ? 'Your session was revoked or disabled. Please sign in again.'
          : 'Invalid or expired session token. Please sign in again.',
        code: code || 'AUTH_INVALID',
      });
    }
  }

  if (decoded.firebase?.sign_in_provider !== 'google.com') {
    return res.status(403).json({ error: 'Only Google Sign-In accounts are permitted.' });
  }
  req.user = {
    uid: decoded.uid,
    email: decoded.email || null,
    emailVerified: Boolean(decoded.email_verified),
    name: decoded.name || null,
  };
  return next();
}

// --- Vault & Control State Helpers ---

function isAuthorizedEnvOperator(ownerId, user = null) {
  if (!ENV_OPERATOR_KEY || !ENV_OPERATOR_SECRET) return false;
  if (ENV_OPERATOR_UID && ownerId === ENV_OPERATOR_UID) return true;
  if (
    ENV_OPERATOR_EMAIL &&
    user?.emailVerified === true &&
    typeof user?.email === 'string' &&
    user.email.trim().toLowerCase() === ENV_OPERATOR_EMAIL
  ) {
    return true;
  }
  return false;
}

async function getStoredCredentials(ownerId, envId, user = null) {
  const vaultKey = `${ownerId}:${envId}`;
  const mem = memoryKeyVault.get(vaultKey);
  if (mem) {
    return {
      ...mem,
      apiKey: decryptSecret(mem.encryptedKey, `${ownerId}:${envId}:apiKey`),
      apiSecret: decryptSecret(mem.encryptedSecret, `${ownerId}:${envId}:apiSecret`),
    };
  }

  // Attempt persistent Firestore vault load only when VAULT_ENCRYPTION_KEY is configured
  if (adminDb && getVaultPersistenceMode() === 'encrypted_persistent') {
    const loadEpoch = getVaultEpoch(vaultKey);
    const docId = `${ownerId}__${envId}`;
    const snap = await adminDb.collection('apiKeyConfigs').doc(docId).get();
    if (getVaultEpoch(vaultKey) !== loadEpoch) {
      return null;
    }
    if (snap.exists) {
      const data = snap.data();
      if (data?.encryptedKey && data?.encryptedSecret) {
        setVaultEntry(vaultKey, data);
        return {
          ...data,
          apiKey: decryptSecret(data.encryptedKey, `${ownerId}:${envId}:apiKey`),
          apiSecret: decryptSecret(data.encryptedSecret, `${ownerId}:${envId}:apiSecret`),
        };
      }
    }
  }

  // Single-operator environment fallback strictly gated by allowlist
  if (envId === ENV_OPERATOR_ENV && isAuthorizedEnvOperator(ownerId, user)) {
    return {
      ownerId,
      env: envId,
      label: 'Operator Environment Key',
      maskedKey: maskApiKey(ENV_OPERATOR_KEY),
      apiKey: ENV_OPERATOR_KEY,
      apiSecret: ENV_OPERATOR_SECRET,
      verified: true,
      permissions: { readWallet: true, readPositions: true, readOrders: true },
      verifiedAt: null,
      source: 'env',
    };
  }

  return null;
}

function summarizeCreds(rec) {
  if (!rec) return null;
  return {
    env: rec.env,
    label: rec.label || 'Delta API Key',
    maskedKey: rec.maskedKey,
    verified: Boolean(rec.verified),
    permissions: rec.permissions || {},
    balances: rec.balances || [],
    latencyMs: rec.latencyMs || null,
    verifiedAt: rec.verifiedAt || null,
    updatedAt: rec.updatedAt || null,
    source: rec.source === 'env' ? 'env' : 'vault',
    persistenceMode: rec.source === 'env' ? 'server_env' : getVaultPersistenceMode(),
  };
}

async function getControlState(ownerId) {
  const ref = adminDb.collection('controlStates').doc(ownerId);
  const snap = await ref.get();
  if (snap.exists) {
    const data = snap.data();
    const liveArmedEnvs = normalizeLiveArmedEnvs(data.liveArmedEnvs);
    const anyArmed = Object.values(liveArmedEnvs).some(Boolean);
    return {
      ownerId,
      killSwitchActive: Boolean(data.killSwitchActive),
      liveArmed: anyArmed,
      liveArmedEnvs,
      defaultEnv: isValidEnv(data.defaultEnv) ? data.defaultEnv : 'india_prod',
      riskLimits: { ...DEFAULT_RISK_LIMITS, ...(data.riskLimits || {}) },
      updatedAt: data.updatedAt,
    };
  }
  return {
    ownerId,
    killSwitchActive: false,
    liveArmed: false,
    liveArmedEnvs: emptyLiveArmedEnvs(),
    defaultEnv: 'india_prod',
    riskLimits: { ...DEFAULT_RISK_LIMITS },
    updatedAt: null,
  };
}

async function getPaperAccount(ownerId) {
  const ref = adminDb.collection('paperAccounts').doc(ownerId);
  const snap = await ref.get();
  if (snap.exists) return snap.data();
  return createInitialPaperAccount(ownerId);
}

const RETENTION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const pruningInFlight = new Set();

async function pruneOldUserDocs(collectionName, ownerId, orderField, keepCount = 500, { modeFilter = null } = {}) {
  if (!adminDb) return;
  const key = `${collectionName}:${ownerId}`;
  if (pruningInFlight.has(key)) return;
  pruningInFlight.add(key);
  try {
    const snap = await adminDb
      .collection(collectionName)
      .where('ownerId', '==', ownerId)
      .orderBy(orderField, 'desc')
      .offset(keepCount)
      .limit(50)
      .get();
    if (snap.empty) return;
    const toDelete = modeFilter ? snap.docs.filter((d) => d.data().mode === modeFilter) : snap.docs;
    if (!toDelete.length) return;
    const batch = adminDb.batch();
    for (const d of toDelete) batch.delete(d.ref);
    await batch.commit();
  } finally {
    pruningInFlight.delete(key);
  }
}

async function recordRiskEvent(ownerId, { code, approved, mode, symbol = '', reason }) {
  await adminDb.collection('riskEvents').add({
    ownerId,
    code: String(code).slice(0, 40),
    approved: Boolean(approved),
    mode: String(mode || 'paper').slice(0, 10),
    symbol: String(symbol || '').slice(0, 32),
    reason: String(reason || '').slice(0, 300),
    createdAt: new Date().toISOString(),
    expireAt: new Date(Date.now() + RETENTION_TTL_MS),
  });
  if (Math.random() < 0.05) {
    pruneOldUserDocs('riskEvents', ownerId, 'createdAt', 500).catch(() => {});
  }
}

// --- Public API Routes ---

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'DeltaForge Algo Trading Platform',
    serverTimeUtc: new Date().toISOString(),
    serverEpochSec: Math.floor(Date.now() / 1000),
    vaultPersistenceMode: getVaultPersistenceMode(),
    environments: Object.values(DELTA_ENVIRONMENTS),
    strategies: STRATEGY_CATALOG,
    firebaseConfigured: Boolean(adminDb && adminAuth),
  });
});

app.get('/api/market/products', async (req, res) => {
  if (!checkPublicRateLimit(`mkt_prod:${req.ip || 'anon'}`, 60, 60_000)) {
    return res.status(429).json({ error: 'Rate limit exceeded.' });
  }
  const env = parseStrictEnv(req.query.env, 'india_prod');
  if (!env) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
  const data = await fetchPublicProducts(env);
  res.json(data);
});

app.get('/api/market/tickers', async (req, res) => {
  if (!checkPublicRateLimit(`mkt_tick:${req.ip || 'anon'}`, 90, 60_000)) {
    return res.status(429).json({ error: 'Rate limit exceeded.' });
  }
  const env = parseStrictEnv(req.query.env, 'india_prod');
  if (!env) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
  const data = await fetchPublicTickers(env);
  res.json(data);
});

app.get('/api/market/orderbook/:symbol', async (req, res) => {
  try {
    if (!checkPublicRateLimit(`mkt_ob:${req.ip || 'anon'}`, 90, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const env = parseStrictEnv(req.query.env, 'india_prod');
    if (!env) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    const cleanSym = parseStrictSymbol(req.params.symbol, null);
    if (!cleanSym) return res.status(400).json({ error: 'Invalid trading symbol format.' });
    const depth = Math.max(5, Math.min(25, Number(req.query.depth) || 12));
    const data = await fetchPublicOrderbook(cleanSym, env, depth);
    res.json(data);
  } catch (err) {
    return handleRouteError(res, err, 'market/orderbook');
  }
});

app.get('/api/market/candles', async (req, res) => {
  try {
    if (!checkPublicRateLimit(`mkt_candles:${req.ip || 'anon'}`, 90, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const env = parseStrictEnv(req.query.env, 'india_prod');
    if (!env) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    const { symbol = 'BTCUSD', resolution = '15m', limit = 200 } = req.query;
    const cleanSym = parseStrictSymbol(symbol, 'BTCUSD');
    if (!cleanSym) return res.status(400).json({ error: 'Invalid trading symbol format.' });
    if (!isValidResolution(resolution)) return res.status(400).json({ error: 'Invalid candle resolution.' });
    const cleanLimit = parseBoundedNumber(limit, { label: 'limit', fallback: 200, min: 40, max: 500, integer: true });
    const data = await fetchPublicCandles(cleanSym, resolution, cleanLimit, env);
    res.json(data);
  } catch (err) {
    return handleRouteError(res, err, 'market/candles');
  }
});

app.post('/api/backtests/preview', async (req, res) => {
  try {
    const ip = req.ip || 'anon';
    if (!checkPublicRateLimit(`bt_preview:${ip}`, 15, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for backtest previews. Please wait a minute.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const opts = parseBacktestOptions(req.body);
    const candlePack = await fetchPublicCandles(opts.symbol, opts.resolution, opts.limit, opts.env);
    const result = runBacktest({
      candles: candlePack.candles,
      strategyType: opts.strategyType,
      params: opts.params,
      initialCapital: opts.initialCapital,
      positionPct: opts.positionPct,
      leverage: opts.leverage,
      feeBps: opts.feeBps,
      slippageBps: opts.slippageBps,
      direction: opts.direction,
    });

    res.json({
      ...result,
      symbol: candlePack.symbol,
      timeframe: candlePack.resolution,
      env: opts.env,
      dataSource: candlePack.source,
      fallbackReason: candlePack.fallbackReason || null,
      candleCount: candlePack.candles.length,
      candles: candlePack.candles,
    });
  } catch (err) {
    return handleRouteError(res, err, 'backtests/preview');
  }
});

// --- Authenticated API Key Vault Routes ---

app.get('/api/keys/status', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`keys_status:${req.user.uid}`, 30, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const envIds = Object.keys(DELTA_ENVIRONMENTS);
    const keys = {};
    for (const envId of envIds) {
      const rec = await getStoredCredentials(req.user.uid, envId, req.user);
      keys[envId] = summarizeCreds(rec);
    }
    res.json({
      persistenceMode: getVaultPersistenceMode(),
      keys,
    });
  } catch (err) {
    return safeServerError(res, err, 'keys/status');
  }
});

app.post('/api/keys/connect', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`keys_connect:${req.user.uid}`, 6, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for API key verification.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const { env, apiKey = '', apiSecret = '', label = 'Primary Trading Key' } = req.body;
    const cleanEnv = parseStrictEnv(env);
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Invalid Delta Exchange environment. Choose india_prod, india_testnet, or global_prod.' });
    }
    if (typeof apiKey !== 'string' || typeof apiSecret !== 'string') {
      return res.status(400).json({ error: 'API Key and API Secret must be strings.' });
    }
    if (label !== undefined && typeof label !== 'string') {
      return res.status(400).json({ error: 'API key label must be a string.' });
    }
    const trimmedKey = apiKey.trim();
    const trimmedSecret = apiSecret.trim();

    if (trimmedKey.length < 8 || trimmedKey.length > 256 || trimmedSecret.length < 8 || trimmedSecret.length > 512) {
      return res.status(400).json({ error: 'Please provide a valid Delta Exchange API Key (8–256 chars) and API Secret (8–512 chars).' });
    }

    const vaultKey = `${req.user.uid}:${cleanEnv}`;
    const startEpoch = getVaultEpoch(vaultKey);
    const client = new DeltaClient({ env: cleanEnv, apiKey: trimmedKey, apiSecret: trimmedSecret, timeoutMs: 10000 });
    const verification = await client.verifyCredentials();

    const record = {
      ownerId: req.user.uid,
      env: cleanEnv,
      label: (typeof label === 'string' && label.trim() ? label.trim() : 'Delta API Key').slice(0, 64),
      maskedKey: maskApiKey(trimmedKey),
      encryptedKey: encryptSecret(trimmedKey, `${req.user.uid}:${cleanEnv}:apiKey`),
      encryptedSecret: encryptSecret(trimmedSecret, `${req.user.uid}:${cleanEnv}:apiSecret`),
      permissions: verification.permissions,
      balances: verification.balances,
      latencyMs: verification.latencyMs,
      verified: true,
      verifiedAt: verification.verifiedAt,
      updatedAt: new Date().toISOString(),
    };

    let replacedKey = false;
    await withKeyVaultLock(req.user.uid, async () => {
      if (getVaultEpoch(vaultKey) !== startEpoch) {
        throw makeValidationError('API key connection was superseded by a disconnect request. Please retry.', 409, 'KEY_REVOKED');
      }
      if (memoryKeyVault.has(vaultKey)) replacedKey = true;
      const ctrlRef = adminDb.collection('controlStates').doc(req.user.uid);
      const nowIso = new Date().toISOString();

      // Always disarm cleanEnv BEFORE or ATOMICALLY with saving new credentials (covers ENV_OPERATOR_KEY rotation too)
      if (getVaultPersistenceMode() === 'encrypted_persistent') {
        const keyRef = adminDb.collection('apiKeyConfigs').doc(`${req.user.uid}__${cleanEnv}`);
        await adminDb.runTransaction(async (tx) => {
          const [prevSnap, ctrlSnap] = await Promise.all([tx.get(keyRef), tx.get(ctrlRef)]);
          if (prevSnap.exists) replacedKey = true;
          if (ctrlSnap.exists && normalizeLiveArmedEnvs(ctrlSnap.data()?.liveArmedEnvs)[cleanEnv]) {
            const nextEnvs = { ...normalizeLiveArmedEnvs(ctrlSnap.data()?.liveArmedEnvs), [cleanEnv]: false };
            tx.update(ctrlRef, {
              liveArmedEnvs: nextEnvs,
              liveArmed: Object.values(nextEnvs).some(Boolean),
              updatedAt: nowIso,
            });
          }
          tx.set(keyRef, record);
        });
      } else {
        await adminDb.runTransaction(async (tx) => {
          const ctrlSnap = await tx.get(ctrlRef);
          if (ctrlSnap.exists && normalizeLiveArmedEnvs(ctrlSnap.data()?.liveArmedEnvs)[cleanEnv]) {
            const nextEnvs = { ...normalizeLiveArmedEnvs(ctrlSnap.data()?.liveArmedEnvs), [cleanEnv]: false };
            tx.update(ctrlRef, {
              liveArmedEnvs: nextEnvs,
              liveArmed: Object.values(nextEnvs).some(Boolean),
              updatedAt: nowIso,
            });
          }
        });
      }

      bumpVaultEpoch(vaultKey);
      setVaultEntry(vaultKey, record);
    });

    await recordRiskEvent(req.user.uid, {
      code: 'API_KEY_CONNECTED',
      approved: true,
      mode: 'live',
      reason: `Verified Delta Exchange (${cleanEnv}) key ${record.maskedKey} via /v2/wallet/balances (${verification.latencyMs}ms)${replacedKey ? ' — replaced previous key & disarmed live mode.' : '.'}`,
    });

    res.json({
      connected: true,
      replacedKey,
      key: summarizeCreds(record),
      balances: verification.balances,
      persistenceMode: getVaultPersistenceMode(),
    });
  } catch (err) {
    return handleRouteError(res, err, 'keys/connect', err instanceof DeltaApiError ? { clientIp: err.clientIp } : {});
  }
});

app.post('/api/keys/test', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`keys_test:${req.user.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for API key checks.' });
    }
    const cleanEnv = parseStrictEnv(req.body?.env);
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    }
    const vaultKey = `${req.user.uid}:${cleanEnv}`;
    const startEpoch = getVaultEpoch(vaultKey);
    const creds = await getStoredCredentials(req.user.uid, cleanEnv, req.user);
    if (!creds) {
      return res.status(404).json({ error: `No API key connected for ${getEnvironment(cleanEnv).label}.` });
    }
    const expectedUpdatedAt = creds.updatedAt || null;
    const client = new DeltaClient({ env: cleanEnv, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
    const verification = await client.verifyCredentials();
    if (creds.source !== 'env') {
      await withKeyVaultLock(req.user.uid, async () => {
        if ((getVaultEpoch(vaultKey)) !== startEpoch) return;
        const existing = memoryKeyVault.get(vaultKey);
        if (!existing || (existing.updatedAt || null) !== expectedUpdatedAt) return;
        const updated = {
          ...existing,
          verifiedAt: verification.verifiedAt,
          balances: verification.balances,
          latencyMs: verification.latencyMs,
          permissions: verification.permissions,
        };
        if (getVaultPersistenceMode() === 'encrypted_persistent') {
          const docRef = adminDb.collection('apiKeyConfigs').doc(`${req.user.uid}__${cleanEnv}`);
          const persisted = await adminDb.runTransaction(async (tx) => {
            const snap = await tx.get(docRef);
            if (!snap.exists) return false;
            if ((snap.data().updatedAt || null) !== expectedUpdatedAt) return false;
            tx.update(docRef, {
              verifiedAt: verification.verifiedAt,
              balances: verification.balances,
              latencyMs: verification.latencyMs,
              permissions: verification.permissions,
            });
            return true;
          });
          if (!persisted) return;
        }
        setVaultEntry(vaultKey, updated);
      });
    }
    res.json({ ok: true, verification });
  } catch (err) {
    return handleRouteError(res, err, 'keys/test', err instanceof DeltaApiError ? { clientIp: err.clientIp } : {});
  }
});

app.delete('/api/keys', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`keys_del:${req.user.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const cleanEnv = parseStrictEnv(req.query.env ?? req.body?.env);
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    }

    const vaultKey = `${req.user.uid}:${cleanEnv}`;
    // Immediately invalidate any in-flight connect/test operations before async awaits
    bumpVaultEpoch(vaultKey);

    // Hold keyVaultLock across cache/doc deletion AND controlStates disarm so a concurrent live-arm cannot commit after disarm
    let deleteErr = null;
    let liveArmedEnvs = emptyLiveArmedEnvs();
    const ctrlRef = adminDb.collection('controlStates').doc(req.user.uid);
    await withKeyVaultLock(req.user.uid, async () => {
      bumpVaultEpoch(vaultKey);
      memoryKeyVault.delete(vaultKey);
      try {
        await adminDb.collection('apiKeyConfigs').doc(`${req.user.uid}__${cleanEnv}`).delete();
      } catch (delErr) {
        const isNotFound = delErr?.code === 5 || /not.?found/i.test(String(delErr?.message || ''));
        if (!isNotFound) deleteErr = delErr;
      } finally {
        bumpVaultEpoch(vaultKey);
        memoryKeyVault.delete(vaultKey);
      }

      // Disarm live trading for this specific environment TRANSACTIONALLY (never clobbers killSwitchActive!)
      liveArmedEnvs = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(ctrlRef);
        const now = new Date().toISOString();
        if (snap.exists) {
          const data = snap.data();
          const nextEnvs = { ...normalizeLiveArmedEnvs(data.liveArmedEnvs), [cleanEnv]: false };
          tx.update(ctrlRef, {
            liveArmedEnvs: nextEnvs,
            liveArmed: Object.values(nextEnvs).some(Boolean),
            updatedAt: now,
          });
          return nextEnvs;
        }
        const freshEnvs = emptyLiveArmedEnvs();
        tx.set(ctrlRef, {
          ownerId: req.user.uid,
          killSwitchActive: false,
          liveArmed: false,
          liveArmedEnvs: freshEnvs,
          defaultEnv: 'india_prod',
          riskLimits: { ...DEFAULT_RISK_LIMITS },
          updatedAt: now,
        });
        return freshEnvs;
      });
    });

    if (deleteErr) {
      console.error('Failed to delete persisted API key:', deleteErr?.message || deleteErr);
      return res.status(500).json({
        error: 'Failed to remove persisted API key record. Live execution has been disarmed — please retry.',
        liveArmedEnvs,
      });
    }

    await recordRiskEvent(req.user.uid, {
      code: 'API_KEY_REMOVED',
      approved: true,
      mode: 'live',
      reason: `Disconnected API key for ${cleanEnv} and disarmed live execution for ${cleanEnv}.`,
    });

    res.json({ removed: true, env: cleanEnv, liveArmedEnvs });
  } catch (err) {
    return safeServerError(res, err, 'keys/delete');
  }
});

// --- Authenticated Live Delta Exchange Account Routes ---

app.get('/api/live/account', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`live_acct:${req.user.uid}`, 15, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for live account sync.' });
    }
    const cleanEnv = parseStrictEnv(req.query.env);
    if (!cleanEnv) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    const creds = await getStoredCredentials(req.user.uid, cleanEnv, req.user);
    if (!creds) {
      return res.status(404).json({ error: 'Connect a Delta Exchange API key for this environment first.', code: 'NO_KEY' });
    }
    const client = new DeltaClient({ env: cleanEnv, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
    const [balances, positions, openOrders, fills] = await Promise.all([
      client.getWalletBalances(),
      client.getPositions(),
      client.getOpenOrders({ states: 'open,pending' }),
      client.getFills({ page_size: 30 }),
    ]);
    res.json({ env: cleanEnv, balances, positions, openOrders, fills, fetchedAt: new Date().toISOString() });
  } catch (err) {
    if (err instanceof DeltaApiError) {
      return res.status(err.status === 0 ? 502 : 400).json({ error: err.message, code: err.code, hint: err.hint });
    }
    return safeServerError(res, err, 'live/account');
  }
});

app.post('/api/live/cancel-order', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`live_cancel:${req.user.uid}`, 30, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const { env, orderId, productId } = req.body;
    const cleanEnv = parseStrictEnv(env);
    if (!cleanEnv) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    if (!isNumLike(orderId) || !isNumLike(productId)) {
      return res.status(400).json({ error: 'orderId and productId must be positive integers.' });
    }
    const oid = Number(orderId);
    const pid = Number(productId);
    if (!Number.isSafeInteger(oid) || oid <= 0 || !Number.isSafeInteger(pid) || pid <= 0) {
      return res.status(400).json({ error: 'orderId and productId must be positive integers.' });
    }
    const creds = await getStoredCredentials(req.user.uid, cleanEnv, req.user);
    if (!creds) return res.status(404).json({ error: 'No API key connected.' });
    const client = new DeltaClient({ env: cleanEnv, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
    const result = await client.cancelOrder({ id: oid, productId: pid });
    await recordRiskEvent(req.user.uid, {
      code: 'LIVE_ORDER_CANCELLED',
      approved: true,
      mode: 'live',
      reason: `Manually cancelled live order ${oid} (product ${pid}) on ${cleanEnv}.`,
    }).catch(() => {});
    res.json({ ok: true, result });
  } catch (err) {
    return handleRouteError(res, err, 'live/cancel-order', { code: err.code || 'CANCEL_FAILED' });
  }
});

app.post('/api/live/cancel-all', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`live_cancel_all:${req.user.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const cleanEnv = parseStrictEnv(req.body.env);
    if (!cleanEnv) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    const creds = await getStoredCredentials(req.user.uid, cleanEnv, req.user);
    if (!creds) return res.status(404).json({ error: 'No API key connected.' });
    const client = new DeltaClient({ env: cleanEnv, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
    const result = await client.cancelAllOrders({});
    await recordRiskEvent(req.user.uid, {
      code: 'LIVE_ORDERS_CANCELLED_ALL',
      approved: true,
      mode: 'live',
      reason: `Manually requested cancel-all orders on ${cleanEnv}.`,
    }).catch(() => {});
    res.json({ ok: true, result });
  } catch (err) {
    return handleRouteError(res, err, 'live/cancel-all', { code: err.code || 'CANCEL_ALL_FAILED' });
  }
});

// --- Control State & Risk Limits ---

app.get('/api/control-state', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`ctrl_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const state = await getControlState(req.user.uid);
    res.json(state);
  } catch (err) {
    return safeServerError(res, err, 'control-state/get');
  }
});

app.post('/api/control-state', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`ctrl_state:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for control updates.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const body = req.body;

    if (body.killSwitchActive === false && body.liveArmed === true) {
      return res.status(400).json({ error: 'Cannot clear the Kill Switch and arm LIVE mode in the same request. Reset the Kill Switch first.' });
    }

    let parsedDefaultEnv = undefined;
    if (body.defaultEnv !== undefined) {
      parsedDefaultEnv = parseStrictEnv(body.defaultEnv);
      if (!parsedDefaultEnv) return res.status(400).json({ error: 'Invalid defaultEnv value.' });
    }

    let parsedRiskLimitUpdates = null;
    if (body.riskLimits !== undefined) {
      if (!isPlainObject(body.riskLimits)) {
        return res.status(400).json({ error: 'riskLimits must be an object.' });
      }
      const rl = body.riskLimits;
      const fields = [
        ['maxOrderNotionalUsd', 50, 1_000_000, false],
        ['maxOpenPositions', 1, 50, true],
        ['maxDailyLossUsd', 20, 500_000, false],
        ['maxLeverage', 1, 100, true],
        ['cooldownSeconds', 1, 3600, true],
      ];
      parsedRiskLimitUpdates = {};
      for (const [k, minVal, maxVal, isInt] of fields) {
        if (rl[k] === undefined) continue;
        if ((typeof rl[k] !== 'number' && typeof rl[k] !== 'string') || (typeof rl[k] === 'string' && !rl[k].trim())) {
          return res.status(400).json({ error: `${k} must be a number between ${minVal} and ${maxVal}.` });
        }
        const n = Number(rl[k]);
        if (!Number.isFinite(n) || (isInt && !Number.isInteger(n)) || n < minVal || n > maxVal) {
          return res.status(400).json({ error: `${k} must be ${isInt ? 'an integer' : 'a number'} between ${minVal} and ${maxVal}.` });
        }
        parsedRiskLimitUpdates[k] = n;
      }
    }

    let armTargetEnv = null;
    let armingCreds = null;
    let armStartEpoch = 0;
    if (body.liveArmed === true) {
      if (body.confirmLive !== true) {
        return res.status(400).json({ error: 'Explicit confirmation required to arm LIVE order execution.' });
      }
      armTargetEnv = parseStrictEnv(body.env);
      if (!armTargetEnv) {
        return res.status(400).json({ error: 'Specify a valid environment (india_prod, india_testnet, or global_prod) to arm LIVE mode.' });
      }
      armStartEpoch = getVaultEpoch(`${req.user.uid}:${armTargetEnv}`);
      armingCreds = await getStoredCredentials(req.user.uid, armTargetEnv, req.user);
      if (!armingCreds || !armingCreds.verified) {
        return res.status(400).json({ error: `Connect and verify an API key for ${getEnvironment(armTargetEnv).label} before arming LIVE mode.` });
      }
    }

    const disarmTargetEnv = body.liveArmed === false ? parseStrictEnv(body.env) : null;
    const ctrlRef = adminDb.collection('controlStates').doc(req.user.uid);
    const now = new Date().toISOString();

    const runCtrlTx = () =>
      adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(ctrlRef);
        const raw = snap.exists ? snap.data() : null;
        const latest = {
          ownerId: req.user.uid,
          killSwitchActive: Boolean(raw?.killSwitchActive),
          liveArmedEnvs: normalizeLiveArmedEnvs(raw?.liveArmedEnvs),
          defaultEnv: isValidEnv(raw?.defaultEnv) ? raw.defaultEnv : 'india_prod',
          riskLimits: { ...DEFAULT_RISK_LIMITS, ...(raw?.riskLimits || {}) },
          updatedAt: now,
        };

        if (parsedDefaultEnv !== undefined) latest.defaultEnv = parsedDefaultEnv;
        if (parsedRiskLimitUpdates) latest.riskLimits = { ...latest.riskLimits, ...parsedRiskLimitUpdates };

        if (body.killSwitchActive === true) {
          latest.killSwitchActive = true;
          latest.liveArmedEnvs = emptyLiveArmedEnvs();
          latest.liveArmed = false;
          tx.set(ctrlRef, latest);
          return latest;
        }

        if (body.killSwitchActive === false) {
          latest.killSwitchActive = false;
        }

        if (body.liveArmed === true) {
          if (latest.killSwitchActive) {
            throw makeValidationError('Cannot arm LIVE mode while Kill Switch is active.', 400, 'KILL_SWITCH_ACTIVE');
          }
          if (getVaultPersistenceMode() === 'encrypted_persistent' && armingCreds?.source !== 'env') {
            const keyRef = adminDb.collection('apiKeyConfigs').doc(`${req.user.uid}__${armTargetEnv}`);
            const keySnap = await tx.get(keyRef);
            if (!keySnap.exists || !keySnap.data()?.verified) {
              throw makeValidationError(`API key for ${getEnvironment(armTargetEnv).label} was disconnected. Reconnect before arming LIVE mode.`, 400, 'NO_VERIFIED_KEY');
            }
          }
          if ((getVaultEpoch(`${req.user.uid}:${armTargetEnv}`)) !== armStartEpoch) {
            throw makeValidationError(`API key for ${getEnvironment(armTargetEnv).label} changed while arming. Please retry.`, 409, 'KEY_CHANGED');
          }
          latest.liveArmedEnvs[armTargetEnv] = true;
        } else if (body.liveArmed === false) {
          if (disarmTargetEnv) latest.liveArmedEnvs[disarmTargetEnv] = false;
          else latest.liveArmedEnvs = emptyLiveArmedEnvs();
        }

        latest.liveArmed = Object.values(latest.liveArmedEnvs).some(Boolean);
        tx.set(ctrlRef, latest);
        return latest;
      });

    const next =
      body.liveArmed === true
        ? await withKeyVaultLock(req.user.uid, async () => {
            const vaultKey = `${req.user.uid}:${armTargetEnv}`;
            if ((getVaultEpoch(vaultKey)) !== armStartEpoch) {
              throw makeValidationError(`API key for ${getEnvironment(armTargetEnv).label} changed while arming. Please retry.`, 409, 'KEY_CHANGED');
            }
            const currentCreds = await getStoredCredentials(req.user.uid, armTargetEnv, req.user);
            if (!currentCreds?.verified) {
              throw makeValidationError(`Connect and verify an API key for ${getEnvironment(armTargetEnv).label} before arming LIVE mode.`, 400, 'NO_VERIFIED_KEY');
            }
            return runCtrlTx();
          })
        : await runCtrlTx();

    // Side effects & audit trail run strictly AFTER the atomic controlStates transaction commits
    if (body.killSwitchActive === true) {
      const strats = await adminDb.collection('strategies').where('ownerId', '==', req.user.uid).where('status', '==', 'running').limit(50).get();
      if (!strats.empty) {
        const batch = adminDb.batch();
        for (const doc of strats.docs) {
          batch.update(doc.ref, { status: 'paused', lastSignal: 'Halted by Emergency Kill Switch', updatedAt: now });
        }
        await batch.commit();
      }

      const cancelAcrossEnvs = async () => {
        const envIds = Object.keys(DELTA_ENVIRONMENTS);
        const settled = await Promise.allSettled(
          envIds.map(async (envId) => {
            const creds = await getStoredCredentials(req.user.uid, envId, req.user);
            if (!creds) return;
            const client = new DeltaClient({ env: envId, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
            await client.cancelAllOrders({});
          })
        );
        const failures = [];
        settled.forEach((r, idx) => {
          if (r.status === 'rejected') {
            failures.push({ env: envIds[idx], error: String(r.reason?.message || 'Cancel request failed').slice(0, 120) });
          }
        });
        return failures;
      };

      const hadInFlightOrder = orderLocks.has(req.user.uid);
      const cancelFailuresFirst = await cancelAcrossEnvs();
      let cancelFailures = cancelFailuresFirst;
      if (hadInFlightOrder || orderLocks.has(req.user.uid)) {
        cancelFailures = await withUserOrderLock(req.user.uid, () => cancelAcrossEnvs());
      }
      const failSummary = cancelFailures.length
        ? ` Warning: unconfirmed cancellations on ${cancelFailures.map((f) => f.env).join(', ')}.`
        : '';

      await recordRiskEvent(req.user.uid, {
        code: 'KILL_SWITCH_ENGAGED',
        approved: false,
        mode: 'live',
        reason: `Emergency Kill Switch engaged: halted ${strats.size} running bot(s), disarmed all environments, and requested order cancellations.${failSummary}`.slice(0, 320),
      });
      return res.json({ ...next, cancelFailures });
    }

    if (body.killSwitchActive === false) {
      await recordRiskEvent(req.user.uid, {
        code: 'KILL_SWITCH_CLEARED',
        approved: true,
        mode: 'paper',
        reason: 'Emergency Kill Switch reset by user. All live environments remain disarmed.',
      });
    }

    if (body.liveArmed === true && armTargetEnv) {
      await recordRiskEvent(req.user.uid, {
        code: 'LIVE_MODE_ARMED',
        approved: true,
        mode: 'live',
        reason: `Live execution armed for ${getEnvironment(armTargetEnv).label} (${armingCreds.maskedKey}).`,
      });
    } else if (body.liveArmed === false) {
      await recordRiskEvent(req.user.uid, {
        code: 'LIVE_MODE_DISARMED',
        approved: true,
        mode: 'paper',
        reason: disarmTargetEnv ? `Live execution disarmed for ${disarmTargetEnv}.` : 'All live environments disarmed — switched to Paper Mode.',
      });
    }

    res.json(next);
  } catch (err) {
    return handleRouteError(res, err, 'control-state/post');
  }
});

// --- Paper Trading Account ---

app.get('/api/paper/account', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`paper_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const cleanEnv = parseStrictEnv(req.query.env, 'india_prod');
    if (!cleanEnv) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    const [account, tickerData] = await Promise.all([
      getPaperAccount(req.user.uid),
      fetchPublicTickers(cleanEnv),
    ]);
    const tickerMap = Object.fromEntries(tickerData.tickers.map((t) => [t.symbol, t]));
    const { positions, totalMargin, totalUnrealized } = enrichPaperPositions(account.positions, tickerMap);
    const totalEquity = Number((account.cashBalance + totalMargin + totalUnrealized).toFixed(2));
    res.json({
      ...account,
      positions,
      totalMargin,
      totalUnrealized,
      totalEquity,
      marketSource: tickerData.source,
    });
  } catch (err) {
    return safeServerError(res, err, 'paper/account');
  }
});

app.post('/api/paper/reset', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`paper_reset:${req.user.uid}`, 6, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for paper account resets.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    let balance = 25000;
    if (req.body.cashBalance !== undefined) {
      const raw = req.body.cashBalance;
      const isNum = (typeof raw === 'number' && Number.isFinite(raw)) || (typeof raw === 'string' && raw.trim().length > 0 && Number.isFinite(Number(raw)));
      if (!isNum) {
        return res.status(400).json({ error: 'cashBalance must be a number between 500 and 10000000.' });
      }
      const n = Number(raw);
      if (n < 500 || n > 10_000_000) {
        return res.status(400).json({ error: 'cashBalance must be a number between 500 and 10000000.' });
      }
      balance = n;
    }
    const fresh = await withUserOrderLock(req.user.uid, async () => {
      const nextAcc = { ...createInitialPaperAccount(req.user.uid), cashBalance: balance };
      await adminDb.collection('paperAccounts').doc(req.user.uid).set(nextAcc);
      return nextAcc;
    });
    await recordRiskEvent(req.user.uid, {
      code: 'PAPER_RESET',
      approved: true,
      mode: 'paper',
      reason: `Paper trading ledger reset to $${balance.toLocaleString()}.`,
    });
    res.json(fresh);
  } catch (err) {
    return safeServerError(res, err, 'paper/reset');
  }
});

// --- Unified Order Execution Helper (Paper + Live through Risk Gate) ---

async function executeTradeOrder({
  ownerId,
  user = null,
  mode = 'paper',
  env,
  symbol,
  side,
  orderType = 'market_order',
  size,
  limitPrice,
  leverage = 5,
  reduceOnly = false,
  stopLoss = null,
  takeProfit = null,
  source = 'manual',
  strategyId = '',
  reason = 'Manual order ticket',
  closeExistingPaper = false,
  clientOrderIdOverride = null,
  expectedBotSnapshot = null,
}) {
  const cleanMode = mode === 'live' ? 'live' : mode === 'paper' ? 'paper' : null;
  if (!cleanMode) throw makeValidationError('Order mode must be "paper" or "live".');
  const cleanEnv = parseStrictEnv(env, cleanMode === 'paper' ? 'india_prod' : null);
  if (!cleanEnv) {
    throw makeValidationError('Explicit valid environment (india_prod, india_testnet, or global_prod) is required.');
  }
  if (typeof symbol !== 'string') {
    throw makeValidationError('Trading symbol must be a string.');
  }
  const cleanSym = symbol.trim().toUpperCase();
  if (!isValidSymbol(cleanSym)) {
    throw makeValidationError('Invalid trading symbol format.');
  }
  if (orderType !== undefined && typeof orderType !== 'string') {
    throw makeValidationError('Order type must be "market_order" or "limit_order".');
  }
  const cleanOrderType = String(orderType || 'market_order').trim().toLowerCase();
  if (!['market_order', 'limit_order'].includes(cleanOrderType)) {
    throw makeValidationError('Order type must be "market_order" or "limit_order".');
  }
  const numLimit = isNumLike(limitPrice) ? Number(limitPrice) : NaN;
  if (cleanOrderType === 'limit_order' && (!Number.isFinite(numLimit) || numLimit <= 0 || numLimit > 1e9)) {
    throw makeValidationError('Limit price must be a positive number (<= 1,000,000,000) for limit orders.');
  }
  let cleanSide = null;
  let cleanSize = null;
  if (leverage !== undefined && leverage !== null) {
    if (!isNumLike(leverage)) {
      throw makeValidationError('Leverage must be an integer between 1 and 100.');
    }
    const levVal = Number(leverage);
    if (!Number.isInteger(levVal) || levVal < 1 || levVal > 100) {
      throw makeValidationError('Leverage must be an integer between 1 and 100.');
    }
  }
  let cleanLeverage = leverage !== undefined && leverage !== null ? Number(leverage) : 5;
  if (!closeExistingPaper) {
    if (typeof side !== 'string') {
      throw makeValidationError('Order side must be "buy" or "sell".');
    }
    cleanSide = side.trim().toLowerCase();
    if (!['buy', 'sell'].includes(cleanSide)) {
      throw makeValidationError('Order side must be "buy" or "sell".');
    }
    if (!isNumLike(size)) {
      throw makeValidationError('Order size must be a positive integer between 1 and 1000000000.');
    }
    const numSize = Number(size);
    if (!Number.isInteger(numSize) || numSize < 1 || numSize > 1_000_000_000 || !Number.isSafeInteger(numSize)) {
      throw makeValidationError('Order size must be a positive integer between 1 and 1000000000.');
    }
    cleanSize = numSize;
  }
  if (!closeExistingPaper && reduceOnly !== undefined && typeof reduceOnly !== 'boolean') {
    throw makeValidationError('reduceOnly must be a boolean.');
  }
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    throw makeValidationError('Order reason must be a string.');
  }
  const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 240) : 'Manual order ticket';
  let cleanStopLoss = null;
  let cleanTakeProfit = null;
  try {
    cleanStopLoss = parseOptionalPositivePrice(stopLoss, 'Stop loss price');
    cleanTakeProfit = parseOptionalPositivePrice(takeProfit, 'Take profit price');
  } catch (e) {
    throw makeValidationError(e.message);
  }
  const cleanReduceOnly = closeExistingPaper ? true : reduceOnly === true;
  const cleanSource = source === 'bot' ? 'bot' : source === 'webhook' ? 'webhook' : 'manual';
  const cleanStrategyId = typeof strategyId === 'string' ? strategyId.slice(0, 128) : '';

  return withUserOrderLock(ownerId, async () => {
    const startVaultEpoch = getVaultEpoch(`${ownerId}:${cleanEnv}`);
    const [ctrl, rawPaperAcc, creds] = await Promise.all([
      getControlState(ownerId),
      getPaperAccount(ownerId),
      getStoredCredentials(ownerId, cleanEnv, user),
    ]);
    const paperAcc = cleanMode === 'paper' ? normalizeDailyPnl(rawPaperAcc) : rawPaperAcc;

    if (closeExistingPaper) {
      if (cleanMode !== 'paper') throw makeValidationError('Close button supports paper positions only.');
      const pos = (paperAcc.positions || []).find((p) => p.symbol === cleanSym);
      if (!pos) throw makeValidationError(`No open paper position for ${cleanSym}.`, 404);
      cleanSide = pos.side === 'long' ? 'sell' : 'buy';
      cleanSize = Math.max(1, Math.round(Number(pos.size) || 0));
      cleanLeverage = Number.isFinite(Number(pos.leverage)) ? Math.max(1, Math.min(100, Number(pos.leverage))) : 5;
    }

    const envArmed = isEnvArmed(ctrl, cleanEnv);
    let marketPrice = 0;
    let contractValue = 1;
    let productId = 0;
    let openPositionsCount = (paperAcc.positions || []).length;
    let dailyRealizedPnlUsd = Number(paperAcc.dailyRealizedPnl || 0);
    if (!Number.isFinite(dailyRealizedPnlUsd)) dailyRealizedPnlUsd = 0;

    if (cleanMode === 'paper') {
      const tickerPack = await fetchPublicTickers(cleanEnv);
      const ticker = tickerPack.tickers.find((t) => t.symbol === cleanSym);
      marketPrice = ticker ? Number(ticker.close || ticker.mark_price) : 0;
      contractValue = ticker ? Number(ticker.contract_value || 1) : 1;
      productId = ticker ? Number(ticker.product_id || 0) : 0;
    } else if (envArmed && creds?.verified && !ctrl.killSwitchActive) {
      // Fail-closed live verification directly against Delta Exchange REST API
      try {
        const preClient = new DeltaClient({ env: cleanEnv, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
        const [liveTicker, livePositions] = await Promise.all([
          preClient.getTicker(cleanSym),
          preClient.getPositions(),
        ]);
        marketPrice = liveTicker ? Number(liveTicker.close || liveTicker.mark_price || 0) : 0;
        contractValue = liveTicker ? Number(liveTicker.contract_value || 0) : 0;
        productId = liveTicker ? Number(liveTicker.product_id || 0) : 0;

        if (!liveTicker || !Number.isFinite(marketPrice) || marketPrice <= 0 || !Number.isFinite(contractValue) || contractValue <= 0 || !Number.isSafeInteger(productId) || productId <= 0) {
          throw new Error(`Real Delta Exchange ticker/product metadata missing or invalid for ${cleanSym}.`);
        }
        if (!Array.isArray(livePositions)) {
          throw new Error('Delta Exchange returned an unexpected positions payload.');
        }

        // Paginate pending open orders with strict cap so maxOpenPositions cannot be undercounted
        let orderCursor = undefined;
        let orderPages = 0;
        let ordersComplete = false;
        let pendingEntries = 0;
        while (orderPages < 5 && !ordersComplete) {
          orderPages++;
          const oPage = await preClient.getOpenOrdersPage(
            orderCursor ? { states: 'open,pending', page_size: 100, after: orderCursor } : { states: 'open,pending', page_size: 100 }
          );
          if (!Array.isArray(oPage.result)) {
            throw new Error('Delta Exchange returned an unexpected pending orders payload.');
          }
          if (oPage.result.length === 0) {
            ordersComplete = true;
            break;
          }
          pendingEntries += oPage.result.filter((o) => o?.reduce_only !== true).length;
          orderCursor = oPage.meta?.after || null;
          if (!orderCursor) {
            ordersComplete = true;
            break;
          }
        }
        if (!ordersComplete) {
          throw new Error('Too many pending orders (>500) to verify open position limit automatically.');
        }
        openPositionsCount = livePositions.filter((p) => Number(p.size || 0) !== 0).length + pendingEntries;

        // Paginate today's UTC fills with strict timestamp, monotonicity, and finite numeric validation
        const nowDate = new Date();
        const todayStartMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
        let cursor = undefined;
        let pages = 0;
        let pnlSum = 0;
        let reachedPriorDay = false;
        let prevFillMs = Infinity;
        while (pages < 5 && !reachedPriorDay) {
          pages++;
          const page = await preClient.getFillsPage(cursor ? { page_size: 100, after: cursor } : { page_size: 100 });
          if (!Array.isArray(page.result)) {
            throw new Error('Delta Exchange returned an unexpected fills payload.');
          }
          if (page.result.length === 0) {
            reachedPriorDay = true;
            break;
          }
          for (const f of page.result) {
            const fillMs = parseFillTimestampMs(f.created_at);
            if (fillMs === null) {
              throw new Error('Encountered a fill missing a valid timestamp; cannot verify daily realized PnL.');
            }
            if (fillMs > prevFillMs) {
              throw new Error('Fills timestamps are out of descending order; failing closed.');
            }
            prevFillMs = fillMs;
            if (fillMs < todayStartMs) {
              reachedPriorDay = true;
              break;
            }
            const isPresent = (v) => v !== null && v !== undefined && !(typeof v === 'string' && !v.trim());
            const isFillNum = (v) =>
              (typeof v === 'number' && Number.isFinite(v)) ||
              (typeof v === 'string' && v.trim().length > 0 && Number.isFinite(Number(v)));
            const rawPnl = isPresent(f.realized_pnl) ? f.realized_pnl : isPresent(f.meta_data?.pnl) ? f.meta_data.pnl : 0;
            const rawComm = isPresent(f.commission) ? f.commission : 0;
            if (!isFillNum(rawPnl) || !isFillNum(rawComm)) {
              throw new Error('Encountered non-numeric fill PnL or commission; failing closed.');
            }
            const fillPnl = Number(rawPnl);
            const fillComm = Number(rawComm);
            if (!Number.isFinite(fillPnl) || !Number.isFinite(fillComm)) {
              throw new Error('Encountered non-numeric fill PnL or commission; failing closed.');
            }
            pnlSum += fillPnl - fillComm;
            if (!Number.isFinite(pnlSum)) {
              throw new Error('Computed daily realized PnL overflowed; failing closed.');
            }
          }
          cursor = page.meta?.after || null;
          if (!cursor) {
            reachedPriorDay = true;
            break;
          }
        }
        if (!reachedPriorDay) {
          throw new Error('Too many fills today (>500) to verify daily realized PnL automatically.');
        }
        dailyRealizedPnlUsd = pnlSum;
      } catch (liveStateErr) {
        await recordRiskEvent(ownerId, {
          code: 'LIVE_STATE_UNVERIFIED',
          approved: false,
          mode: 'live',
          symbol: cleanSym,
          reason: `Blocked live order (fail closed): ${liveStateErr.message}`,
        });
        const err = new Error(`Live pre-trade risk check failed closed: ${liveStateErr.message}`);
        err.statusCode = 502;
        err.code = 'LIVE_STATE_UNVERIFIED';
        throw err;
      }
    }

    const execPrice = cleanOrderType === 'limit_order' ? numLimit : marketPrice;
    // Prevent marketable limit orders with artificially low limit prices from bypassing maxOrderNotionalUsd
    const riskPrice = cleanOrderType === 'limit_order' && marketPrice > 0 ? Math.max(execPrice, marketPrice) : execPrice;

    const gate = evaluateRiskGate({
      order: { size: cleanSize, price: riskPrice, leverage: cleanLeverage, contractValue, reduceOnly: cleanReduceOnly, source: cleanSource },
      mode: cleanMode,
      killSwitchActive: ctrl.killSwitchActive,
      liveArmed: envArmed,
      hasVerifiedLiveKey: Boolean(creds?.verified),
      openPositionsCount,
      dailyRealizedPnlUsd,
      lastOrderTimestampMs: lastBotOrderMs.get(`${ownerId}:${cleanStrategyId}`) || 0,
      limits: ctrl.riskLimits,
    });

    await recordRiskEvent(ownerId, {
      code: gate.code,
      approved: gate.approved,
      mode: cleanMode,
      symbol: cleanSym,
      reason: gate.reason,
    });

    if (!gate.approved) {
      const err = new Error(gate.reason);
      err.statusCode = 403;
      err.code = gate.code;
      throw err;
    }

    if (cleanMode === 'paper') {
      if (!execPrice || execPrice <= 0) {
        throw new Error(`No reference market price available for ${cleanSym}.`);
      }
      const paperRef = adminDb.collection('paperAccounts').doc(ownerId);
      const { updatedAcc, fill } = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(paperRef);
        const baseAcc = snap.exists ? snap.data() : createInitialPaperAccount(ownerId);
        const res = applyPaperOrder(baseAcc, {
          symbol: cleanSym,
          productId,
          side: cleanSide,
          size: cleanSize,
          fillPrice: execPrice,
          contractValue,
          leverage: cleanLeverage,
          reduceOnly: cleanReduceOnly,
          stopLoss: cleanStopLoss,
          takeProfit: cleanTakeProfit,
        });
        tx.set(paperRef, res.account);
        return { updatedAcc: res.account, fill: res.fill };
      });

      const tradeDoc = {
        ownerId,
        strategyId: cleanStrategyId,
        source: cleanSource,
        mode: 'paper',
        env: cleanEnv,
        symbol: cleanSym,
        side: fill.side,
        orderType: cleanOrderType,
        size: fill.size,
        price: fill.price,
        notional: fill.notional,
        fee: fill.fee,
        realizedPnl: fill.realizedPnl,
        status: 'filled',
        exchangeOrderId: `paper_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        reason: cleanReason,
        executedAt: fill.executedAt,
        expireAt: new Date(Date.now() + RETENTION_TTL_MS),
      };
      const tradeRef = await adminDb.collection('trades').add(tradeDoc);
      if (Math.random() < 0.05) {
        pruneOldUserDocs('trades', ownerId, 'executedAt', 500, { modeFilter: 'paper' }).catch(() => {});
      }
      if (cleanSource === 'bot' && cleanStrategyId) setLastBotOrderMs(`${ownerId}:${cleanStrategyId}`, Date.now());
      return { trade: { id: tradeRef.id, ...tradeDoc }, fill, account: updatedAcc };
    }

    // LIVE Delta Exchange execution
    const verifyLiveBarrier = async () => {
      const [freshCtrl, freshCreds] = await Promise.all([
        getControlState(ownerId),
        getStoredCredentials(ownerId, cleanEnv, user),
      ]);
      if (freshCtrl.killSwitchActive || !isEnvArmed(freshCtrl, cleanEnv) || !freshCreds?.verified) {
        const abortReason = freshCtrl.killSwitchActive
          ? 'Emergency Kill Switch engaged while preparing live order.'
          : !isEnvArmed(freshCtrl, cleanEnv)
            ? `LIVE mode disarmed for ${cleanEnv} while preparing live order.`
            : `API key disconnected for ${cleanEnv} while preparing live order.`;
        await recordRiskEvent(ownerId, {
          code: 'LIVE_ORDER_ABORTED_STATE_CHANGED',
          approved: false,
          mode: 'live',
          symbol: cleanSym,
          reason: abortReason,
        });
        const err = new Error(abortReason);
        err.statusCode = 403;
        err.code = 'LIVE_ORDER_ABORTED_STATE_CHANGED';
        throw err;
      }
      if (
        getVaultEpoch(`${ownerId}:${cleanEnv}`) !== startVaultEpoch ||
        freshCreds.apiKey !== creds.apiKey ||
        (freshCreds.updatedAt || null) !== (creds.updatedAt || null)
      ) {
        const abortReason = `API credentials for ${cleanEnv} changed while preparing live order; aborting stale submission.`;
        await recordRiskEvent(ownerId, {
          code: 'LIVE_ORDER_ABORTED_KEY_CHANGED',
          approved: false,
          mode: 'live',
          symbol: cleanSym,
          reason: abortReason,
        });
        const err = new Error(abortReason);
        err.statusCode = 409;
        err.code = 'KEY_CHANGED';
        throw err;
      }
      if (cleanSource === 'bot' && cleanStrategyId) {
        const botRef = adminDb.collection('strategies').doc(cleanStrategyId);
        const csId = expectedBotSnapshot?.customStrategyId || '';
        const csRef = expectedBotSnapshot?.strategyType === 'custom_code' && isValidDocId(csId)
          ? adminDb.collection('customStrategies').doc(csId)
          : null;
        const [botSnap, csSnap] = csRef
          ? await Promise.all([botRef.get(), csRef.get()])
          : [await botRef.get(), null];
        const bData = botSnap.exists ? botSnap.data() : null;
        const stableParamsLocal = (obj) => {
          const clean = isPlainObject(obj) ? obj : {};
          return JSON.stringify(Object.keys(clean).sort().reduce((acc, k) => { acc[k] = clean[k]; return acc; }, Object.create(null)));
        };
        const snapshotMismatch =
          expectedBotSnapshot &&
          (
            bData?.strategyType !== expectedBotSnapshot.strategyType ||
            (bData?.customStrategyId || '') !== expectedBotSnapshot.customStrategyId ||
            bData?.direction !== expectedBotSnapshot.direction ||
            stableParamsLocal(bData?.params) !== expectedBotSnapshot.paramsHash ||
            (csRef &&
              (!csSnap?.exists ||
                csSnap.data().ownerId !== ownerId ||
                (Number.isInteger(csSnap.data().revision) ? csSnap.data().revision : null) !==
                  (expectedBotSnapshot.customStrategyRevision ?? null) ||
                (csSnap.data().updatedAt || null) !== expectedBotSnapshot.customStrategyUpdatedAt))
          );
        if (
          !bData ||
          bData.ownerId !== ownerId ||
          bData.status !== 'running' ||
          bData.mode !== 'live' ||
          bData.env !== cleanEnv ||
          bData.symbol !== cleanSym ||
          Math.max(1, Math.round(Number(bData.orderSize) || 1)) !== cleanSize ||
          Math.max(1, Math.round(Number(bData.leverage) || 5)) !== cleanLeverage ||
          snapshotMismatch
        ) {
          const err = new Error('Bot halted, deleted, or modified before live order submission.');
          err.statusCode = 403;
          err.code = 'BOT_HALTED';
          throw err;
        }
      }
      if (cleanSource === 'webhook' && cleanStrategyId) {
        const whSnap = await adminDb.collection('webhooks').doc(cleanStrategyId).get();
        const whData = whSnap.exists ? whSnap.data() : null;
        if (
          !whData ||
          whData.ownerId !== ownerId ||
          whData.enabled !== true ||
          whData.mode !== 'live' ||
          whData.env !== cleanEnv
        ) {
          const err = new Error('Webhook paused, deleted, or modified before live order submission.');
          err.statusCode = 403;
          err.code = 'WEBHOOK_DISABLED';
          throw err;
        }
      }
    };

    const client = new DeltaClient({ env: cleanEnv, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
    // Enforce barrier BEFORE mutating leverage on Delta Exchange
    await verifyLiveBarrier();

    if (productId && cleanLeverage && !cleanReduceOnly) {
      try {
        await client.setLeverage(productId, cleanLeverage);
      } catch (levErr) {
        await recordRiskEvent(ownerId, {
          code: 'LEVERAGE_SET_FAILED',
          approved: false,
          mode: 'live',
          symbol: cleanSym,
          reason: `Aborted live order because setting leverage to ${cleanLeverage}x failed: ${levErr.message}`,
        });
        const err = new Error(`Could not enforce leverage (${cleanLeverage}x) on Delta Exchange: ${levErr.message}`);
        err.statusCode = 502;
        err.code = 'LEVERAGE_SET_FAILED';
        throw err;
      }
    }

    // Re-check TOCTOU safety barrier immediately before submitting live order to Delta Exchange
    await verifyLiveBarrier();

    const orderClientId =
      typeof clientOrderIdOverride === 'string' && clientOrderIdOverride.trim()
        ? clientOrderIdOverride.trim().slice(0, 32)
        : `df_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`.slice(0, 32);

    const orderRes = await client.placeOrder({
      productId,
      size: cleanSize,
      side: cleanSide,
      orderType: cleanOrderType,
      limitPrice: cleanOrderType === 'limit_order' ? execPrice : undefined,
      reduceOnly: cleanReduceOnly,
      bracketStopLossPrice: cleanStopLoss || undefined,
      bracketTakeProfitPrice: cleanTakeProfit || undefined,
      clientOrderId: orderClientId,
    });

    const tradeDoc = {
      ownerId,
      strategyId: cleanStrategyId,
      source: cleanSource,
      mode: 'live',
      env: cleanEnv,
      symbol: cleanSym,
      side: cleanSide,
      orderType: cleanOrderType,
      size: cleanSize,
      price: Number(orderRes.average_fill_price || orderRes.limit_price || execPrice || 0),
      notional: Number((cleanSize * contractValue * riskPrice).toFixed(2)),
      fee: Number(orderRes.paid_commission || 0),
      realizedPnl: 0,
      status: String(orderRes.state || 'submitted').slice(0, 24),
      exchangeOrderId: String(orderRes.id || '').slice(0, 64),
      reason: cleanReason,
      executedAt: new Date().toISOString(),
    };
    const tradeRef = await adminDb.collection('trades').add(tradeDoc);
    if ((cleanSource === 'bot' || cleanSource === 'webhook') && !cleanReduceOnly && cleanStrategyId) {
      setLastBotOrderMs(`${ownerId}:${cleanStrategyId}`, Date.now());
    }
    return { trade: { id: tradeRef.id, ...tradeDoc }, exchangeOrder: orderRes };
  });
}

app.post('/api/orders/place', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`orders_place:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for order placement.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const {
      mode,
      env,
      symbol,
      side,
      orderType,
      size,
      limitPrice,
      leverage,
      reduceOnly,
      stopLoss,
      takeProfit,
      reason,
    } = req.body;

    const out = await executeTradeOrder({
      mode,
      env,
      symbol,
      side,
      orderType,
      size,
      limitPrice,
      leverage,
      reduceOnly,
      stopLoss,
      takeProfit,
      reason,
      ownerId: req.user.uid,
      user: req.user,
      source: 'manual',
      strategyId: '',
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    return handleRouteError(res, err, 'orders/place', { code: err.code || 'ORDER_ERROR', hint: err.hint || null });
  }
});

app.post('/api/orders/close-position', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`orders_close:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for closing positions.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const { symbol, mode = 'paper', env = 'india_prod' } = req.body;
    const cleanSym = parseStrictSymbol(symbol, null);
    if (!cleanSym) {
      return res.status(400).json({ error: 'Invalid trading symbol format.' });
    }
    if (mode !== 'paper' && mode !== 'live') {
      return res.status(400).json({ error: 'Mode must be "paper" or "live".' });
    }
    const cleanEnv = parseStrictEnv(env, mode === 'paper' ? 'india_prod' : null);
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    }
    if (mode === 'paper') {
      const out = await executeTradeOrder({
        ownerId: req.user.uid,
        user: req.user,
        mode: 'paper',
        env: cleanEnv,
        symbol: cleanSym,
        orderType: 'market_order',
        reduceOnly: true,
        source: 'manual',
        strategyId: '',
        reason: 'Close position button',
        closeExistingPaper: true,
      });
      return res.json({ ok: true, ...out });
    }
    return res.status(400).json({ error: 'Close live positions with an opposing reduce-only order ticket.' });
  } catch (err) {
    return handleRouteError(res, err, 'orders/close-position', { code: err.code || 'CLOSE_ERROR' });
  }
});

// --- Strategies (Automated Bots) ---

app.get('/api/strategies', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`strat_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb.collection('strategies').where('ownerId', '==', req.user.uid).limit(50).get();
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json({ strategies: list });
  } catch (err) {
    return safeServerError(res, err, 'strategies/get');
  }
});

app.post('/api/strategies', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`strat_create:${req.user.uid}`, 12, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for creating strategies.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const {
      name,
      strategyType = 'ema_cross',
      customStrategyId = '',
      deltaWebhookId = '',
      symbol = 'BTCUSD',
      env,
      timeframe = '15m',
      mode = 'paper',
      orderSize = 1,
      leverage = 5,
      direction = 'both',
      params = {},
      startImmediately = false,
    } = req.body;

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return res.status(400).json({ error: 'Strategy name must be a non-empty string.' });
    }
    if (typeof startImmediately !== 'boolean') {
      return res.status(400).json({ error: 'startImmediately must be a boolean.' });
    }

    const cleanSym = parseStrictSymbol(symbol, null);
    if (!cleanSym) {
      return res.status(400).json({ error: 'Invalid trading symbol format.' });
    }
    if (mode !== 'paper' && mode !== 'live' && mode !== 'webhook') {
      return res.status(400).json({ error: 'Mode must be "paper", "webhook", or "live".' });
    }
    const cleanMode = mode;
    const cleanEnv = parseStrictEnv(env, cleanMode === 'live' ? null : 'india_prod');
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Explicit valid environment is required.' });
    }
    if (!isValidResolution(timeframe)) {
      return res.status(400).json({ error: 'Invalid strategy timeframe.' });
    }
    const cleanDirection = parseStrictDirection(direction, null);
    if (!cleanDirection) {
      return res.status(400).json({ error: 'Direction must be "long", "short", or "both".' });
    }
    if (!isPlainObject(params)) {
      return res.status(400).json({ error: 'params must be a JSON object.' });
    }
    if (!isNumLike(orderSize)) {
      return res.status(400).json({ error: 'orderSize must be an integer between 1 and 100000.' });
    }
    const numOrderSize = Number(orderSize);
    if (!Number.isInteger(numOrderSize) || numOrderSize < 1 || numOrderSize > 100000) {
      return res.status(400).json({ error: 'orderSize must be an integer between 1 and 100000.' });
    }
    if (!isNumLike(leverage)) {
      return res.status(400).json({ error: 'leverage must be an integer between 1 and 100.' });
    }
    const numLeverage = Number(leverage);
    if (!Number.isInteger(numLeverage) || numLeverage < 1 || numLeverage > 100) {
      return res.status(400).json({ error: 'leverage must be an integer between 1 and 100.' });
    }
    const cleanOrderSize = numOrderSize;
    const cleanLeverage = numLeverage;

    let linkedDeltaWebhookId = '';
    if (cleanMode === 'webhook') {
      const wid = typeof deltaWebhookId === 'string' ? deltaWebhookId.trim() : '';
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(wid)) {
        return res.status(400).json({ error: 'Select a saved Delta Exchange Trading Bot webhook link first.' });
      }
      const dwSnap = await adminDb.collection('deltaWebhooks').doc(wid).get();
      if (!dwSnap.exists || dwSnap.data().ownerId !== req.user.uid) {
        return res.status(404).json({ error: 'Delta Exchange webhook link not found.' });
      }
      linkedDeltaWebhookId = wid;
    }

    let resolvedType = strategyType;
    let resolvedName = '';
    let cleanParams = {};
    let linkedCustomId = '';

    if (strategyType === 'custom_code') {
      const cid = typeof customStrategyId === 'string' ? customStrategyId.trim() : '';
      if (!isValidDocId(cid)) {
        return res.status(400).json({ error: 'A valid saved custom strategy ID is required for custom_code bots.' });
      }
      const csSnap = await adminDb.collection('customStrategies').doc(cid).get();
      if (!csSnap.exists || csSnap.data().ownerId !== req.user.uid) {
        return res.status(404).json({ error: 'Custom strategy not found or not owned by you.' });
      }
      const cs = csSnap.data();
      resolvedType = 'custom_code';
      resolvedName = cs.name || 'Custom Strategy';
      linkedCustomId = cid;
      cleanParams = sanitizeCustomParams({ ...(cs.params || {}), ...params });
    } else {
      const validType = parseStrictStrategyType(strategyType, { allowCustom: false });
      if (!validType) {
        return res.status(400).json({ error: 'Invalid strategyType.' });
      }
      const meta = getStrategyMeta(validType);
      resolvedType = meta.id;
      resolvedName = meta.name;
      cleanParams = normalizeStrategyParams(validType, params);
    }

    let preCreds = null;
    if (startImmediately && cleanMode === 'live') {
      preCreds = await getStoredCredentials(req.user.uid, cleanEnv, req.user);
      if (!preCreds?.verified) {
        return res.status(400).json({ error: `Arm LIVE mode for ${getEnvironment(cleanEnv).label} and verify an API key before launching a live bot.` });
      }
    }

    const now = new Date().toISOString();
    const docData = {
      ownerId: req.user.uid,
      name: (name !== undefined ? name : `${cleanSym} ${resolvedName}`).trim().slice(0, 80),
      strategyType: resolvedType,
      ...(linkedCustomId ? { customStrategyId: linkedCustomId } : {}),
      ...(linkedDeltaWebhookId ? { deltaWebhookId: linkedDeltaWebhookId } : {}),
      symbol: cleanSym,
      env: cleanEnv,
      timeframe,
      mode: cleanMode,
      status: startImmediately ? 'running' : 'paused',
      orderSize: cleanOrderSize,
      leverage: cleanLeverage,
      direction: cleanDirection,
      params: cleanParams,
      stats: { signals: 0, trades: 0, errors: 0 },
      lastSignal: startImmediately
        ? cleanMode === 'webhook'
          ? 'Armed (Delta Webhook Bot) — awaiting next closed candle signal'
          : 'Armed — awaiting next closed candle signal'
        : 'Paused — ready to start',
      lastSignalBarTime: 0,
      lastBotSide: '',
      lastEvaluatedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const ctrlRef = adminDb.collection('controlStates').doc(req.user.uid);
    const csRef = linkedCustomId ? adminDb.collection('customStrategies').doc(linkedCustomId) : null;
    const dwRef = linkedDeltaWebhookId ? adminDb.collection('deltaWebhooks').doc(linkedDeltaWebhookId) : null;
    const ref = await adminDb.runTransaction(async (tx) => {
      if (csRef) {
        const csTxSnap = await tx.get(csRef);
        if (!csTxSnap.exists || csTxSnap.data().ownerId !== req.user.uid) {
          throw makeValidationError('Custom strategy not found or not owned by you.', 404);
        }
      }
      if (dwRef) {
        const dwTxSnap = await tx.get(dwRef);
        if (!dwTxSnap.exists || dwTxSnap.data().ownerId !== req.user.uid) {
          throw makeValidationError('Delta Exchange webhook link not found.', 404);
        }
      }
      if (startImmediately) {
        const ctrlSnap = await tx.get(ctrlRef);
        const ctrlRaw = ctrlSnap.exists ? ctrlSnap.data() : null;
        if (ctrlRaw?.killSwitchActive) {
          throw makeValidationError('Disengage Emergency Kill Switch before launching strategies.', 400);
        }
        if (cleanMode === 'live' && !isEnvArmed({ liveArmedEnvs: normalizeLiveArmedEnvs(ctrlRaw?.liveArmedEnvs) }, cleanEnv)) {
          throw makeValidationError(`Arm LIVE mode for ${getEnvironment(cleanEnv).label} and verify an API key before launching a live bot.`, 400);
        }
      }
      const qSnap = await tx.get(adminDb.collection('strategies').where('ownerId', '==', req.user.uid).limit(MAX_STRATEGIES_PER_USER + 1));
      if (qSnap.size >= MAX_STRATEGIES_PER_USER) {
        throw makeValidationError(`Strategy limit reached (${MAX_STRATEGIES_PER_USER}). Delete unused bots first.`, 400);
      }
      const newRef = adminDb.collection('strategies').doc();
      tx.set(newRef, docData);
      return newRef;
    });

    res.json({ ok: true, strategy: { id: ref.id, ...docData } });
  } catch (err) {
    return handleRouteError(res, err, 'strategies/create');
  }
});

app.patch('/api/strategies/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`strat_upd:${req.user.uid}`, 30, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isValidDocId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid strategy ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const isNumLike = (v) =>
      (typeof v === 'number' && Number.isFinite(v)) ||
      (typeof v === 'string' && v.trim().length > 0 && Number.isFinite(Number(v)));
    let nextOrderSize;
    if (req.body.orderSize !== undefined) {
      if (!isNumLike(req.body.orderSize)) {
        return res.status(400).json({ error: 'orderSize must be an integer between 1 and 100000.' });
      }
      const n = Number(req.body.orderSize);
      if (!Number.isInteger(n) || n < 1 || n > 100000) {
        return res.status(400).json({ error: 'orderSize must be an integer between 1 and 100000.' });
      }
      nextOrderSize = n;
    }
    let nextLeverage;
    if (req.body.leverage !== undefined) {
      if (!isNumLike(req.body.leverage)) {
        return res.status(400).json({ error: 'leverage must be an integer between 1 and 100.' });
      }
      const n = Number(req.body.leverage);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        return res.status(400).json({ error: 'leverage must be an integer between 1 and 100.' });
      }
      nextLeverage = n;
    }
    if (req.body.status !== undefined && (typeof req.body.status !== 'string' || !['running', 'paused', 'stopped'].includes(req.body.status))) {
      return res.status(400).json({ error: 'status must be "running", "paused", or "stopped".' });
    }
    if (req.body.mode !== undefined && (typeof req.body.mode !== 'string' || !['paper', 'webhook', 'live'].includes(req.body.mode))) {
      return res.status(400).json({ error: 'mode must be "paper", "webhook", or "live".' });
    }
    if (req.body.params !== undefined && !isPlainObject(req.body.params)) {
      return res.status(400).json({ error: 'params must be a JSON object.' });
    }
    const ref = adminDb.collection('strategies').doc(req.params.id);
    const ctrlRef = adminDb.collection('controlStates').doc(req.user.uid);
    const preSnap = await ref.get();
    if (!preSnap.exists || preSnap.data().ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Strategy not found.' });
    }
    const preData = preSnap.data();
    const targetModePre = req.body.mode !== undefined ? req.body.mode : preData.mode;
    const targetStatusPre = req.body.status !== undefined ? req.body.status : preData.status;
    if (targetStatusPre === 'running' && targetModePre === 'live') {
      const creds = await getStoredCredentials(req.user.uid, preData.env, req.user);
      if (!creds?.verified) {
        return res.status(400).json({ error: `Arm LIVE mode for ${getEnvironment(preData.env).label} and verify API keys before running a live strategy.` });
      }
    }
    let requestedDwId;
    if (req.body.deltaWebhookId !== undefined) {
      if (typeof req.body.deltaWebhookId !== 'string') {
        return res.status(400).json({ error: 'deltaWebhookId must be a string.' });
      }
      const trimmedDw = req.body.deltaWebhookId.trim();
      if (trimmedDw && !/^[a-zA-Z0-9_-]{8,64}$/.test(trimmedDw)) {
        return res.status(400).json({ error: 'Invalid deltaWebhookId format.' });
      }
      requestedDwId = trimmedDw;
    }
    const effectiveDwId = targetModePre === 'webhook'
      ? (requestedDwId !== undefined ? requestedDwId : (preData.deltaWebhookId || ''))
      : '';
    if (targetModePre === 'webhook' && !effectiveDwId) {
      return res.status(400).json({ error: 'A valid Delta Exchange webhook link is required for webhook bots.' });
    }

    const updated = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Strategy not found.', 404);
      }
      const existing = snap.data();
      const updates = { updatedAt: new Date().toISOString() };

      if (req.body.status !== undefined) updates.status = req.body.status;
      if (req.body.mode !== undefined) updates.mode = req.body.mode;

      const targetStatus = updates.status || existing.status;
      const targetMode = updates.mode || existing.mode;
      if (targetMode === 'webhook') {
        const nextDwId = requestedDwId !== undefined ? requestedDwId : (existing.deltaWebhookId || '');
        if (!nextDwId || !/^[a-zA-Z0-9_-]{8,64}$/.test(nextDwId)) {
          throw makeValidationError('A valid Delta Exchange webhook link is required for webhook bots.', 400);
        }
        const dwSnap = await tx.get(adminDb.collection('deltaWebhooks').doc(nextDwId));
        if (!dwSnap.exists || dwSnap.data().ownerId !== req.user.uid) {
          throw makeValidationError('Linked Delta Exchange webhook not found.', 404);
        }
        updates.deltaWebhookId = nextDwId;
      } else if (existing.deltaWebhookId || requestedDwId !== undefined) {
        updates.deltaWebhookId = '';
      }
      if (targetStatus === 'running') {
        const ctrlSnap = await tx.get(ctrlRef);
        const ctrlRaw = ctrlSnap.exists ? ctrlSnap.data() : null;
        if (ctrlRaw?.killSwitchActive) {
          throw makeValidationError('Disengage Emergency Kill Switch before starting strategies.', 400);
        }
        if (targetMode === 'live' && !isEnvArmed({ liveArmedEnvs: normalizeLiveArmedEnvs(ctrlRaw?.liveArmedEnvs) }, existing.env)) {
          throw makeValidationError(`Arm LIVE mode for ${getEnvironment(existing.env).label} and verify API keys before running a live strategy.`, 400);
        }
      }

      if (nextOrderSize !== undefined) updates.orderSize = nextOrderSize;
      if (nextLeverage !== undefined) updates.leverage = nextLeverage;
      if (req.body.params !== undefined) {
        updates.params =
          existing.strategyType === 'custom_code'
            ? sanitizeCustomParams(req.body.params)
            : normalizeStrategyParams(existing.strategyType, req.body.params);
      }

      tx.update(ref, updates);
      return { id: snap.id, ...existing, ...updates };
    });

    res.json({ ok: true, strategy: updated });
  } catch (err) {
    return handleRouteError(res, err, 'strategies/update');
  }
});

app.delete('/api/strategies/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`strat_del:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isValidDocId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid strategy ID.' });
    }
    const ref = adminDb.collection('strategies').doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Strategy not found.' });
    }
    await ref.delete();
    lastBotOrderMs.delete(`${req.user.uid}:${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    return safeServerError(res, err, 'strategies/delete');
  }
});

// --- Backtests (Authenticated Save) ---

app.get('/api/backtests', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`bt_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb
      .collection('backtests')
      .where('ownerId', '==', req.user.uid)
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get();
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json({ backtests: list });
  } catch (err) {
    return safeServerError(res, err, 'backtests/get');
  }
});

app.post('/api/backtests/run', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`bt_run:${req.user.uid}`, 12, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for saving backtests.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const opts = parseBacktestOptions(req.body);
    const candlePack = await fetchPublicCandles(opts.symbol, opts.resolution, opts.limit, opts.env);
    const result = runBacktest({
      candles: candlePack.candles,
      strategyType: opts.strategyType,
      params: opts.params,
      initialCapital: opts.initialCapital,
      positionPct: opts.positionPct,
      leverage: opts.leverage,
      feeBps: opts.feeBps,
      slippageBps: opts.slippageBps,
      direction: opts.direction,
    });

    // Downsample equity curve to max 100 points for compact Firestore persistence
    const step = Math.max(1, Math.ceil(result.equityCurve.length / 100));
    const compactCurve = result.equityCurve.filter((_, idx) => idx % step === 0 || idx === result.equityCurve.length - 1);

    const savedDoc = {
      ownerId: req.user.uid,
      strategyType: result.strategyType,
      strategyName: result.strategyName,
      symbol: candlePack.symbol,
      timeframe: candlePack.resolution,
      env: opts.env,
      dataSource: candlePack.source,
      candleCount: candlePack.candles.length,
      params: result.params,
      metrics: result.metrics,
      equityCurve: compactCurve,
      tradesPreview: result.trades.slice(-25),
      createdAt: new Date().toISOString(),
    };

    const ref = await adminDb.runTransaction(async (tx) => {
      const qSnap = await tx.get(adminDb.collection('backtests').where('ownerId', '==', req.user.uid).limit(MAX_BACKTESTS_PER_USER + 1));
      if (qSnap.size >= MAX_BACKTESTS_PER_USER) {
        const qErr = new Error(`Saved backtest limit reached (${MAX_BACKTESTS_PER_USER}). Delete older reports first.`);
        qErr.statusCode = 400;
        throw qErr;
      }
      const newRef = adminDb.collection('backtests').doc();
      tx.set(newRef, savedDoc);
      return newRef;
    });

    res.json({
      id: ref.id,
      ...result,
      symbol: candlePack.symbol,
      timeframe: candlePack.resolution,
      env: opts.env,
      dataSource: candlePack.source,
      candleCount: candlePack.candles.length,
      candles: candlePack.candles,
      savedAt: savedDoc.createdAt,
    });
  } catch (err) {
    return handleRouteError(res, err, 'backtests/run');
  }
});

app.delete('/api/backtests/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`bt_del:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isValidDocId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid backtest ID.' });
    }
    const ref = adminDb.collection('backtests').doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Backtest not found.' });
    }
    await ref.delete();
    res.json({ ok: true });
  } catch (err) {
    return safeServerError(res, err, 'backtests/delete');
  }
});

// --- Custom Code Strategies (Sandboxed IDE + Saved Library) ---

app.get('/api/custom-strategies/templates', (req, res) => {
  res.json({ templates: CUSTOM_CODE_TEMPLATES, pineTemplates: PINE_TEMPLATES });
});

app.post('/api/custom-strategies/pine-inspect', (req, res) => {
  const ip = req.ip || 'anon';
  if (!checkPublicRateLimit(`pine_inspect:${ip}`, 60, 60_000)) {
    return res.status(429).json({ error: 'Rate limit exceeded.' });
  }
  if (!isPlainObject(req.body) || typeof req.body.code !== 'string') {
    return res.status(400).json({ error: 'Provide Pine Script code as a string.' });
  }
  if (Buffer.byteLength(req.body.code, 'utf8') > 16 * 1024) {
    return res.status(400).json({ error: 'Pine Script exceeds 16 KB limit.' });
  }
  const meta = extractPineMetadata(req.body.code);
  res.json({ ok: true, meta });
});

app.post('/api/custom-strategies/test', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`cs_test:${req.user.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded (max 10 strategy runs per minute).' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const { code = '', name = 'Custom Strategy', language = 'javascript' } = req.body;
    const cleanLanguage = language === 'pinescript' ? 'pinescript' : 'javascript';
    if (name !== undefined && typeof name !== 'string') {
      return res.status(400).json({ error: 'Custom strategy name must be a string.' });
    }
    const opts = parseBacktestOptions(req.body, { isCustomTest: true });
    const candlePack = await fetchPublicCandles(opts.symbol, opts.resolution, opts.limit, opts.env);
    let evalResult;
    try {
      evalResult = await runCustomStrategyCode({
        code,
        language: cleanLanguage,
        candles: candlePack.candles,
        params: opts.params,
        timeoutMs: 1200,
        ownerId: req.user.uid,
      });
    } catch (sbErr) {
      throw makeValidationError(sbErr.message, 400);
    }

    let bt;
    try {
      bt = runBacktest({
        candles: candlePack.candles,
        strategyType: 'custom_code',
        customName: name.trim() ? name.trim().slice(0, 80) : (evalResult.pineMeta?.title || 'Custom Strategy'),
        params: evalResult.params,
        precomputedEval: evalResult,
        initialCapital: opts.initialCapital,
        positionPct: opts.positionPct,
        leverage: opts.leverage,
        feeBps: opts.feeBps,
        slippageBps: opts.slippageBps,
        direction: opts.direction,
      });
    } catch (btErr) {
      throw makeValidationError(btErr.message, 400);
    }

    res.json({
      ok: true,
      ...bt,
      language: cleanLanguage,
      pineMeta: evalResult.pineMeta || null,
      warnings: evalResult.warnings || [],
      symbol: candlePack.symbol,
      timeframe: candlePack.resolution,
      env: opts.env,
      dataSource: candlePack.source,
      candleCount: candlePack.candles.length,
      candles: candlePack.candles,
      logs: evalResult.logs || [],
      durationMs: evalResult.durationMs || 0,
      signalCount: evalResult.signals.filter(Boolean).length,
    });
  } catch (err) {
    return handleRouteError(res, err, 'custom-strategies/test', { logs: err.logs || [] });
  }
});

app.get('/api/custom-strategies', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`cs_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb.collection('customStrategies').where('ownerId', '==', req.user.uid).limit(50).get();
    const list = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    res.json({ customStrategies: list });
  } catch (err) {
    return safeServerError(res, err, 'custom-strategies/get');
  }
});

app.post('/api/custom-strategies', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`cs_create:${req.user.uid}`, 12, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for saving strategies.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const {
      name = 'My Custom Strategy',
      description = '',
      language = 'javascript',
      code = '',
      defaultTimeframe = '15m',
      params = {},
    } = req.body;

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Custom strategy name must be a non-empty string.' });
    }
    if (description !== undefined && typeof description !== 'string') {
      return res.status(400).json({ error: 'Custom strategy description must be a string.' });
    }
    if (language !== undefined && language !== 'javascript' && language !== 'pinescript') {
      return res.status(400).json({ error: 'language must be "pinescript" or "javascript".' });
    }
    if (defaultTimeframe !== undefined && !isValidResolution(defaultTimeframe)) {
      return res.status(400).json({ error: 'Invalid defaultTimeframe value.' });
    }
    if (params !== undefined && !isPlainObject(params)) {
      return res.status(400).json({ error: 'params must be a JSON object.' });
    }
    const cleanName = name.trim().slice(0, 80);
    const cleanLanguage = language === 'pinescript' ? 'pinescript' : 'javascript';
    let cleanCode;
    try {
      cleanCode = validateCustomCode(code);
    } catch (e) {
      throw makeValidationError(e.message);
    }
    const cleanParams = sanitizeCustomParams(params);
    const now = new Date().toISOString();
    const docData = {
      ownerId: req.user.uid,
      name: cleanName,
      description: typeof description === 'string' ? description.trim().slice(0, 240) : '',
      language: cleanLanguage,
      code: cleanCode,
      defaultTimeframe: defaultTimeframe !== undefined ? defaultTimeframe : '15m',
      params: cleanParams,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };

    const ref = await adminDb.runTransaction(async (tx) => {
      const qSnap = await tx.get(adminDb.collection('customStrategies').where('ownerId', '==', req.user.uid).limit(MAX_CUSTOM_STRATEGIES_PER_USER + 1));
      if (qSnap.size >= MAX_CUSTOM_STRATEGIES_PER_USER) {
        throw makeValidationError(`Custom strategy limit reached (${MAX_CUSTOM_STRATEGIES_PER_USER}). Delete unused strategies first.`, 400);
      }
      const newRef = adminDb.collection('customStrategies').doc();
      tx.set(newRef, docData);
      return newRef;
    });

    res.json({ ok: true, customStrategy: { id: ref.id, ...docData } });
  } catch (err) {
    return handleRouteError(res, err, 'custom-strategies/create');
  }
});

app.patch('/api/custom-strategies/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`cs_upd:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isValidDocId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid custom strategy ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }

    const updates = { updatedAt: new Date().toISOString() };
    if (req.body.name !== undefined) {
      if (typeof req.body.name !== 'string' || !req.body.name.trim()) {
        return res.status(400).json({ error: 'Custom strategy name must be a non-empty string.' });
      }
      updates.name = req.body.name.trim().slice(0, 80);
    }
    if (req.body.description !== undefined) {
      if (typeof req.body.description !== 'string') {
        return res.status(400).json({ error: 'Custom strategy description must be a string.' });
      }
      updates.description = req.body.description.trim().slice(0, 240);
    }
    if (req.body.language !== undefined) {
      if (req.body.language !== 'javascript' && req.body.language !== 'pinescript') {
        return res.status(400).json({ error: 'language must be "pinescript" or "javascript".' });
      }
      updates.language = req.body.language;
    }
    if (req.body.code !== undefined) {
      try {
        updates.code = validateCustomCode(req.body.code);
      } catch (e) {
        throw makeValidationError(e.message);
      }
    }
    if (req.body.defaultTimeframe !== undefined) {
      if (!isValidResolution(req.body.defaultTimeframe)) {
        return res.status(400).json({ error: 'Invalid defaultTimeframe value.' });
      }
      updates.defaultTimeframe = req.body.defaultTimeframe;
    }
    if (req.body.params !== undefined) {
      if (!isPlainObject(req.body.params)) {
        return res.status(400).json({ error: 'params must be a JSON object.' });
      }
      updates.params = sanitizeCustomParams(req.body.params);
    }

    const ref = adminDb.collection('customStrategies').doc(req.params.id);
    const updated = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Custom strategy not found.', 404);
      }
      const nextUpdates = {
        ...updates,
        revision: (Number.isInteger(snap.data().revision) ? snap.data().revision : 1) + 1,
      };
      tx.update(ref, nextUpdates);
      return { id: snap.id, ...snap.data(), ...nextUpdates };
    });
    res.json({ ok: true, customStrategy: updated });
  } catch (err) {
    return handleRouteError(res, err, 'custom-strategies/update');
  }
});

app.delete('/api/custom-strategies/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`cs_del:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isValidDocId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid custom strategy ID.' });
    }
    const ref = adminDb.collection('customStrategies').doc(req.params.id);
    const linkedQuery = adminDb
      .collection('strategies')
      .where('ownerId', '==', req.user.uid)
      .where('customStrategyId', '==', req.params.id)
      .limit(25);
    const pausedBots = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Custom strategy not found.', 404);
      }
      const linked = await tx.get(linkedQuery);
      const now = new Date().toISOString();
      for (const bDoc of linked.docs) {
        tx.update(bDoc.ref, { status: 'paused', lastSignal: 'Paused: linked custom strategy deleted', updatedAt: now });
      }
      tx.delete(ref);
      return linked.size;
    });
    res.json({ ok: true, pausedBots });
  } catch (err) {
    return handleRouteError(res, err, 'custom-strategies/delete');
  }
});

// --- TradingView / Pine Script Webhooks ---

const MAX_REPLAY_KEYS = 2000;
const webhookReplayCache = new Map(); // key -> timestampMs (10-minute dedupe window)
function checkAndRecordReplayKey(key) {
  const now = Date.now();
  const prev = webhookReplayCache.get(key);
  if (prev && now - prev < 10 * 60 * 1000) return true; // duplicate!
  if (webhookReplayCache.has(key)) webhookReplayCache.delete(key);
  webhookReplayCache.set(key, now);
  while (webhookReplayCache.size > MAX_REPLAY_KEYS) {
    webhookReplayCache.delete(webhookReplayCache.keys().next().value);
  }
  return false;
}

async function recordWebhookLog(ownerId, fields) {
  if (!adminDb || !ownerId) return null;
  const now = new Date().toISOString();
  const expireAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
  const docData = {
    ownerId,
    webhookId: String(fields.webhookId || '').slice(0, 64),
    webhookName: String(fields.webhookName || '').slice(0, 80),
    status: String(fields.status || 'ignored').slice(0, 20),
    action: String(fields.action || 'unknown').slice(0, 32),
    symbol: String(fields.symbol || '').slice(0, 32),
    mode: fields.mode === 'live' ? 'live' : 'paper',
    env: String(fields.env || 'india_prod').slice(0, 20),
    size: Number.isFinite(Number(fields.size)) ? Number(fields.size) : 0,
    price: Number.isFinite(Number(fields.price)) ? Number(fields.price) : 0,
    exchangeOrderId: String(fields.exchangeOrderId || '').slice(0, 64),
    message: String(fields.message || '').slice(0, 240),
    payloadPreview: String(fields.payloadPreview || '').slice(0, 400),
    sourceIp: String(fields.sourceIp || '').slice(0, 64),
    direction: fields.direction === 'outbound' ? 'outbound' : 'inbound',
    ...(Number.isFinite(Number(fields.httpStatus)) ? { httpStatus: Number(fields.httpStatus) } : {}),
    ...(Number.isFinite(Number(fields.latencyMs)) ? { latencyMs: Number(fields.latencyMs) } : {}),
    receivedAt: now,
    expireAt,
  };
  try {
    const ref = await adminDb.collection('webhookLogs').add(docData);
    pruneOldUserDocs('webhookLogs', ownerId, 'receivedAt', 200).catch(() => {});
    return { id: ref.id, ...docData };
  } catch (err) {
    console.warn('Webhook log write warning:', err.message);
    return null;
  }
}

async function resolveOperatorUserIfNeeded(ownerId, mode) {
  if (mode !== 'live' || !ENV_OPERATOR_KEY || !ENV_OPERATOR_EMAIL || !adminAuth) return null;
  try {
    const uRec = await adminAuth.getUser(ownerId);
    if (!uRec.disabled) {
      return { uid: uRec.uid, email: uRec.email || null, emailVerified: Boolean(uRec.emailVerified) };
    }
  } catch {}
  return null;
}

async function executeLiveClosePosition({ ownerId, user = null, env, symbol, source, strategyId, reason, clientOrderIdOverride = null }) {
  const creds = await getStoredCredentials(ownerId, env, user);
  if (!creds?.verified) {
    throw makeValidationError(`No verified Delta Exchange API key connected for ${getEnvironment(env).label}.`, 400, 'NO_VERIFIED_KEY');
  }
  const client = new DeltaClient({ env, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
  const positions = await client.getPositions();
  if (!Array.isArray(positions)) {
    throw new Error('Delta Exchange returned an unexpected positions payload.');
  }
  const target = positions.find((p) => {
    const pSym = String(p.product_symbol || p.symbol || '').toUpperCase();
    return pSym === symbol && Number(p.size || 0) !== 0;
  });
  if (!target) {
    return { closed: false, message: `No open live position found for ${symbol}.` };
  }
  const rawSize = Number(target.size || 0);
  const closeSide = rawSize > 0 ? 'sell' : 'buy';
  const closeSize = Math.max(1, Math.round(Math.abs(rawSize)));
  const res = await executeTradeOrder({
    ownerId,
    user,
    mode: 'live',
    env,
    symbol,
    side: closeSide,
    orderType: 'market_order',
    size: closeSize,
    leverage: 1,
    reduceOnly: true,
    source,
    strategyId,
    reason,
    clientOrderIdOverride,
  });
  return { closed: true, trade: res.trade, message: `Submitted reduce-only ${closeSide.toUpperCase()} ${closeSize} ${symbol} to close live position.` };
}

function sanitizeWebhookForClient(docId, data, req) {
  return {
    id: docId,
    name: data.name || 'Webhook',
    enabled: Boolean(data.enabled),
    mode: data.mode === 'live' ? 'live' : 'paper',
    env: data.env || 'india_prod',
    defaultSymbol: data.defaultSymbol || 'BTCUSD',
    defaultOrderSize: Number(data.defaultOrderSize || 1),
    defaultLeverage: Number(data.defaultLeverage || 5),
    orderType: data.orderType || 'market_order',
    direction: data.direction || 'both',
    customStrategyId: data.customStrategyId || '',
    strategyName: data.strategyName || '',
    allowSymbolOverride: Boolean(data.allowSymbolOverride),
    allowSizeOverride: Boolean(data.allowSizeOverride),
    secretHint: data.secretHint || '••••',
    stats: data.stats || { received: 0, executed: 0, rejected: 0, errors: 0 },
    lastTriggeredAt: data.lastTriggeredAt || null,
    lastAction: data.lastAction || '',
    createdAt: data.createdAt || '',
    updatedAt: data.updatedAt || '',
    webhookUrl: buildPublicWebhookUrl(req, docId),
  };
}

app.get('/api/webhooks', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_list:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb.collection('webhooks').where('ownerId', '==', req.user.uid).limit(MAX_WEBHOOKS_PER_USER + 5).get();
    const list = snap.docs
      .map((d) => sanitizeWebhookForClient(d.id, d.data(), req))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json({ webhooks: list, baseWebhookUrl: buildPublicWebhookUrl(req, '<WEBHOOK_ID>') });
  } catch (err) {
    return safeServerError(res, err, 'webhooks/list');
  }
});

app.get('/api/webhooks/logs', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_logs:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb
      .collection('webhookLogs')
      .where('ownerId', '==', req.user.uid)
      .orderBy('receivedAt', 'desc')
      .limit(60)
      .get();
    const logs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json({ logs });
  } catch (err) {
    return safeServerError(res, err, 'webhooks/logs');
  }
});

app.post('/api/webhooks', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_create:${req.user.uid}`, 12, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for creating webhooks.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const {
      name = 'TradingView Alert Webhook',
      mode = 'paper',
      env = 'india_prod',
      defaultSymbol = 'BTCUSD',
      defaultOrderSize = 1,
      defaultLeverage = 5,
      direction = 'both',
      allowSymbolOverride = false,
      allowSizeOverride = false,
      customStrategyId = '',
    } = req.body;

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Webhook name must be a non-empty string.' });
    }
    const cleanMode = mode === 'live' ? 'live' : mode === 'paper' ? 'paper' : null;
    if (!cleanMode) {
      return res.status(400).json({ error: 'Mode must be "paper" or "live".' });
    }
    const cleanEnv = parseStrictEnv(env, cleanMode === 'paper' ? 'india_prod' : null);
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    }
    const cleanSym = normalizeWebhookSymbol(defaultSymbol);
    if (!cleanSym) {
      return res.status(400).json({ error: 'Invalid default symbol.' });
    }
    const cleanSize = parseBoundedNumber(defaultOrderSize, { label: 'Default order size', fallback: 1, min: 1, max: 100000, integer: true });
    const cleanLev = parseBoundedNumber(defaultLeverage, { label: 'Default leverage', fallback: 5, min: 1, max: 100, integer: true });
    const cleanDir = parseStrictDirection(direction, null);
    if (!cleanDir) {
      return res.status(400).json({ error: 'Direction must be "both", "long", or "short".' });
    }

    let linkedCustomId = '';
    let linkedStrategyName = '';
    if (customStrategyId) {
      if (typeof customStrategyId !== 'string' || !isValidDocId(customStrategyId)) {
        return res.status(400).json({ error: 'Invalid linked strategy ID.' });
      }
      const csSnap = await adminDb.collection('customStrategies').doc(customStrategyId).get();
      if (!csSnap.exists || csSnap.data().ownerId !== req.user.uid) {
        return res.status(404).json({ error: 'Linked strategy not found.' });
      }
      linkedCustomId = customStrategyId;
      linkedStrategyName = String(csSnap.data().name || '').slice(0, 80);
    }

    const webhookId = generateWebhookId();
    const secret = generateWebhookSecret();
    const now = new Date().toISOString();
    const docData = {
      ownerId: req.user.uid,
      name: name.trim().slice(0, 80),
      enabled: true,
      mode: cleanMode,
      env: cleanEnv,
      defaultSymbol: cleanSym,
      defaultOrderSize: cleanSize,
      defaultLeverage: cleanLev,
      orderType: 'market_order',
      direction: cleanDir,
      customStrategyId: linkedCustomId,
      strategyName: linkedStrategyName,
      allowSymbolOverride: allowSymbolOverride === true,
      allowSizeOverride: allowSizeOverride === true,
      secretHint: getSecretHint(secret),
      secretHash: hashWebhookSecret(secret),
      stats: { received: 0, executed: 0, rejected: 0, errors: 0 },
      lastTriggeredAt: null,
      lastAction: 'Ready — awaiting TradingView alerts',
      createdAt: now,
      updatedAt: now,
    };

    await adminDb.runTransaction(async (tx) => {
      const qSnap = await tx.get(adminDb.collection('webhooks').where('ownerId', '==', req.user.uid).limit(MAX_WEBHOOKS_PER_USER + 1));
      if (qSnap.size >= MAX_WEBHOOKS_PER_USER) {
        throw makeValidationError(`Webhook limit reached (${MAX_WEBHOOKS_PER_USER}). Delete unused webhooks first.`, 400);
      }
      tx.set(adminDb.collection('webhooks').doc(webhookId), docData);
    });

    res.json({
      ok: true,
      webhook: sanitizeWebhookForClient(webhookId, docData, req),
      secret, // Returned ONCE on creation only!
    });
  } catch (err) {
    return handleRouteError(res, err, 'webhooks/create');
  }
});

app.patch('/api/webhooks/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_upd:${req.user.uid}`, 30, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid webhook ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }

    const updates = { updatedAt: new Date().toISOString() };
    if (req.body.name !== undefined) {
      if (typeof req.body.name !== 'string' || !req.body.name.trim()) {
        return res.status(400).json({ error: 'Name must be a non-empty string.' });
      }
      updates.name = req.body.name.trim().slice(0, 80);
    }
    if (req.body.enabled !== undefined) {
      if (typeof req.body.enabled !== 'boolean') {
        return res.status(400).json({ error: 'enabled must be a boolean.' });
      }
      updates.enabled = req.body.enabled;
    }
    if (req.body.mode !== undefined) {
      if (req.body.mode !== 'paper' && req.body.mode !== 'live') {
        return res.status(400).json({ error: 'mode must be "paper" or "live".' });
      }
      updates.mode = req.body.mode;
    }
    if (req.body.env !== undefined) {
      const cleanEnv = parseStrictEnv(req.body.env, null);
      if (!cleanEnv) return res.status(400).json({ error: 'Invalid environment.' });
      updates.env = cleanEnv;
    }
    if (req.body.defaultSymbol !== undefined) {
      const cleanSym = normalizeWebhookSymbol(String(req.body.defaultSymbol));
      if (!cleanSym) return res.status(400).json({ error: 'Invalid symbol.' });
      updates.defaultSymbol = cleanSym;
    }
    if (req.body.defaultOrderSize !== undefined) {
      updates.defaultOrderSize = parseBoundedNumber(req.body.defaultOrderSize, { label: 'Default order size', fallback: 1, min: 1, max: 100000, integer: true });
    }
    if (req.body.defaultLeverage !== undefined) {
      updates.defaultLeverage = parseBoundedNumber(req.body.defaultLeverage, { label: 'Default leverage', fallback: 5, min: 1, max: 100, integer: true });
    }
    if (req.body.direction !== undefined) {
      const cleanDir = parseStrictDirection(req.body.direction, null);
      if (!cleanDir) return res.status(400).json({ error: 'Invalid direction.' });
      updates.direction = cleanDir;
    }
    if (req.body.allowSymbolOverride !== undefined) updates.allowSymbolOverride = req.body.allowSymbolOverride === true;
    if (req.body.allowSizeOverride !== undefined) updates.allowSizeOverride = req.body.allowSizeOverride === true;

    const ref = adminDb.collection('webhooks').doc(id);
    const updated = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Webhook not found.', 404);
      }
      tx.update(ref, updates);
      return { ...snap.data(), ...updates };
    });

    res.json({ ok: true, webhook: sanitizeWebhookForClient(id, updated, req) });
  } catch (err) {
    return handleRouteError(res, err, 'webhooks/update');
  }
});

app.post('/api/webhooks/:id/rotate-secret', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_rot:${req.user.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid webhook ID.' });
    }
    const secret = generateWebhookSecret();
    const updates = {
      secretHint: getSecretHint(secret),
      secretHash: hashWebhookSecret(secret),
      updatedAt: new Date().toISOString(),
    };
    const ref = adminDb.collection('webhooks').doc(id);
    const updated = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Webhook not found.', 404);
      }
      tx.update(ref, updates);
      return { ...snap.data(), ...updates };
    });
    res.json({ ok: true, webhook: sanitizeWebhookForClient(id, updated, req), secret });
  } catch (err) {
    return handleRouteError(res, err, 'webhooks/rotate');
  }
});

app.delete('/api/webhooks/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_del:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid webhook ID.' });
    }
    const ref = adminDb.collection('webhooks').doc(id);
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Webhook not found.', 404);
      }
      tx.delete(ref);
    });
    res.json({ ok: true });
  } catch (err) {
    return handleRouteError(res, err, 'webhooks/delete');
  }
});

async function dispatchWebhookTrade({ webhookId, wh, parsed, sourceIp, dryRun = false }) {
  const ownerId = wh.ownerId;
  const now = new Date().toISOString();
  const whRef = adminDb.collection('webhooks').doc(webhookId);

  if (!parsed.intent) {
    const msg = `Unrecognized action "${parsed.rawAction}". Use buy, sell, long, short, or close.`;
    await recordWebhookLog(ownerId, {
      webhookId, webhookName: wh.name, status: 'rejected', action: parsed.rawAction,
      symbol: parsed.symbol, mode: wh.mode, env: wh.env, message: msg,
      payloadPreview: parsed.payloadPreview, sourceIp,
    });
    await whRef.update({ 'stats.received': FieldValue.increment(1), 'stats.rejected': FieldValue.increment(1), lastTriggeredAt: now, lastAction: `Rejected: ${msg}`.slice(0, 120) }).catch(() => {});
    return { statusCode: 400, body: { ok: false, status: 'rejected', error: msg } };
  }

  // Direction filter check (close always allowed)
  if (parsed.intent !== 'close') {
    if ((wh.direction === 'long' && parsed.intent === 'sell') || (wh.direction === 'short' && parsed.intent === 'buy')) {
      const msg = `Ignored ${parsed.intent.toUpperCase()} — webhook is configured for ${wh.direction}-only.`;
      await recordWebhookLog(ownerId, {
        webhookId, webhookName: wh.name, status: 'ignored', action: parsed.intent,
        symbol: parsed.symbol, mode: wh.mode, env: wh.env, size: parsed.size, message: msg,
        payloadPreview: parsed.payloadPreview, sourceIp,
      });
      await whRef.update({ 'stats.received': FieldValue.increment(1), lastTriggeredAt: now, lastAction: msg.slice(0, 120) }).catch(() => {});
      return { statusCode: 200, body: { ok: true, status: 'ignored', message: msg } };
    }
  }

  // Optional idempotency dedupe for TradingView retries
  if (!dryRun && parsed.alertKey) {
    const replayKey = `${webhookId}:${parsed.alertKey}:${parsed.intent}:${parsed.symbol}`;
    if (checkAndRecordReplayKey(replayKey)) {
      const msg = 'Duplicate webhook alert ignored (idempotency window).';
      await recordWebhookLog(ownerId, {
        webhookId, webhookName: wh.name, status: 'ignored', action: parsed.intent,
        symbol: parsed.symbol, mode: wh.mode, env: wh.env, message: msg,
        payloadPreview: parsed.payloadPreview, sourceIp,
      });
      return { statusCode: 200, body: { ok: true, status: 'ignored', duplicate: true, message: msg } };
    }
  }

  if (dryRun) {
    const ctrl = await getControlState(ownerId);
    const liveReady = wh.mode !== 'live' || (isEnvArmed(ctrl, wh.env) && !ctrl.killSwitchActive);
    const msg = `Dry-run validated: ${parsed.intent.toUpperCase()} ${parsed.size} ${parsed.symbol} @ ${wh.mode.toUpperCase()} (${wh.env})${wh.mode === 'live' && !liveReady ? ' — LIVE mode currently disarmed or halted' : ''}`;
    await recordWebhookLog(ownerId, {
      webhookId, webhookName: wh.name, status: 'ignored', action: `dryrun_${parsed.intent}`,
      symbol: parsed.symbol, mode: wh.mode, env: wh.env, size: parsed.size, price: parsed.hintPrice || 0,
      message: msg, payloadPreview: parsed.payloadPreview, sourceIp,
    });
    return { statusCode: 200, body: { ok: true, dryRun: true, intent: parsed.intent, symbol: parsed.symbol, size: parsed.size, leverage: parsed.leverage, mode: wh.mode, env: wh.env, message: msg } };
  }

  const webhookUser = await resolveOperatorUserIfNeeded(ownerId, wh.mode);
  const deterministicCid = parsed.alertKey
    ? `wh_${crypto.createHash('sha256').update(`${webhookId}:${parsed.alertKey}:${parsed.intent}`).digest('hex').slice(0, 24)}`
    : null;
  const orderReason = `[Webhook: ${wh.name}] ${parsed.comment || `${parsed.intent.toUpperCase()} signal`}`.slice(0, 240);

  try {
    let tradeResult;
    if (parsed.intent === 'close') {
      if (wh.mode === 'paper') {
        const resPaper = await executeTradeOrder({
          ownerId,
          user: webhookUser,
          mode: 'paper',
          env: wh.env,
          symbol: parsed.symbol,
          closeExistingPaper: true,
          source: 'webhook',
          strategyId: webhookId,
          reason: orderReason,
        });
        tradeResult = { trade: resPaper.trade, message: `Closed paper position for ${parsed.symbol}.` };
      } else {
        const resLive = await executeLiveClosePosition({
          ownerId,
          user: webhookUser,
          env: wh.env,
          symbol: parsed.symbol,
          source: 'webhook',
          strategyId: webhookId,
          reason: orderReason,
          clientOrderIdOverride: deterministicCid,
        });
        if (!resLive.closed) {
          await recordWebhookLog(ownerId, {
            webhookId, webhookName: wh.name, status: 'ignored', action: 'close',
            symbol: parsed.symbol, mode: wh.mode, env: wh.env, message: resLive.message,
            payloadPreview: parsed.payloadPreview, sourceIp,
          });
          await whRef.update({ 'stats.received': FieldValue.increment(1), lastTriggeredAt: now, lastAction: resLive.message.slice(0, 120) }).catch(() => {});
          return { statusCode: 200, body: { ok: true, status: 'ignored', message: resLive.message } };
        }
        tradeResult = resLive;
      }
    } else {
      const exec = await executeTradeOrder({
        ownerId,
        user: webhookUser,
        mode: wh.mode,
        env: wh.env,
        symbol: parsed.symbol,
        side: parsed.intent,
        orderType: 'market_order',
        size: parsed.size,
        leverage: parsed.leverage,
        source: 'webhook',
        strategyId: webhookId,
        reason: orderReason,
        clientOrderIdOverride: deterministicCid,
      });
      tradeResult = {
        trade: exec.trade,
        message: `Executed ${parsed.intent.toUpperCase()} ${parsed.size} ${parsed.symbol} (${wh.mode.toUpperCase()}).`,
      };
    }

    const t = tradeResult.trade || {};
    await recordWebhookLog(ownerId, {
      webhookId, webhookName: wh.name, status: 'executed', action: parsed.intent,
      symbol: parsed.symbol, mode: wh.mode, env: wh.env, size: t.size || parsed.size,
      price: t.price || parsed.hintPrice || 0, exchangeOrderId: t.exchangeOrderId || '',
      message: tradeResult.message, payloadPreview: parsed.payloadPreview, sourceIp,
    });
    await whRef.update({
      'stats.received': FieldValue.increment(1),
      'stats.executed': FieldValue.increment(1),
      lastTriggeredAt: now,
      lastAction: tradeResult.message.slice(0, 120),
    }).catch(() => {});

    return {
      statusCode: 200,
      body: { ok: true, status: 'executed', trade: { id: t.id, side: t.side, size: t.size, price: t.price, mode: t.mode, symbol: t.symbol, status: t.status }, message: tradeResult.message },
    };
  } catch (err) {
    const status = err.statusCode >= 400 && err.statusCode < 500 ? 'rejected' : 'error';
    const msg = err.message || 'Webhook order failed.';
    await recordWebhookLog(ownerId, {
      webhookId, webhookName: wh.name, status, action: parsed.intent,
      symbol: parsed.symbol, mode: wh.mode, env: wh.env, size: parsed.size,
      price: parsed.hintPrice || 0, message: msg, payloadPreview: parsed.payloadPreview, sourceIp,
    });
    await whRef.update({
      'stats.received': FieldValue.increment(1),
      ...(status === 'rejected' ? { 'stats.rejected': FieldValue.increment(1) } : { 'stats.errors': FieldValue.increment(1) }),
      lastTriggeredAt: now,
      lastAction: `${status.toUpperCase()}: ${msg}`.slice(0, 120),
    }).catch(() => {});
    return { statusCode: err.statusCode || 400, body: { ok: false, status, code: err.code || null, error: msg } };
  }
}

app.post('/api/webhooks/:id/test', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`wh_test:${req.user.uid}`, 15, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid webhook ID.' });
    }
    const snap = await adminDb.collection('webhooks').doc(id).get();
    if (!snap.exists || snap.data().ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Webhook not found.' });
    }
    const wh = snap.data();
    const rawPayload = isPlainObject(req.body?.payload) ? req.body.payload : { action: req.body?.action || 'buy', symbol: req.body?.symbol || wh.defaultSymbol, comment: 'DeltaForge test signal' };
    const parsed = parseWebhookPayload(rawPayload, wh, req);
    // Live webhook test button ALWAYS runs dryRun to prevent accidental real-capital trades!
    const forceDryRun = wh.mode === 'live' || req.body?.dryRun === true;
    const outcome = await dispatchWebhookTrade({
      webhookId: id,
      wh,
      parsed,
      sourceIp: 'ui-test',
      dryRun: forceDryRun,
    });
    res.status(outcome.statusCode).json(outcome.body);
  } catch (err) {
    return handleRouteError(res, err, 'webhooks/test');
  }
});

// Public TradingView / Pine Script alert webhook receiver (authenticated via per-webhook secret token)
app.post(
  '/api/webhooks/tradingview/:webhookId',
  express.text({ type: ['text/plain', 'text/*'], limit: '32kb' }),
  async (req, res) => {
    try {
      const ip = req.ip || 'unknown';
      const webhookId = String(req.params.webhookId || '').trim();
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(webhookId)) {
        return res.status(404).json({ ok: false, error: 'Webhook not found.' });
      }
      if (!checkPublicRateLimit(`wh_ip:${ip}`, 60, 60_000) || !checkPublicRateLimit(`wh_id:${webhookId}`, 30, 60_000)) {
        return res.status(429).json({ ok: false, error: 'Webhook rate limit exceeded.' });
      }

      const snap = await adminDb.collection('webhooks').doc(webhookId).get();
      if (!snap.exists) {
        return res.status(404).json({ ok: false, error: 'Webhook not found.' });
      }
      const wh = snap.data();
      const parsed = parseWebhookPayload(req.body, wh, req);

      if (!verifyWebhookSecret(parsed.providedSecret, wh.secretHash)) {
        await recordWebhookLog(wh.ownerId, {
          webhookId, webhookName: wh.name, status: 'rejected', action: parsed.rawAction,
          symbol: parsed.symbol, mode: wh.mode, env: wh.env,
          message: 'Invalid or missing webhook secret token.',
          payloadPreview: parsed.payloadPreview, sourceIp: ip,
        });
        await adminDb.collection('webhooks').doc(webhookId).update({
          'stats.received': FieldValue.increment(1),
          'stats.rejected': FieldValue.increment(1),
          lastTriggeredAt: new Date().toISOString(),
          lastAction: 'Rejected: invalid secret token',
        }).catch(() => {});
        return res.status(401).json({ ok: false, error: 'Invalid or missing webhook secret token.' });
      }

      if (!wh.enabled) {
        const msg = 'Webhook is currently paused.';
        await recordWebhookLog(wh.ownerId, {
          webhookId, webhookName: wh.name, status: 'ignored', action: parsed.rawAction,
          symbol: parsed.symbol, mode: wh.mode, env: wh.env, message: msg,
          payloadPreview: parsed.payloadPreview, sourceIp: ip,
        });
        return res.status(200).json({ ok: true, status: 'ignored', message: msg });
      }

      const outcome = await dispatchWebhookTrade({ webhookId, wh, parsed, sourceIp: ip, dryRun: false });
      return res.status(outcome.statusCode).json(outcome.body);
    } catch (err) {
      return safeServerError(res, err, 'webhooks/tradingview');
    }
  }
);

// --- Outbound Delta Exchange Trading Bot Webhook Bridge ---

function sanitizeDeltaWebhookForClient(docId, data) {
  return {
    id: docId,
    name: data.name || 'Delta Trading Bot Webhook',
    enabled: Boolean(data.enabled),
    mode: data.mode === 'live' ? 'live' : 'paper',
    env: data.env || 'india_prod',
    maskedUrl: data.maskedUrl || 'https://*.delta.exchange/…',
    messageTemplate: data.messageTemplate || getDefaultDeltaTemplate(),
    strategyIdHint: data.strategyIdHint || '',
    symbolFormat: data.symbolFormat || 'BTCUSD',
    stats: data.stats || { sent: 0, succeeded: 0, failed: 0, dryRuns: 0 },
    lastSentAt: data.lastSentAt || null,
    lastResult: data.lastResult || '',
    createdAt: data.createdAt || '',
    updatedAt: data.updatedAt || '',
  };
}

function parseSymbolFormat(raw) {
  return ['BTCUSD', 'SYMBOL.P', 'DELTAIN:SYMBOL.P'].includes(raw) ? raw : 'BTCUSD';
}

app.get('/api/delta-webhooks', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`dw_list:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb
      .collection('deltaWebhooks')
      .where('ownerId', '==', req.user.uid)
      .limit(MAX_DELTA_WEBHOOKS_PER_USER + 5)
      .get();
    const deltaWebhooks = snap.docs
      .map((d) => sanitizeDeltaWebhookForClient(d.id, d.data()))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    res.json({ deltaWebhooks, defaultTemplate: getDefaultDeltaTemplate() });
  } catch (err) {
    return safeServerError(res, err, 'delta-webhooks/list');
  }
});

app.post('/api/delta-webhooks/preview', requireAuth, (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const template = validateDeltaTemplate(req.body.messageTemplate || '');
    const symbolFormat = parseSymbolFormat(req.body.symbolFormat);
    const symbol = parseStrictSymbol(req.body.symbol, 'BTCUSD') || 'BTCUSD';
    const qty = parseBoundedNumber(req.body.qty, { label: 'Quantity', fallback: 1, min: 1, max: 100000, integer: true });
    const action = req.body.action === 'sell' ? 'sell' : 'buy';
    const env = parseStrictEnv(req.body.env, 'india_prod') || 'india_prod';
    const rendered = renderDeltaWebhookPayload({
      template,
      action,
      symbol,
      symbolFormat,
      qty,
      price: 94250,
      marketPosition: action === 'buy' ? 'long' : 'short',
      timeframe: '15m',
      comment: 'Pine Studio preview',
      env,
    });
    res.json({ ok: true, renderedJson: JSON.stringify(rendered.payloadObj, null, 2), redacted: redactOutboundPayload(rendered.payloadObj) });
  } catch (err) {
    return handleRouteError(res, err, 'delta-webhooks/preview');
  }
});

app.post('/api/delta-webhooks', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`dw_create:${req.user.uid}`, 12, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const {
      name = 'My Delta Trading Bot',
      webhookUrl = '',
      messageTemplate = '',
      mode = 'paper',
      env = 'india_prod',
      symbolFormat = 'BTCUSD',
      confirmLive = false,
    } = req.body;

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Webhook name is required.' });
    }
    const cleanMode = mode === 'live' ? 'live' : mode === 'paper' ? 'paper' : null;
    if (!cleanMode) {
      return res.status(400).json({ error: 'Mode must be "paper" (dry-run) or "live".' });
    }
    if (cleanMode === 'live' && confirmLive !== true) {
      return res.status(400).json({ error: 'Confirm live order forwarding before activating a live Delta Exchange webhook.' });
    }
    const cleanEnv = parseStrictEnv(env, 'india_prod');
    if (!cleanEnv) {
      return res.status(400).json({ error: 'Invalid environment.' });
    }
    let cleanUrl;
    let cleanTemplate;
    try {
      cleanUrl = validateDeltaWebhookUrl(webhookUrl);
      cleanTemplate = validateDeltaTemplate(messageTemplate);
      // Verify the template renders cleanly for a sample buy order
      renderDeltaWebhookPayload({ template: cleanTemplate, action: 'buy', symbol: 'BTCUSD', symbolFormat: parseSymbolFormat(symbolFormat), qty: 1, price: 95000, env: cleanEnv });
    } catch (vErr) {
      return res.status(400).json({ error: vErr.message });
    }

    const id = generateWebhookId();
    const now = new Date().toISOString();
    const docData = {
      ownerId: req.user.uid,
      name: name.trim().slice(0, 80),
      enabled: true,
      mode: cleanMode,
      env: cleanEnv,
      webhookUrl: cleanUrl,
      maskedUrl: maskDeltaWebhookUrl(cleanUrl),
      messageTemplate: cleanTemplate,
      strategyIdHint: extractStrategyIdHint(cleanTemplate),
      symbolFormat: parseSymbolFormat(symbolFormat),
      stats: { sent: 0, succeeded: 0, failed: 0, dryRuns: 0 },
      lastSentAt: null,
      lastResult: cleanMode === 'live' ? 'Armed — live signals will POST to Delta Exchange' : 'Dry-run mode — logs signals without sending to Delta',
      createdAt: now,
      updatedAt: now,
    };

    await adminDb.runTransaction(async (tx) => {
      const qSnap = await tx.get(adminDb.collection('deltaWebhooks').where('ownerId', '==', req.user.uid).limit(MAX_DELTA_WEBHOOKS_PER_USER + 1));
      if (qSnap.size >= MAX_DELTA_WEBHOOKS_PER_USER) {
        throw makeValidationError(`Delta webhook limit reached (${MAX_DELTA_WEBHOOKS_PER_USER}). Delete unused links first.`, 400);
      }
      tx.set(adminDb.collection('deltaWebhooks').doc(id), docData);
    });

    res.json({ ok: true, deltaWebhook: sanitizeDeltaWebhookForClient(id, docData) });
  } catch (err) {
    return handleRouteError(res, err, 'delta-webhooks/create');
  }
});

app.patch('/api/delta-webhooks/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`dw_upd:${req.user.uid}`, 30, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid Delta webhook ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }

    const updates = { updatedAt: new Date().toISOString() };
    if (req.body.name !== undefined) {
      if (typeof req.body.name !== 'string' || !req.body.name.trim()) {
        return res.status(400).json({ error: 'Name must be a non-empty string.' });
      }
      updates.name = req.body.name.trim().slice(0, 80);
    }
    if (req.body.enabled !== undefined) {
      if (typeof req.body.enabled !== 'boolean') {
        return res.status(400).json({ error: 'enabled must be a boolean.' });
      }
      updates.enabled = req.body.enabled;
    }
    if (req.body.mode !== undefined) {
      if (req.body.mode !== 'paper' && req.body.mode !== 'live') {
        return res.status(400).json({ error: 'mode must be "paper" or "live".' });
      }
      if (req.body.mode === 'live' && req.body.confirmLive !== true) {
        return res.status(400).json({ error: 'Explicit live confirmation is required to send real orders to Delta Exchange.' });
      }
      updates.mode = req.body.mode;
    }
    if (req.body.env !== undefined) {
      const cleanEnv = parseStrictEnv(req.body.env, null);
      if (!cleanEnv) return res.status(400).json({ error: 'Invalid environment.' });
      updates.env = cleanEnv;
    }
    if (req.body.symbolFormat !== undefined) {
      updates.symbolFormat = parseSymbolFormat(req.body.symbolFormat);
    }
    if (req.body.webhookUrl !== undefined && String(req.body.webhookUrl).trim()) {
      try {
        const cleanUrl = validateDeltaWebhookUrl(req.body.webhookUrl);
        updates.webhookUrl = cleanUrl;
        updates.maskedUrl = maskDeltaWebhookUrl(cleanUrl);
      } catch (vErr) {
        return res.status(400).json({ error: vErr.message });
      }
    }
    if (req.body.messageTemplate !== undefined) {
      try {
        const cleanTemplate = validateDeltaTemplate(req.body.messageTemplate);
        updates.messageTemplate = cleanTemplate;
        updates.strategyIdHint = extractStrategyIdHint(cleanTemplate);
      } catch (vErr) {
        return res.status(400).json({ error: vErr.message });
      }
    }

    const ref = adminDb.collection('deltaWebhooks').doc(id);
    const updated = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Delta Exchange webhook not found.', 404);
      }
      tx.update(ref, updates);
      return { ...snap.data(), ...updates };
    });

    res.json({ ok: true, deltaWebhook: sanitizeDeltaWebhookForClient(id, updated) });
  } catch (err) {
    return handleRouteError(res, err, 'delta-webhooks/update');
  }
});

app.delete('/api/delta-webhooks/:id', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`dw_del:${req.user.uid}`, 20, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid Delta webhook ID.' });
    }
    const ref = adminDb.collection('deltaWebhooks').doc(id);
    const linkedQuery = adminDb
      .collection('strategies')
      .where('ownerId', '==', req.user.uid)
      .where('deltaWebhookId', '==', id)
      .limit(25);
    const pausedBots = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().ownerId !== req.user.uid) {
        throw makeValidationError('Delta Exchange webhook not found.', 404);
      }
      const linked = await tx.get(linkedQuery);
      const now = new Date().toISOString();
      for (const bDoc of linked.docs) {
        tx.update(bDoc.ref, { status: 'paused', lastSignal: 'Paused: linked Delta Exchange webhook deleted', updatedAt: now });
      }
      tx.delete(ref);
      return linked.size;
    });
    res.json({ ok: true, pausedBots });
  } catch (err) {
    return handleRouteError(res, err, 'delta-webhooks/delete');
  }
});

async function dispatchDeltaBotWebhook({
  ownerId,
  deltaWebhookId,
  action, // 'buy' | 'sell'
  symbol,
  qty,
  price = 0,
  marketPosition = 'flat',
  timeframe = '15m',
  comment = '',
  forceDryRun = false,
  sourceLabel = 'bot',
}) {
  const dwRef = adminDb.collection('deltaWebhooks').doc(deltaWebhookId);
  const dwSnap = await dwRef.get();
  if (!dwSnap.exists || dwSnap.data().ownerId !== ownerId) {
    throw makeValidationError('Linked Delta Exchange webhook link is missing or unauthorized.', 404);
  }
  const dw = dwSnap.data();
  if (!dw.enabled && !forceDryRun) {
    throw makeValidationError(`Delta Exchange webhook "${dw.name}" is paused.`, 400);
  }
  const isDryRun = forceDryRun || dw.mode !== 'live';

  const ctrl = await getControlState(ownerId);
  if (!isDryRun && ctrl.killSwitchActive) {
    throw makeValidationError('Emergency Kill Switch is engaged — outbound webhook blocked.', 400, 'KILL_SWITCH_ACTIVE');
  }

  const rendered = renderDeltaWebhookPayload({
    template: dw.messageTemplate,
    action,
    symbol,
    symbolFormat: dw.symbolFormat || 'BTCUSD',
    qty,
    price,
    marketPosition,
    timeframe,
    comment,
    env: dw.env || 'india_prod',
  });
  const redactedPreview = redactOutboundPayload(rendered.payloadObj);
  const now = new Date().toISOString();

  if (isDryRun) {
    const msg = `[Dry-Run] Would POST ${action.toUpperCase()} ${qty} ${symbol} to ${dw.maskedUrl}`;
    await recordWebhookLog(ownerId, {
      webhookId: deltaWebhookId,
      webhookName: dw.name,
      direction: 'outbound',
      status: 'ignored',
      action: `dryrun_${action}`,
      symbol,
      mode: dw.mode,
      env: dw.env,
      size: qty,
      price,
      message: msg,
      payloadPreview: redactedPreview,
      sourceIp: sourceLabel,
    });
    await dwRef.update({
      'stats.dryRuns': FieldValue.increment(1),
      lastSentAt: now,
      lastResult: msg.slice(0, 160),
    }).catch(() => {});
    return {
      ok: true,
      dryRun: true,
      message: msg,
      renderedPayload: rendered.payloadObj,
    };
  }

  // Re-check Kill Switch & enabled immediately prior to HTTPS POST
  const [freshCtrl, freshDwSnap] = await Promise.all([getControlState(ownerId), dwRef.get()]);
  if (freshCtrl.killSwitchActive) {
    throw makeValidationError('Emergency Kill Switch engaged before webhook send.', 400, 'KILL_SWITCH_ACTIVE');
  }
  if (!freshDwSnap.exists || !freshDwSnap.data().enabled || freshDwSnap.data().mode !== 'live') {
    throw makeValidationError('Delta Exchange webhook paused or switched to dry-run before send.', 409);
  }

  try {
    const httpRes = await sendDeltaWebhookSignal({ url: freshDwSnap.data().webhookUrl, jsonString: rendered.jsonString });
    const status = httpRes.ok ? 'executed' : 'error';
    const msg = httpRes.ok
      ? `Sent ${action.toUpperCase()} ${qty} ${symbol} → Delta HTTP ${httpRes.status} (${httpRes.latencyMs}ms)`
      : `Delta returned HTTP ${httpRes.status}: ${httpRes.responseSnippet || 'rejected'}`;
    await recordWebhookLog(ownerId, {
      webhookId: deltaWebhookId,
      webhookName: dw.name,
      direction: 'outbound',
      status,
      action,
      symbol,
      mode: 'live',
      env: dw.env,
      size: qty,
      price,
      httpStatus: httpRes.status,
      latencyMs: httpRes.latencyMs,
      message: msg,
      payloadPreview: redactedPreview,
      sourceIp: sourceLabel,
    });
    await dwRef.update({
      'stats.sent': FieldValue.increment(1),
      ...(httpRes.ok ? { 'stats.succeeded': FieldValue.increment(1) } : { 'stats.failed': FieldValue.increment(1) }),
      lastSentAt: now,
      lastResult: msg.slice(0, 160),
    }).catch(() => {});

    if (!httpRes.ok) {
      throw makeValidationError(msg, 502);
    }
    return {
      ok: true,
      dryRun: false,
      httpStatus: httpRes.status,
      latencyMs: httpRes.latencyMs,
      responseSnippet: httpRes.responseSnippet,
      message: msg,
      renderedPayload: rendered.payloadObj,
    };
  } catch (err) {
    if (err.statusCode === 502) throw err;
    const msg = err.message || 'Outbound Delta webhook failed.';
    await recordWebhookLog(ownerId, {
      webhookId: deltaWebhookId,
      webhookName: dw.name,
      direction: 'outbound',
      status: 'error',
      action,
      symbol,
      mode: 'live',
      env: dw.env,
      size: qty,
      price,
      message: msg,
      payloadPreview: redactedPreview,
      sourceIp: sourceLabel,
    });
    await dwRef.update({
      'stats.sent': FieldValue.increment(1),
      'stats.failed': FieldValue.increment(1),
      lastSentAt: now,
      lastResult: msg.slice(0, 160),
    }).catch(() => {});
    throw makeValidationError(msg, 502);
  }
}

app.post('/api/delta-webhooks/:id/test', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`dw_test:${req.user.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid Delta webhook ID.' });
    }
    const action = req.body?.action === 'sell' ? 'sell' : 'buy';
    const symbol = parseStrictSymbol(req.body?.symbol, 'BTCUSD') || 'BTCUSD';
    const qty = parseBoundedNumber(req.body?.qty, { label: 'Quantity', fallback: 1, min: 1, max: 100000, integer: true });
    const sendReal = req.body?.sendReal === true;
    const result = await dispatchDeltaBotWebhook({
      ownerId: req.user.uid,
      deltaWebhookId: id,
      action,
      symbol,
      qty,
      price: Number(req.body?.price) || 0,
      marketPosition: action === 'buy' ? 'long' : 'short',
      comment: 'DeltaForge test signal',
      forceDryRun: !sendReal,
      sourceLabel: sendReal ? 'ui-live-test' : 'ui-dry-run',
    });
    res.json(result);
  } catch (err) {
    return handleRouteError(res, err, 'delta-webhooks/test');
  }
});

// --- Market Screener & Signal Scanner ---

app.get('/api/market/screener', async (req, res) => {
  try {
    const ip = req.ip || 'anon';
    if (!checkPublicRateLimit(`screener:${ip}`, 30, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for screener scans.' });
    }
    const cleanEnv = parseStrictEnv(req.query.env, 'india_prod');
    if (!cleanEnv) return res.status(400).json({ error: 'Invalid Delta Exchange environment.' });
    const resolution = req.query.resolution === undefined ? '15m' : req.query.resolution;
    if (!isValidResolution(resolution)) return res.status(400).json({ error: 'Invalid candle resolution.' });
    const cacheKey = `screener:${cleanEnv}:${resolution}`;
    const hit = getCached(cacheKey);
    if (hit) return res.json(hit);

    const tickerPack = await fetchPublicTickers(cleanEnv);
    const top = tickerPack.tickers.slice(0, 10);

    const rows = await Promise.all(
      top.map(async (t) => {
        try {
          const cp = await fetchPublicCandles(t.symbol, resolution, 80, cleanEnv);
          const closes = cp.candles.map((c) => Number(c.close));
          const e9 = ema(closes, 9);
          const e21 = ema(closes, 21);
          const r14 = rsi(closes, 14);
          const a14 = atr(cp.candles, 14);
          const idx = closes.length - 1;
          const lastPrice = closes[idx] || t.close;
          const emaFast = e9[idx];
          const emaSlow = e21[idx];
          const rsiVal = r14[idx] !== null ? Number(r14[idx].toFixed(1)) : 50;
          const atrPct = a14[idx] !== null && lastPrice > 0 ? Number(((a14[idx] / lastPrice) * 100).toFixed(2)) : 0;
          const trend =
            emaFast !== null && emaSlow !== null
              ? emaFast > emaSlow * 1.0008
                ? 'BULLISH'
                : emaFast < emaSlow * 0.9992
                  ? 'BEARISH'
                  : 'NEUTRAL'
              : 'NEUTRAL';
          const fundingPct8h = Number((Number(t.funding_rate || 0) * 100).toFixed(4));
          const annualizedFundingPct = Number((fundingPct8h * 3 * 365).toFixed(1));
          let setup = 'Range';
          if (trend === 'BULLISH' && rsiVal >= 48 && rsiVal <= 68) setup = 'Trend Long';
          else if (trend === 'BEARISH' && rsiVal <= 52 && rsiVal >= 32) setup = 'Trend Short';
          else if (rsiVal < 30) setup = 'Oversold Bounce';
          else if (rsiVal > 70) setup = 'Overbought Fade';

          return {
            symbol: t.symbol,
            price: t.close,
            change24hPct: t.change_24h_pct,
            volumeUsd: Math.round(t.turnover_usd || 0),
            fundingPct8h,
            annualizedFundingPct,
            rsi: rsiVal,
            atrPct,
            trend,
            setup,
            source: cp.source,
          };
        } catch {
          return null;
        }
      })
    );

    const payload = {
      env: cleanEnv,
      resolution,
      source: tickerPack.source,
      rows: rows.filter(Boolean),
      fetchedAt: new Date().toISOString(),
    };
    setCached(cacheKey, payload, 20_000);
    res.json(payload);
  } catch (err) {
    return safeServerError(res, err, 'market/screener');
  }
});

// --- Parameter Sweep Optimizer ---

app.post('/api/backtests/sweep', async (req, res) => {
  try {
    const ip = req.ip || 'anon';
    if (!checkPublicRateLimit(`bt_sweep:${ip}`, 8, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded for parameter sweeps. Please wait a minute.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    const opts = parseBacktestOptions(req.body, { isSweep: true });
    const candlePack = await fetchPublicCandles(opts.symbol, opts.resolution, opts.limit, opts.env);
    const cleanBaseParams = opts.params;
    // Pre-defined smart grids per built-in strategy (max 16 combos for fast response)
    const grids = {
      ema_cross: [
        [5, 13], [7, 21], [9, 21], [9, 34],
        [12, 26], [12, 34], [15, 45], [20, 50],
      ].map(([fastPeriod, slowPeriod]) => ({ ...cleanBaseParams, fastPeriod, slowPeriod })),
      rsi_reversion: [
        [10, 28, 72], [10, 32, 68], [14, 25, 75], [14, 30, 70],
        [14, 35, 65], [21, 30, 70], [21, 35, 65], [7, 25, 75],
      ].map(([rsiPeriod, oversold, overbought]) => ({ ...cleanBaseParams, rsiPeriod, oversold, overbought })),
      supertrend_trend: [
        [7, 2.0], [7, 3.0], [10, 2.2], [10, 3.0],
        [10, 3.6], [14, 2.5], [14, 3.0], [14, 4.0],
      ].map(([atrPeriod, multiplier]) => ({ ...cleanBaseParams, atrPeriod, multiplier })),
      bollinger_breakout: [
        [14, 1.8], [14, 2.2], [20, 1.8], [20, 2.0],
        [20, 2.4], [25, 2.0], [30, 2.0], [30, 2.5],
      ].map(([bbPeriod, stdMult]) => ({ ...cleanBaseParams, bbPeriod, stdMult })),
      macd_momentum: [
        [8, 17, 9], [10, 21, 7], [12, 26, 9], [12, 26, 6],
        [14, 30, 9], [6, 19, 9], [9, 21, 5], [16, 34, 9],
      ].map(([fastPeriod, slowPeriod, signalPeriod]) => ({ ...cleanBaseParams, fastPeriod, slowPeriod, signalPeriod })),
      grid_trading: [
        [20, 2.0], [20, 3.5], [30, 2.5], [30, 3.5],
        [30, 5.0], [45, 3.0], [45, 4.5], [60, 4.0],
      ].map(([lookback, rangePct]) => ({ ...cleanBaseParams, lookback, rangePct })),
    };

    const safeStrategyType = opts.strategyType;
    const combos = grids[safeStrategyType];
    const results = combos.map((p) => {
      const bt = runBacktest({
        candles: candlePack.candles,
        strategyType: safeStrategyType,
        params: p,
        initialCapital: opts.initialCapital,
        positionPct: opts.positionPct,
        leverage: opts.leverage,
        feeBps: opts.feeBps,
        slippageBps: opts.slippageBps,
        direction: opts.direction,
      });
      return {
        params: bt.params,
        totalReturnPct: bt.metrics.totalReturnPct,
        sharpeRatio: bt.metrics.sharpeRatio,
        winRatePct: bt.metrics.winRatePct,
        maxDrawdownPct: bt.metrics.maxDrawdownPct,
        profitFactor: bt.metrics.profitFactor,
        totalTrades: bt.metrics.totalTrades,
        netPnl: bt.metrics.netPnl,
      };
    });

    results.sort((a, b) => b.sharpeRatio - a.sharpeRatio || b.totalReturnPct - a.totalReturnPct);
    res.json({
      ok: true,
      symbol: candlePack.symbol,
      timeframe: candlePack.resolution,
      dataSource: candlePack.source,
      strategyType: safeStrategyType,
      ranked: results,
    });
  } catch (err) {
    return handleRouteError(res, err, 'backtests/sweep');
  }
});

// --- Trades & Risk Audit ---

app.get('/api/trades', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`trades_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb
      .collection('trades')
      .where('ownerId', '==', req.user.uid)
      .orderBy('executedAt', 'desc')
      .limit(100)
      .get();
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json({ trades: list });
  } catch (err) {
    return safeServerError(res, err, 'trades/get');
  }
});

app.get('/api/risk-events', requireAuth, async (req, res) => {
  try {
    if (!checkRateLimit(`risk_get:${req.user.uid}`, 60, 60_000)) {
      return res.status(429).json({ error: 'Rate limit exceeded.' });
    }
    const snap = await adminDb
      .collection('riskEvents')
      .where('ownerId', '==', req.user.uid)
      .orderBy('createdAt', 'desc')
      .limit(100)
      .get();
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.json({ events: list });
  } catch (err) {
    return safeServerError(res, err, 'risk-events/get');
  }
});

// --- Automated Strategy Runner Loop (15s tick) ---

let runnerBusy = false;
const botBackoff = new Map(); // botId -> { count, nextAtMs }
const MAX_BOT_BACKOFF_ENTRIES = 1000;
const MAX_CUSTOM_BOTS_PER_USER_PER_TICK = 2;

const MAX_BOTS_PER_TICK = 20;

function recordBotFailure(botId) {
  const prev = botBackoff.get(botId) || { count: 0, nextAtMs: 0 };
  const count = Math.min(10, prev.count + 1);
  const delaySec = Math.min(600, 15 * Math.pow(2, count));
  botBackoff.delete(botId);
  botBackoff.set(botId, { count, nextAtMs: Date.now() + delaySec * 1000 });
  if (botBackoff.size > MAX_BOT_BACKOFF_ENTRIES) {
    botBackoff.delete(botBackoff.keys().next().value);
  }
  return count;
}

async function evaluateRunningStrategies() {
  if (!adminDb || runnerBusy) return;
  runnerBusy = true;
  try {
    // Fetch up to 100 running bots ordered by lastEvaluatedAt ASC (backed by composite index) and interleave round-robin per owner
    // so one tenant's backed-off or custom_code bots cannot starve other tenants' bots.
    const runningSnap = await adminDb
      .collection('strategies')
      .where('status', '==', 'running')
      .orderBy('lastEvaluatedAt', 'asc')
      .limit(100)
      .get();
    if (runningSnap.empty) return;

    const byOwner = new Map();
    for (const d of runningSnap.docs) {
      const ownerId = d.data().ownerId || '__unknown__';
      if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
      byOwner.get(ownerId).push(d);
    }
    const queue = [];
    let added = true;
    let round = 0;
    while (added) {
      added = false;
      for (const docs of byOwner.values()) {
        if (round < docs.length) {
          queue.push(docs[round]);
          added = true;
        }
      }
      round++;
    }

    const stableParams = (obj) => {
      const clean = isPlainObject(obj) ? obj : {};
      return JSON.stringify(Object.keys(clean).sort().reduce((acc, k) => { acc[k] = clean[k]; return acc; }, Object.create(null)));
    };
    const safeBotUpdate = async (ref, fields, { requireRunning = false } = {}) => {
      await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        if (requireRunning && snap.data().status !== 'running') return;
        tx.update(ref, fields);
      });
    };
    const customRunsByOwner = new Map();
    let evaluatedThisTick = 0;

    for (const doc of queue) {
      if (evaluatedThisTick >= MAX_BOTS_PER_TICK) break;
      const bot = { id: doc.id, ...doc.data() };
      const backoff = botBackoff.get(bot.id);
      if (backoff && Date.now() < backoff.nextAtMs) {
        continue;
      }
      if (bot.strategyType === 'custom_code' && (customRunsByOwner.get(bot.ownerId) || 0) >= MAX_CUSTOM_BOTS_PER_USER_PER_TICK) {
        continue;
      }
      evaluatedThisTick++;
      try {
        const ctrl = await getControlState(bot.ownerId);
        if (ctrl.killSwitchActive) {
          await safeBotUpdate(doc.ref, { status: 'paused', lastSignal: 'Paused: Kill Switch active', updatedAt: new Date().toISOString() }, { requireRunning: true });
          botBackoff.delete(bot.id);
          continue;
        }
        if (bot.mode === 'live' && !isEnvArmed(ctrl, bot.env)) {
          await safeBotUpdate(doc.ref, {
            lastEvaluatedAt: new Date().toISOString(),
            lastSignal: `Holding: LIVE mode not armed for ${bot.env}`.slice(0, 240),
          }, { requireRunning: true });
          botBackoff.delete(bot.id);
          continue;
        }
        const candlePack = await fetchPublicCandles(bot.symbol, bot.timeframe, 120, bot.env);
        // Never allow live bots to trade real money on offline demo candles
        if (bot.mode === 'live' && candlePack.source !== 'delta_live') {
          await safeBotUpdate(doc.ref, {
            lastEvaluatedAt: new Date().toISOString(),
            lastSignal: 'Paused evaluation: live Delta candle feed unavailable (fail closed)',
          }, { requireRunning: true });
          botBackoff.delete(bot.id);
          continue;
        }

        const closedCandles = candlePack.candles.slice(0, -1); // evaluate last CLOSED candle
        if (closedCandles.length < 30) {
          await safeBotUpdate(doc.ref, {
            lastEvaluatedAt: new Date().toISOString(),
            lastSignal: `Waiting for ≥ 30 closed candles (${closedCandles.length} available)`,
          }, { requireRunning: true });
          botBackoff.delete(bot.id);
          continue;
        }

        const latestBar = closedCandles[closedCandles.length - 1];
        let evaluation;
        let customStrategyUpdatedAt = null;
        let customStrategyRevision = null;
        let csRef = null;
        if (bot.strategyType === 'custom_code') {
          const used = customRunsByOwner.get(bot.ownerId) || 0;
          if (used >= MAX_CUSTOM_BOTS_PER_USER_PER_TICK) continue;
          if (!isValidDocId(bot.customStrategyId)) {
            throw new Error('Missing or invalid linked custom strategy ID.');
          }
          csRef = adminDb.collection('customStrategies').doc(bot.customStrategyId);
          const csSnap = await csRef.get();
          if (!csSnap.exists || csSnap.data().ownerId !== bot.ownerId) {
            throw new Error('Linked custom strategy missing or unauthorized.');
          }
          const csData = csSnap.data();
          customStrategyUpdatedAt = csData.updatedAt || null;
          customStrategyRevision = Number.isInteger(csData.revision) ? csData.revision : null;
          customRunsByOwner.set(bot.ownerId, used + 1);
          evaluation = await runCustomStrategyCode({
            code: csData.code,
            language: csData.language || 'javascript',
            candles: closedCandles,
            params: { ...(csData.params || {}), ...(bot.params || {}) },
            timeoutMs: 1200,
            isBot: true,
          });
        } else {
          evaluation = evaluateStrategySeries(bot.strategyType, closedCandles, bot.params);
        }
        botBackoff.delete(bot.id);
        const lastIdx = closedCandles.length - 1;
        const signal = evaluation.signals[lastIdx];
        const reason = evaluation.reasons[lastIdx] || 'No entry trigger on latest closed candle';
        const now = new Date().toISOString();

        if (!signal || bot.lastSignalBarTime === latestBar.time) {
          await safeBotUpdate(doc.ref, {
            lastEvaluatedAt: now,
            lastSignal: (bot.lastSignalBarTime === latestBar.time ? bot.lastSignal : `Watching ${bot.symbol} (${bot.timeframe}) — close ${latestBar.close}`).slice(0, 240),
          }, { requireRunning: true });
          continue;
        }

        // Direction filter (guarded transactionally so paused/reconfigured bots are not overwritten)
        if ((bot.direction === 'long' && signal === 'short') || (bot.direction === 'short' && signal === 'long')) {
          await adminDb.runTransaction(async (tx) => {
            const freshSnap = await tx.get(doc.ref);
            if (!freshSnap.exists) return;
            const fresh = freshSnap.data();
            if (fresh.status !== 'running' || fresh.direction !== bot.direction || fresh.lastSignalBarTime === latestBar.time) return;
            tx.update(doc.ref, {
              lastEvaluatedAt: now,
              lastSignalBarTime: latestBar.time,
              lastSignal: `Filtered ${signal.toUpperCase()} (${bot.direction}-only)`.slice(0, 240),
            });
          });
          continue;
        }

        // Atomically claim this bar signal and snapshot fresh bot settings inside a transaction
        const claim = await adminDb.runTransaction(async (tx) => {
          const [freshSnap, csTxSnap] = csRef
            ? await Promise.all([tx.get(doc.ref), tx.get(csRef)])
            : [await tx.get(doc.ref), null];
          if (!freshSnap.exists) return { skip: true };
          const fresh = freshSnap.data();
          if (fresh.status !== 'running') return { skip: true };
          if (
            fresh.strategyType !== bot.strategyType ||
            (fresh.customStrategyId || '') !== (bot.customStrategyId || '') ||
            fresh.mode !== bot.mode ||
            (fresh.deltaWebhookId || '') !== (bot.deltaWebhookId || '') ||
            fresh.env !== bot.env ||
            fresh.symbol !== bot.symbol ||
            fresh.direction !== bot.direction ||
            stableParams(fresh.params) !== stableParams(bot.params)
          ) {
            return { skip: true };
          }
          if (csRef) {
            if (!csTxSnap?.exists || csTxSnap.data().ownerId !== bot.ownerId) {
              return { skip: true };
            }
            const csTxData = csTxSnap.data();
            const csTxRev = Number.isInteger(csTxData.revision) ? csTxData.revision : null;
            if (csTxRev !== customStrategyRevision || (csTxData.updatedAt || null) !== customStrategyUpdatedAt) {
              return { skip: true };
            }
          }
          if (fresh.lastSignalBarTime === latestBar.time) return { skip: true };
          tx.update(doc.ref, {
            lastEvaluatedAt: now,
            lastSignalBarTime: latestBar.time,
            lastSignal: `Submitting ${signal.toUpperCase()} @ ${latestBar.close}…`.slice(0, 240),
          });
          return { skip: false, fresh };
        });
        if (claim.skip) continue;
        const freshBot = claim.fresh;

        // Resolve verified email for single-operator DELTA_OPERATOR_EMAIL bots when running unattended
        let botUser = null;
        if (freshBot.mode === 'live' && ENV_OPERATOR_KEY && ENV_OPERATOR_EMAIL && adminAuth) {
          try {
            const uRec = await adminAuth.getUser(bot.ownerId);
            if (!uRec.disabled) {
              botUser = { uid: uRec.uid, email: uRec.email || null, emailVerified: Boolean(uRec.emailVerified) };
            }
          } catch {}
        }

        const deterministicCid = `df_${crypto.createHash('sha256').update(`${bot.id}:${latestBar.time}`).digest('hex').slice(0, 24)}`;
        if (freshBot.mode === 'webhook') {
          if (!freshBot.deltaWebhookId || !/^[a-zA-Z0-9_-]{8,64}$/.test(freshBot.deltaWebhookId)) {
            throw new Error('Missing or invalid linked Delta Exchange webhook ID.');
          }
          const dwSnapCheck = await adminDb.collection('deltaWebhooks').doc(freshBot.deltaWebhookId).get();
          const dwCheck = dwSnapCheck.exists ? dwSnapCheck.data() : null;
          if (!dwCheck || dwCheck.ownerId !== bot.ownerId) {
            throw new Error('Linked Delta Exchange webhook missing or unauthorized.');
          }
          if (dwCheck.mode === 'live' && candlePack.source !== 'delta_live') {
            await safeBotUpdate(doc.ref, {
              lastEvaluatedAt: now,
              lastSignal: 'Paused webhook send: live Delta candle feed unavailable (fail closed)',
            }, { requireRunning: true });
            continue;
          }
          // Determine side + market position for Delta Exchange Trading Bot webhook
          let whAction;
          let nextBotSide = freshBot.lastBotSide || '';
          let marketPos = 'flat';
          if (signal === 'close') {
            if (freshBot.lastBotSide === 'long') {
              whAction = 'sell';
              nextBotSide = '';
              marketPos = 'flat';
            } else if (freshBot.lastBotSide === 'short') {
              whAction = 'buy';
              nextBotSide = '';
              marketPos = 'flat';
            } else {
              await safeBotUpdate(doc.ref, {
                lastEvaluatedAt: now,
                lastSignalBarTime: latestBar.time,
                lastSignal: `Skipped CLOSE @ ${latestBar.close} (no tracked open webhook position)`,
              });
              continue;
            }
          } else {
            whAction = signal === 'long' ? 'buy' : 'sell';
            nextBotSide = signal === 'long' ? 'long' : 'short';
            marketPos = nextBotSide;
          }
          const whOut = await dispatchDeltaBotWebhook({
            ownerId: bot.ownerId,
            deltaWebhookId: freshBot.deltaWebhookId,
            action: whAction,
            symbol: freshBot.symbol,
            qty: freshBot.orderSize,
            price: latestBar.close,
            marketPosition: marketPos,
            timeframe: freshBot.timeframe,
            comment: `[${freshBot.name || bot.name}] ${reason}`,
            sourceLabel: `bot:${bot.id.slice(0, 12)}`,
          });
          await safeBotUpdate(doc.ref, {
            lastEvaluatedAt: now,
            lastSignalBarTime: latestBar.time,
            lastBotSide: nextBotSide,
            lastSignal: `${whOut.dryRun ? 'Dry-Run' : 'Webhook'} ${signal.toUpperCase()} @ ${latestBar.close} — ${reason}`.slice(0, 240),
            'stats.signals': FieldValue.increment(1),
            'stats.trades': FieldValue.increment(1),
            updatedAt: now,
          });
          continue;
        }
        if (signal === 'close') {
          if (freshBot.mode === 'paper') {
            try {
              await executeTradeOrder({
                ownerId: bot.ownerId,
                user: botUser,
                mode: 'paper',
                env: freshBot.env,
                symbol: freshBot.symbol,
                closeExistingPaper: true,
                source: 'bot',
                strategyId: bot.id,
                reason: `[${freshBot.name || bot.name}] ${reason}`,
              });
            } catch (closeErr) {
              if (closeErr.statusCode !== 404) throw closeErr;
            }
          } else {
            await executeLiveClosePosition({
              ownerId: bot.ownerId,
              user: botUser,
              env: freshBot.env,
              symbol: freshBot.symbol,
              source: 'bot',
              strategyId: bot.id,
              reason: `[${freshBot.name || bot.name}] ${reason}`,
              clientOrderIdOverride: deterministicCid,
            });
          }
          await safeBotUpdate(doc.ref, {
            lastEvaluatedAt: now,
            lastSignalBarTime: latestBar.time,
            lastSignal: `Exit signal CLOSE @ ${latestBar.close} — ${reason}`.slice(0, 240),
            'stats.signals': FieldValue.increment(1),
            updatedAt: now,
          });
          continue;
        }
        const side = signal === 'long' ? 'buy' : 'sell';
        await executeTradeOrder({
          ownerId: bot.ownerId,
          user: botUser,
          mode: freshBot.mode,
          env: freshBot.env,
          symbol: freshBot.symbol,
          side,
          orderType: 'market_order',
          size: freshBot.orderSize,
          leverage: freshBot.leverage,
          source: 'bot',
          strategyId: bot.id,
          reason: `[${freshBot.name || bot.name}] ${reason}`,
          clientOrderIdOverride: deterministicCid,
          expectedBotSnapshot: {
            strategyType: freshBot.strategyType,
            customStrategyId: freshBot.customStrategyId || '',
            direction: freshBot.direction,
            paramsHash: stableParams(freshBot.params),
            customStrategyUpdatedAt,
            customStrategyRevision,
          },
        });

        await safeBotUpdate(doc.ref, {
          lastEvaluatedAt: now,
          lastSignalBarTime: latestBar.time,
          lastSignal: `Executed ${signal.toUpperCase()} @ ${latestBar.close} — ${reason}`.slice(0, 240),
          'stats.signals': FieldValue.increment(1),
          'stats.trades': FieldValue.increment(1),
          updatedAt: now,
        });
      } catch (botErr) {
        const failCount = recordBotFailure(bot.id);
        const autoPause = bot.strategyType === 'custom_code' && failCount >= 5;
        if (autoPause) botBackoff.delete(bot.id);
        await safeBotUpdate(doc.ref, {
          ...(autoPause ? { status: 'paused' } : {}),
          lastEvaluatedAt: new Date().toISOString(),
          lastSignal: `${autoPause ? 'Auto-paused (5 consecutive errors): ' : 'Blocked/Error: '}${botErr.message}`.slice(0, 230),
          'stats.errors': FieldValue.increment(1),
        }, { requireRunning: true }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('Strategy runner tick warning:', err.message);
  } finally {
    runnerBusy = false;
  }
}

setInterval(evaluateRunningStrategies, 15_000).unref();

// --- Static Frontend Serving ---

const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use((err, req, res, _next) => {
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Malformed JSON request body.' });
  }
  console.error('Unhandled API error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`DeltaForge listening on http://localhost:${port}`);
});
