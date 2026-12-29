import crypto from 'node:crypto';

export const DELTA_ENVIRONMENTS = {
  india_prod: {
    id: 'india_prod',
    label: 'India Production',
    shortLabel: 'IN PROD',
    restUrl: 'https://api.india.delta.exchange',
    wsUrl: 'wss://socket.india.delta.exchange',
    portalUrl: 'https://www.delta.exchange',
    apiMgmtUrl: 'https://www.delta.exchange/app/account/manageapikeys',
    settlementNote: 'INR-settled perpetuals, options & spot (Indian IP whitelist required)',
    isTestnet: false,
  },
  india_testnet: {
    id: 'india_testnet',
    label: 'India Demo (Testnet)',
    shortLabel: 'TESTNET',
    restUrl: 'https://cdn-ind.testnet.deltaex.org',
    wsUrl: 'wss://socket-ind.testnet.deltaex.org',
    portalUrl: 'https://demo.delta.exchange',
    apiMgmtUrl: 'https://demo.delta.exchange/app/account/manageapikeys',
    settlementNote: 'Paper funds on Delta Demo — separate demo API keys required',
    isTestnet: true,
  },
  global_prod: {
    id: 'global_prod',
    label: 'Global Production',
    shortLabel: 'GLOBAL',
    restUrl: 'https://api.delta.exchange',
    wsUrl: 'wss://socket.delta.exchange',
    portalUrl: 'https://global.delta.exchange',
    apiMgmtUrl: 'https://global.delta.exchange/app/account/manageapikeys',
    settlementNote: 'USDT/USD-settled global derivatives (Global API keys only)',
    isTestnet: false,
  },
};

export const RESOLUTION_SECONDS = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14400,
  '6h': 21600,
  '12h': 43200,
  '1d': 86400,
  '1w': 604800,
};

const DEFAULT_TIMEOUT_MS = 8000;
const USER_AGENT = 'DeltaForge-Algo/1.0 (Node.js)';

export function isValidEnv(envId) {
  return typeof envId === 'string' && Object.hasOwn(DELTA_ENVIRONMENTS, envId);
}

export function getEnvironment(envId = 'india_prod') {
  return isValidEnv(envId) ? DELTA_ENVIRONMENTS[envId] : DELTA_ENVIRONMENTS.india_prod;
}

/**
 * Computes Delta Exchange API v2 HMAC-SHA256 hex signature.
 * Prehash: METHOD + timestamp(seconds) + requestPath + queryString + bodyString
 */
export function signDeltaRequest({ method, timestamp, path, queryString = '', bodyString = '', apiSecret }) {
  if (!apiSecret) {
    throw new Error('Missing API secret for signing request.');
  }
  const prehash = `${String(method).toUpperCase()}${timestamp}${path}${queryString}${bodyString}`;
  return crypto.createHmac('sha256', apiSecret).update(prehash).digest('hex');
}

export function buildQueryString(params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!entries.length) return '';
  const search = new URLSearchParams();
  for (const [k, v] of entries) {
    search.append(k, String(v));
  }
  return `?${search.toString()}`;
}

