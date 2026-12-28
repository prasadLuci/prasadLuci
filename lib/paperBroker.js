/**
 * Paper trading account & matching helpers (simulated INR/USD perpetuals ledger).
 * Clearly separated from live Delta Exchange execution; all state is persisted in Firestore
 * by server.js via firebase-admin.
 */

export const DEFAULT_PAPER_EQUITY = 25000;
export const PAPER_TAKER_FEE_RATE = 0.0005; // 0.05%

export function createInitialPaperAccount(ownerId) {
  return {
    ownerId,
    cashBalance: DEFAULT_PAPER_EQUITY,
    realizedPnl: 0,
    totalFees: 0,
    dailyRealizedPnl: 0,
    dailyResetDate: new Date().toISOString().slice(0, 10),
    positions: [], // [{ symbol, productId, side, size, contractValue, entryPrice, leverage, margin, stopLoss, takeProfit, openedAt }]
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeDailyPnl(account) {
  const today = new Date().toISOString().slice(0, 10);
  if (account.dailyResetDate !== today) {
    return { ...account, dailyResetDate: today, dailyRealizedPnl: 0 };
  }
  return account;
}

export function applyPaperOrder(accountInput, {
  symbol,
  productId = 0,
  side, // 'buy' | 'sell'
  size,
  fillPrice,
  contractValue = 1,
  leverage = 5,
  reduceOnly = false,
  stopLoss = null,
  takeProfit = null,
}) {
  const account = normalizeDailyPnl({
    ...accountInput,
    positions: Array.isArray(accountInput.positions) ? accountInput.positions.map((p) => ({ ...p })) : [],
  });

  const qtyContracts = Math.max(1, Math.round(Number(size)));
  const cv = Number(contractValue) > 0 ? Number(contractValue) : 1;
  const price = Number(fillPrice);
  const lev = Math.max(1, Math.min(100, Number(leverage) || 5));
  const orderSide = String(side).toLowerCase() === 'sell' ? 'sell' : 'buy';
  const orderDir = orderSide === 'buy' ? 'long' : 'short';

  if (!Number.isFinite(price) || price <= 0 || price > 1e9) {
    throw new Error('Invalid paper execution price (must be finite and between 0 and 1e9).');
  }

  const existingIdx = account.positions.findIndex((p) => p.symbol === symbol);
  const existing = existingIdx >= 0 ? account.positions[existingIdx] : null;
  const notional = qtyContracts * cv * price;
  const fee = Number((notional * PAPER_TAKER_FEE_RATE).toFixed(4));
  if (!Number.isFinite(notional) || !Number.isFinite(fee)) {
    throw new Error('Paper order notional or fee overflowed; order rejected.');
  }

  let realizedDelta = 0;
  let action = 'opened';

  if (existing && existing.side !== orderDir) {
    // Closing or reversing
    const closeQty = Math.min(existing.size, qtyContracts);
    const closeUnits = closeQty * cv;
    const rawPnl =
      existing.side === 'long'
        ? (price - existing.entryPrice) * closeUnits
        : (existing.entryPrice - price) * closeUnits;
    realizedDelta = Number(rawPnl.toFixed(4));
    const marginReleased = existing.margin * (closeQty / existing.size);

    account.cashBalance = Number((account.cashBalance + marginReleased + realizedDelta - fee).toFixed(4));
    account.realizedPnl = Number((account.realizedPnl + realizedDelta).toFixed(4));
    account.dailyRealizedPnl = Number((account.dailyRealizedPnl + realizedDelta - fee).toFixed(4));
    account.totalFees = Number((account.totalFees + fee).toFixed(4));

    const remaining = existing.size - closeQty;
    if (remaining > 0) {
      existing.size = remaining;
      existing.margin = Number((existing.margin - marginReleased).toFixed(4));
      action = 'reduced';
    } else {
      account.positions.splice(existingIdx, 1);
      action = 'closed';
    }

    const overflow = qtyContracts - closeQty;
    if (overflow > 0 && !reduceOnly) {
      const openNotional = overflow * cv * price;
      const openMargin = Number((openNotional / lev).toFixed(4));
      if (account.cashBalance < openMargin) {
        throw new Error(`Insufficient paper cash balance ($${account.cashBalance.toFixed(2)}) for reversal margin ($${openMargin.toFixed(2)}).`);
      }
      account.cashBalance = Number((account.cashBalance - openMargin).toFixed(4));
      account.positions.push({
        symbol,
        productId,
        side: orderDir,
        size: overflow,
        contractValue: cv,
        entryPrice: price,
        leverage: lev,
        margin: openMargin,
        stopLoss: stopLoss ? Number(stopLoss) : null,
        takeProfit: takeProfit ? Number(takeProfit) : null,
        openedAt: new Date().toISOString(),
      });
      action = 'reversed';
    }
  } else if (existing && existing.side === orderDir) {
    if (reduceOnly) {
      throw new Error(`Cannot add to ${existing.side} ${symbol} position with reduce-only enabled.`);
    }
    const addMargin = Number((notional / lev).toFixed(4));
    if (account.cashBalance < addMargin + fee) {
      throw new Error(`Insufficient paper margin ($${account.cashBalance.toFixed(2)}) — requires $${(addMargin + fee).toFixed(2)}.`);
    }
    const totalSize = existing.size + qtyContracts;
    const weightedEntry =
      (existing.entryPrice * existing.size + price * qtyContracts) / totalSize;
    existing.entryPrice = Number(weightedEntry.toFixed(6));
    existing.size = totalSize;
    existing.margin = Number((existing.margin + addMargin).toFixed(4));
    existing.leverage = lev;
    if (stopLoss) existing.stopLoss = Number(stopLoss);
    if (takeProfit) existing.takeProfit = Number(takeProfit);
    account.cashBalance = Number((account.cashBalance - addMargin - fee).toFixed(4));
    account.totalFees = Number((account.totalFees + fee).toFixed(4));
    account.dailyRealizedPnl = Number((account.dailyRealizedPnl - fee).toFixed(4));
    action = 'increased';
  } else {
    if (reduceOnly) {
      throw new Error(`No open ${symbol} position to reduce.`);
    }
    const marginReq = Number((notional / lev).toFixed(4));
    if (account.cashBalance < marginReq + fee) {
      throw new Error(`Insufficient paper balance ($${account.cashBalance.toFixed(2)}) — requires $${(marginReq + fee).toFixed(2)} margin + fee.`);
    }
    account.cashBalance = Number((account.cashBalance - marginReq - fee).toFixed(4));
    account.totalFees = Number((account.totalFees + fee).toFixed(4));
    account.dailyRealizedPnl = Number((account.dailyRealizedPnl - fee).toFixed(4));
    account.positions.push({
      symbol,
      productId,
      side: orderDir,
      size: qtyContracts,
      contractValue: cv,
      entryPrice: price,
      leverage: lev,
      margin: marginReq,
      stopLoss: stopLoss ? Number(stopLoss) : null,
      takeProfit: takeProfit ? Number(takeProfit) : null,
      openedAt: new Date().toISOString(),
    });
    action = 'opened';
  }

  if (
    !Number.isFinite(realizedDelta) ||
    !Number.isFinite(account.cashBalance) ||
    !Number.isFinite(account.realizedPnl) ||
    !Number.isFinite(account.dailyRealizedPnl) ||
    !Number.isFinite(account.totalFees)
  ) {
    throw new Error('Paper account calculation overflowed; order rejected.');
  }

  account.updatedAt = new Date().toISOString();
  return {
    account,
    fill: {
      symbol,
      side: orderSide,
      size: qtyContracts,
      contractValue: cv,
      price,
      notional: Number(notional.toFixed(2)),
      fee,
      realizedPnl: realizedDelta,
      action,
      executedAt: account.updatedAt,
    },
  };
}

export function enrichPaperPositions(positions = [], tickerMap = {}) {
  let totalMargin = 0;
  let totalUnrealized = 0;
  const enriched = positions.map((pos) => {
    const t = tickerMap[pos.symbol];
    const mark = t ? Number(t.mark_price || t.close || pos.entryPrice) : Number(pos.entryPrice);
    const units = Number(pos.size) * Number(pos.contractValue || 1);
    const unreal =
      pos.side === 'long'
        ? (mark - Number(pos.entryPrice)) * units
        : (Number(pos.entryPrice) - mark) * units;
    const roe = pos.margin > 0 ? (unreal / pos.margin) * 100 : 0;
    totalMargin += Number(pos.margin || 0);
    totalUnrealized += unreal;
    return {
      ...pos,
      markPrice: mark,
      unrealizedPnl: Number(unreal.toFixed(2)),
      roePct: Number(roe.toFixed(2)),
    };
  });
  return { positions: enriched, totalMargin: Number(totalMargin.toFixed(2)), totalUnrealized: Number(totalUnrealized.toFixed(2)) };
}
