import crypto from 'node:crypto';

export const WEBHOOK_SECRET_PREFIX = 'dfwh_';
export const MAX_WEBHOOKS_PER_USER = 15;
const SYMBOL_REGEX = /^[A-Z0-9_-]{3,24}$/;

export function generateWebhookId() {
  return crypto.randomBytes(16).toString('base64url');
}

export function generateWebhookSecret() {
  return `${WEBHOOK_SECRET_PREFIX}${crypto.randomBytes(20).toString('hex')}`;
}

export function hashWebhookSecret(secret) {
  return crypto.createHash('sha256').update(String(secret || '')).digest('hex');
}

export function verifyWebhookSecret(provided, storedHash) {
  if (typeof provided !== 'string' || !provided.trim() || typeof storedHash !== 'string' || storedHash.length !== 64) {
    return false;
  }
  const actualBuf = Buffer.from(hashWebhookSecret(provided.trim()), 'hex');
  const expectedBuf = Buffer.from(storedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function getSecretHint(secret) {
  const s = String(secret || '');
  return s.length > 6 ? `…${s.slice(-4)}` : '••••';
}

/**
 * Normalizes TradingView ticker placeholders such as:
 * - "BINANCE:BTCUSDT.P" -> "BTCUSD"
 * - "DELTA:ETHUSD" -> "ETHUSD"
 * - "SOLUSDT" -> "SOLUSD"
 * - "BTCUSD.P" -> "BTCUSD"
 */
export function normalizeWebhookSymbol(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim().toUpperCase();
  if (!s || s.includes('{{')) return '';
  if (s.includes(':')) s = s.split(':').pop() || '';
  s = s.replace(/\.P$/i, '').replace(/PERP$/i, '').replace(/[-_/]/g, '');
  if (/^[A-Z0-9]{2,12}USDT$/.test(s)) {
    s = s.slice(0, -1); // Map USDT TradingView pairs to Delta USD perpetual naming
  }
  return SYMBOL_REGEX.test(s) ? s : '';
}

export function redactWebhookPayload(rawPayload) {
  if (rawPayload === null || rawPayload === undefined) return '';
  if (typeof rawPayload === 'string') {
    return rawPayload
      .replace(/(["']?(?:secret|passphrase|token|apiKey|api_key|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',&}]+)/gi, '$1[REDACTED]')
      .slice(0, 400);
  }
  if (typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
    const clean = Object.create(null);
    for (const [k, v] of Object.entries(rawPayload).slice(0, 20)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (/^(secret|passphrase|token|apikey|api_key|authorization)$/i.test(k)) {
        clean[k] = '[REDACTED]';
      } else if (typeof v === 'string') {
        clean[k] = v.slice(0, 120);
      } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
        clean[k] = v;
      }
    }
    try {
      return JSON.stringify(clean).slice(0, 400);
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Parses TradingView JSON or plain-text webhook payloads into a normalized trade intent.
 */
export function parseWebhookPayload(body, webhookConfig, req) {
  let payload = {};
  let rawText = '';

  if (typeof body === 'string') {
    rawText = body.trim();
    if (rawText.startsWith('{') && rawText.endsWith('}')) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed;
        }
      } catch {
        // Fallback to plain-text parsing below
      }
    }
  } else if (body && typeof body === 'object' && !Array.isArray(body)) {
    payload = body;
  }

  // Extract secret from X-Webhook-Secret header or JSON body only (never URL query strings to avoid access-log leakage)
  const headerSecret = req?.get ? req.get('x-webhook-secret') || req.get('X-Webhook-Secret') || '' : '';
  const bodySecret =
    (typeof payload.secret === 'string' && payload.secret) ||
    (typeof payload.passphrase === 'string' && payload.passphrase) ||
    (typeof payload.token === 'string' && payload.token) ||
    '';
  const providedSecret = (headerSecret || bodySecret || '').trim();

  // Extract action / side
  let rawAction =
    payload.action ?? payload.side ?? payload.signal ?? payload.order_action ?? payload.event ?? '';
  if (!rawAction && rawText && !rawText.startsWith('{')) {
    const token = rawText.split(/[\s,;]+/)[0] || '';
    rawAction = token;
  }
  const normAction = String(rawAction || '').trim().toLowerCase();

  let intent = null; // 'buy' | 'sell' | 'close'
  if (['buy', 'long', 'enter_long', 'open_long', 'bull'].includes(normAction)) {
    intent = 'buy';
  } else if (['sell', 'short', 'enter_short', 'open_short', 'bear'].includes(normAction)) {
    intent = 'sell';
  } else if (['close', 'exit', 'flat', 'close_long', 'close_short', 'close_all', 'exit_long', 'exit_short', 'squareoff'].includes(normAction)) {
    intent = 'close';
  }

  // Resolve symbol
  const defaultSym = normalizeWebhookSymbol(webhookConfig?.defaultSymbol || 'BTCUSD') || 'BTCUSD';
  let symbol = defaultSym;
  const payloadSym = payload.symbol ?? payload.ticker ?? payload.market ?? '';
  if (webhookConfig?.allowSymbolOverride && payloadSym) {
    const normSym = normalizeWebhookSymbol(String(payloadSym));
    if (normSym) symbol = normSym;
  } else if (!payloadSym && rawText && !rawText.startsWith('{') && webhookConfig?.allowSymbolOverride) {
    const parts = rawText.split(/[\s,;]+/);
    if (parts[1]) {
      const normSym = normalizeWebhookSymbol(parts[1]);
      if (normSym) symbol = normSym;
    }
  }

  // Resolve size
  const defaultSize = Math.max(1, Math.min(100000, Math.round(Number(webhookConfig?.defaultOrderSize) || 1)));
  let size = defaultSize;
  const rawSize = payload.size ?? payload.qty ?? payload.contracts ?? payload.quantity;
  if (webhookConfig?.allowSizeOverride && rawSize !== undefined && rawSize !== null && rawSize !== '') {
    const n = Number(rawSize);
    if (Number.isInteger(n) && n >= 1 && n <= 100000) size = n;
  }

  const leverage = Math.max(1, Math.min(100, Math.round(Number(webhookConfig?.defaultLeverage) || 5)));
  const rawPrice = payload.price ?? payload.close;
  const hintPrice = rawPrice !== undefined && Number.isFinite(Number(rawPrice)) && Number(rawPrice) > 0 ? Number(rawPrice) : null;
  const comment = String(payload.comment || payload.message || payload.strategy || '').trim().slice(0, 140);
  const alertKey = String(payload.alert_id || payload.idempotency_key || payload.bar_time || payload.time || '').trim().slice(0, 80);

  return {
    providedSecret,
    intent,
    rawAction: normAction.slice(0, 32) || 'unknown',
    symbol,
    size,
    leverage,
    hintPrice,
    comment,
    alertKey,
    payloadPreview: redactWebhookPayload(Object.keys(payload).length ? payload : rawText),
  };
}

export function buildPublicWebhookUrl(req, webhookId) {
  const xfProto = req?.get ? String(req.get('x-forwarded-proto') || '').split(',')[0].trim() : '';
  const xfHost = req?.get ? String(req.get('x-forwarded-host') || '').split(',')[0].trim() : '';
  const host = xfHost || (req?.get ? req.get('host') : '') || 'localhost:8080';
  const proto = xfProto || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  // Avoid leaking internal untrusted host characters
  const safeHost = /^[a-zA-Z0-9.:-]+$/.test(host) ? host : 'deltaforge-algo.cloud.run';
  const safeProto = proto === 'http' || proto === 'https' ? proto : 'https';
  return `${safeProto}://${safeHost}/api/webhooks/tradingview/${encodeURIComponent(webhookId)}`;
}