export function classifyDeltaError(status, payload, rawError) {
  const errObj = payload?.error || {};
  const code = String(errObj.code || errObj.error || payload?.code || '').toLowerCase();
  const message =
    errObj.message ||
    payload?.message ||
    rawError?.message ||
    `Delta Exchange request failed (${status || 'network'})`;
  const context = errObj.context || {};

  if (code.includes('ip_not_whitelisted') || message.toLowerCase().includes('ip not whitelisted')) {
    const clientIp = context.client_ip || context.ip || null;
    return {
      code: 'IP_NOT_WHITELISTED',
      message: clientIp
        ? `Outgoing IP ${clientIp} is not whitelisted for this API key. Add it in Delta API Management (India keys require Indian IPs unless institutional).`
        : 'Outgoing IP is not whitelisted for this API key. Update IP whitelist in Delta API Management.',
      clientIp,
      hint: 'Verify IPv4/IPv6 whitelist rules or test with Delta Demo (Testnet).',
      raw: errObj,
    };
  }
  if (code.includes('expired_signature') || message.toLowerCase().includes('signatureexpired')) {
    return {
      code: 'SIGNATURE_EXPIRED',
      message: 'Request signature expired (Delta enforces a 5-second timestamp window). Check server clock sync.',
      hint: 'Ensure host clock is synced via NTP and latency is under 5 seconds.',
      raw: errObj,
    };
  }
  if (code.includes('invalid_api_key') || code.includes('api_key') || status === 401) {
    return {
      code: 'INVALID_API_KEY',
      message: 'API key was rejected or does not match the selected environment (India Prod vs Testnet vs Global).',
      hint: 'Confirm you selected the exact environment where the key was generated.',
      raw: errObj,
    };
  }
  if (code.includes('signature_mismatch') || code.includes('invalid_signature')) {
    return {
      code: 'SIGNATURE_MISMATCH',
      message: 'HMAC-SHA256 signature mismatch. Double-check the API Secret.',
      hint: 'Copy the API Secret again without leading or trailing whitespace.',
      raw: errObj,
    };
  }
  if (code.includes('unauthorized') || code.includes('forbidden') || code.includes('permission') || status === 403) {
    return {
      code: 'PERMISSION_DENIED',
      message: message || 'API key lacks required permissions (Read Data or Trading).',
      hint: 'Enable Read Data / Trading permissions in Delta Exchange API Management.',
      raw: errObj,
    };
  }
  if (status === 429 || code.includes('rate_limit')) {
    return {
      code: 'RATE_LIMITED',
      message: 'Delta Exchange API rate limit exceeded. Backing off before retrying.',
      hint: 'Reduce polling frequency or pause excess strategies.',
      raw: errObj,
    };
  }
  if (code.includes('insufficient_margin')) {
    return {
      code: 'INSUFFICIENT_MARGIN',
      message: 'Insufficient available margin on Delta Exchange for this order.',
      hint: 'Reduce contract size, adjust leverage, or deposit margin.',
      raw: errObj,
    };
  }
  return {
    code: code ? code.toUpperCase() : `HTTP_${status || 'NETWORK'}`,
    message,
    hint: status ? null : 'Outbound connection to Delta Exchange timed out or was blocked.',
    raw: errObj,
  };
}

export class DeltaApiError extends Error {
  constructor(classified, status = 0) {
    super(classified.message);
    this.name = 'DeltaApiError';
    this.code = classified.code;
    this.status = status;
    this.hint = classified.hint || null;
    this.clientIp = classified.clientIp || null;
    this.raw = classified.raw || null;
  }
}

export class DeltaClient {
  constructor({ env = 'india_prod', apiKey = '', apiSecret = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.env = getEnvironment(env);
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.timeoutMs = timeoutMs;
  }

  async request({ method = 'GET', path, params = {}, body = undefined, authenticated = false } = {}) {
    const upperMethod = method.toUpperCase();
    const queryString = buildQueryString(params);
    const bodyString = body !== undefined && body !== null ? JSON.stringify(body) : '';
    const url = `${this.env.restUrl}${path}${queryString}`;

    const headers = {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    };

    if (bodyString) {
      headers['Content-Type'] = 'application/json';
    }

    if (authenticated) {
      if (!this.apiKey || !this.apiSecret) {
        throw new DeltaApiError(
          { code: 'MISSING_CREDENTIALS', message: 'API key and secret are required for authenticated Delta Exchange calls.' },
          401
        );
      }
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = signDeltaRequest({
        method: upperMethod,
        timestamp,
        path,
        queryString,
        bodyString,
        apiSecret: this.apiSecret,
      });
      headers['api-key'] = this.apiKey;
      headers['timestamp'] = timestamp;
      headers['signature'] = signature;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(url, {
        method: upperMethod,
        headers,
        body: bodyString || undefined,
        signal: controller.signal,
        ...(authenticated ? { redirect: 'error' } : {}),
      });

      const text = await res.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : {};
      } catch {
        payload = { message: text.slice(0, 300) };
      }

      if (!res.ok || payload?.success === false) {
        const classified = classifyDeltaError(res.status, payload);
        throw new DeltaApiError(classified, res.status);
      }

      return payload;
    } catch (err) {
      if (err instanceof DeltaApiError) throw err;
      const msg = err?.name === 'AbortError' ? `Delta Exchange timeout after ${this.timeoutMs}ms` : err?.message || 'Network failure';
      throw new DeltaApiError(classifyDeltaError(0, null, new Error(msg)), 0);
    } finally {
      clearTimeout(timer);
    }
  }

  // --- Public Market Data ---

  async getProducts(params = {}) {
    const data = await this.request({ method: 'GET', path: '/v2/products', params });
    return data.result || [];
  }

  async getTickers(params = {}) {
    const data = await this.request({ method: 'GET', path: '/v2/tickers', params });
    return data.result || [];
  }

  async getTicker(symbol) {
    const data = await this.request({ method: 'GET', path: `/v2/tickers/${encodeURIComponent(symbol)}` });
    return data.result || null;
  }

  async getOrderbook(symbol, depth = 15) {
    const data = await this.request({
      method: 'GET',
      path: `/v2/l2orderbook/${encodeURIComponent(symbol)}`,
      params: { depth },
    });
    return data.result || null;
  }

  async getCandles({ symbol, resolution = '15m', start, end, limit = 250 }) {
    const step = Object.hasOwn(RESOLUTION_SECONDS, resolution) ? RESOLUTION_SECONDS[resolution] : 900;
    const nowSec = Math.floor(Date.now() / 1000);
    const endSec = end ? Number(end) : nowSec;
    const startSec = start ? Number(start) : endSec - Math.min(limit, 2000) * step;

    const data = await this.request({
      method: 'GET',
      path: '/v2/history/candles',
      params: {
        resolution,
        symbol,
        start: startSec,
        end: endSec,
      },
    });
    const rows = Array.isArray(data.result) ? data.result : [];
    return rows
      .map((c) => ({
        time: Number(c.time),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0),
      }))
      .sort((a, b) => a.time - b.time);
  }

  // --- Authenticated Account & Trading ---

  async getWalletBalances() {
    const data = await this.request({ method: 'GET', path: '/v2/wallet/balances', authenticated: true });
    return data.result || [];
  }

  async getPositions() {
    const data = await this.request({ method: 'GET', path: '/v2/positions/margined', authenticated: true });
    return data.result || [];
  }

  async getOpenOrders(params = { states: 'open,pending' }) {
    const data = await this.request({ method: 'GET', path: '/v2/orders', params, authenticated: true });
    return data.result || [];
  }

  async getOpenOrdersPage(params = { states: 'open,pending', page_size: 100 }) {
    const data = await this.request({ method: 'GET', path: '/v2/orders', params, authenticated: true });
    return {
      result: Array.isArray(data.result) ? data.result : null,
      meta: data.meta || {},
    };
  }

  async getOrderHistory(params = { page_size: 50 }) {
    const data = await this.request({ method: 'GET', path: '/v2/orders/history', params, authenticated: true });
    return data.result || [];
  }

  async getFills(params = { page_size: 50 }) {
    const data = await this.request({ method: 'GET', path: '/v2/fills', params, authenticated: true });
    return data.result || [];
  }

  async getFillsPage(params = { page_size: 100 }) {
    const data = await this.request({ method: 'GET', path: '/v2/fills', params, authenticated: true });
    return {
      result: Array.isArray(data.result) ? data.result : null,
      meta: data.meta || {},
    };
  }

  async setLeverage(productId, leverage) {
    const data = await this.request({
      method: 'POST',
      path: `/v2/products/${encodeURIComponent(productId)}/orders/leverage`,
      body: { leverage: String(leverage) },
      authenticated: true,
    });
    return data.result || data;
  }

  async placeOrder({
    productId,
    productSymbol,
    size,
    side,
    orderType = 'market_order',
    limitPrice,
    stopPrice,
    reduceOnly = false,
    postOnly = false,
    timeInForce,
    bracketStopLossPrice,
    bracketTakeProfitPrice,
    clientOrderId,
  }) {
    const numSize = Number(size);
    if (!Number.isFinite(numSize) || numSize < 1) {
      throw new Error('Order size must be a positive finite integer >= 1.');
    }
    const cleanSide = String(side || '').trim().toLowerCase();
    if (cleanSide !== 'buy' && cleanSide !== 'sell') {
      throw new Error('Order side must be "buy" or "sell".');
    }
    const body = {
      size: Math.round(numSize),
      side: cleanSide,
      order_type: orderType,
      reduce_only: Boolean(reduceOnly),
    };

    if (productId) body.product_id = Number(productId);
    else if (productSymbol) body.product_symbol = String(productSymbol);

    if (orderType === 'limit_order' && limitPrice !== undefined && limitPrice !== '') {
      body.limit_price = String(limitPrice);
      body.post_only = Boolean(postOnly);
      if (timeInForce) body.time_in_force = timeInForce;
    }
    if (stopPrice !== undefined && stopPrice !== '') {
      body.stop_price = String(stopPrice);
    }
    if (bracketStopLossPrice) {
      body.bracket_stop_loss_price = String(bracketStopLossPrice);
    }
    if (bracketTakeProfitPrice) {
      body.bracket_take_profit_price = String(bracketTakeProfitPrice);
    }
    if (clientOrderId) {
      body.client_order_id = String(clientOrderId).slice(0, 32);
    }

    const data = await this.request({
      method: 'POST',
      path: '/v2/orders',
      body,
      authenticated: true,
    });
    return data.result || data;
  }

  async cancelOrder({ id, productId }) {
    const data = await this.request({
      method: 'DELETE',
      path: '/v2/orders',
      body: { id: Number(id), product_id: Number(productId) },
      authenticated: true,
    });
    return data.result || data;
  }

  async cancelAllOrders({ productId, contractTypes } = {}) {
    const body = {};
    if (productId) body.product_id = Number(productId);
    if (contractTypes) body.contract_types = contractTypes;
    const data = await this.request({
      method: 'DELETE',
      path: '/v2/orders/all',
      body,
      authenticated: true,
    });
    return data.result || data;
  }

  /**
   * Verifies credentials read-only first, returning normalized capability metadata.
   */
  async verifyCredentials() {
    const startedAt = Date.now();
    const balances = await this.getWalletBalances();
    const latencyMs = Date.now() - startedAt;

    let canReadPositions = false;
    let canReadOrders = false;
    let positionError = null;
    try {
      await this.getPositions();
      canReadPositions = true;
    } catch (err) {
      positionError = err.message;
    }
    try {
      await this.getOpenOrders({ states: 'open,pending' });
      canReadOrders = true;
    } catch {
      canReadOrders = false;
    }

    const nonZeroBalances = (Array.isArray(balances) ? balances : [])
      .filter((b) => Number(b.balance || 0) !== 0 || ['USD', 'USDT', 'INR', 'DETO'].includes(String(b.asset_symbol || '').toUpperCase()))
      .slice(0, 10)
      .map((b) => ({
        asset: b.asset_symbol || b.asset?.symbol || 'USD',
        balance: Number(b.balance || 0),
        available: Number(b.available_balance || 0),
        marginBlocked: Number(b.order_margin || 0) + Number(b.position_margin || 0),
      }));

    return {
      verified: true,
      env: this.env.id,
      latencyMs,
      permissions: {
        readWallet: true,
        readPositions: canReadPositions,
        readOrders: canReadOrders,
        tradingNote: 'Trading permission is verified on order placement (not tested destructively).',
      },
      positionError,
      balances: nonZeroBalances,
      verifiedAt: new Date().toISOString(),
    };
  }
}
