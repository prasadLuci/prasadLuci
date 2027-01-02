import { evaluateStrategySeries, getStrategyMeta } from './strategies.js';

/**
 * Runs an event-driven backtest over historical OHLCV candles with taker fees, slippage,
 * leverage, stop-loss, take-profit, and intrabar liquidation awareness.
 */
export function runBacktest({
  candles,
  strategyType = 'ema_cross',
  customName = '',
  params = {},
  precomputedEval = null,
  initialCapital = 10000,
  positionPct = 25,
  leverage = 5,
  feeBps = 5, // 0.05% Delta Futures taker fee
  slippageBps = 2,
  allowShort = true,
  direction = 'both', // 'both' | 'long' | 'short'
}) {
  if (!Array.isArray(candles) || candles.length < 30) {
    throw new Error('At least 30 historical candles are required to run a backtest.');
  }

  const meta = strategyType === 'custom_code' ? { name: customName || 'Custom Code Strategy' } : getStrategyMeta(strategyType);
  const evaluation = precomputedEval || evaluateStrategySeries(strategyType, candles, params);
  const resolved = evaluation.params || params || {};

  const capitalStart = Math.max(100, Number(initialCapital) || 10000);
  const lev = Math.max(1, Math.min(50, Number(leverage) || 5));
  const allocPct = Math.max(5, Math.min(100, Number(positionPct) || 25)) / 100;
  const feeRate = Math.max(0, Number(feeBps) || 0) / 10000;
  const slipRate = Math.max(0, Number(slippageBps) || 0) / 10000;
  const slPct = Number(resolved.stopLossPct || 0) / 100;
  const tpPct = Number(resolved.takeProfitPct || 0) / 100;
  const allowLong = direction !== 'short';
  const canShort = allowShort && direction !== 'long';

  let equity = capitalStart;
  let peakEquity = capitalStart;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  let totalFees = 0;
  let position = null; // { side, entryPrice, qty, margin, entryTime, entryIndex, entryFee, stopPrice, targetPrice, reason }
  const trades = [];
  const equityCurve = [];
  const markers = [];

  function closePosition(bar, exitRawPrice, exitReason) {
    const exitPrice = position.side === 'long' ? exitRawPrice * (1 - slipRate) : exitRawPrice * (1 + slipRate);
    const notionalExit = exitPrice * position.qty;
    const exitFee = notionalExit * feeRate;
    const rawPnl =
      position.side === 'long'
        ? (exitPrice - position.entryPrice) * position.qty
        : (position.entryPrice - exitPrice) * position.qty;
    const netPnl = rawPnl - position.entryFee - exitFee;
    totalFees += exitFee;
    equity = Math.max(0, equity + rawPnl - exitFee);

    trades.push({
      id: trades.length + 1,
      side: position.side,
      entryTime: position.entryTime,
      exitTime: bar.time,
      entryPrice: Number(position.entryPrice.toFixed(4)),
      exitPrice: Number(exitPrice.toFixed(4)),
      qty: Number(position.qty.toFixed(6)),
      notional: Number((position.entryPrice * position.qty).toFixed(2)),
      fees: Number((position.entryFee + exitFee).toFixed(2)),
      pnl: Number(netPnl.toFixed(2)),
      returnPct: Number(((netPnl / Math.max(position.margin, 1)) * 100).toFixed(2)),
      entryReason: position.reason,
      exitReason,
      barsHeld: bar.time - position.entryTime,
    });
    markers.push({
      time: bar.time,
      type: 'exit',
      side: position.side,
      price: Number(exitPrice.toFixed(4)),
      label: exitReason,
      pnl: Number(netPnl.toFixed(2)),
    });
    position = null;
  }

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];

    // 1. Check intrabar SL / TP / liquidation before considering new signals
    if (position) {
      if (position.side === 'long') {
        if (position.stopPrice && bar.low <= position.stopPrice) {
          closePosition(bar, position.stopPrice, 'Stop Loss');
        } else if (position.targetPrice && bar.high >= position.targetPrice) {
          closePosition(bar, position.targetPrice, 'Take Profit');
        }
      } else {
        if (position.stopPrice && bar.high >= position.stopPrice) {
          closePosition(bar, position.stopPrice, 'Stop Loss');
        } else if (position.targetPrice && bar.low <= position.targetPrice) {
          closePosition(bar, position.targetPrice, 'Take Profit');
        }
      }
    }

    // 2. Evaluate strategy signal on candle close
    const sig = evaluation.signals[i];
    if (sig && equity > 10) {
      if (sig === 'close') {
        if (position) {
          closePosition(bar, bar.close, evaluation.reasons[i] || 'Strategy Exit');
        }
      } else if (sig === 'long' && allowLong) {
        if (position && position.side === 'short') {
          closePosition(bar, bar.close, 'Signal Flip');
        }
        if (!position) {
          const entryPrice = bar.close * (1 + slipRate);
          const margin = equity * allocPct;
          const notional = margin * lev;
          const qty = notional / entryPrice;
          const entryFee = notional * feeRate;
          equity = Math.max(0, equity - entryFee);
          totalFees += entryFee;
          position = {
            side: 'long',
            entryPrice,
            qty,
            margin,
            entryFee,
            entryTime: bar.time,
            entryIndex: i,
            stopPrice: slPct > 0 ? entryPrice * (1 - slPct) : null,
            targetPrice: tpPct > 0 ? entryPrice * (1 + tpPct) : null,
            reason: evaluation.reasons[i] || 'Strategy Entry',
          };
          markers.push({
            time: bar.time,
            type: 'entry',
            side: 'long',
            price: Number(entryPrice.toFixed(4)),
            label: 'LONG',
          });
        }
      } else if (sig === 'short' && canShort) {
        if (position && position.side === 'long') {
          closePosition(bar, bar.close, 'Signal Flip');
        }
        if (!position) {
          const entryPrice = bar.close * (1 - slipRate);
          const margin = equity * allocPct;
          const notional = margin * lev;
          const qty = notional / entryPrice;
          const entryFee = notional * feeRate;
          equity = Math.max(0, equity - entryFee);
          totalFees += entryFee;
          position = {
            side: 'short',
            entryPrice,
            qty,
            margin,
            entryFee,
            entryTime: bar.time,
            entryIndex: i,
            stopPrice: slPct > 0 ? entryPrice * (1 + slPct) : null,
            targetPrice: tpPct > 0 ? entryPrice * (1 - tpPct) : null,
            reason: evaluation.reasons[i] || 'Strategy Entry',
          };
          markers.push({
            time: bar.time,
            type: 'entry',
            side: 'short',
            price: Number(entryPrice.toFixed(4)),
            label: 'SHORT',
          });
        }
      }
    }

    // 3. Mark-to-market equity
    let mtm = equity;
    if (position) {
      const unreal =
        position.side === 'long'
          ? (bar.close - position.entryPrice) * position.qty
          : (position.entryPrice - bar.close) * position.qty;
      mtm = Math.max(0, equity + unreal);
    }

    if (mtm > peakEquity) peakEquity = mtm;
    const ddUsd = peakEquity - mtm;
    const ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    equityCurve.push({
      time: bar.time,
      equity: Number(mtm.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(2)),
    });
  }

  // Close open position at end of window so metrics reflect realized performance
  if (position) {
    closePosition(candles[candles.length - 1], candles[candles.length - 1].close, 'End of Window');
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
  const netPnl = equity - capitalStart;
  const totalReturnPct = (netPnl / capitalStart) * 100;

  // Bar-level Sharpe & Sortino estimates
  const barReturns = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    if (prev > 0) barReturns.push((equityCurve[i].equity - prev) / prev);
  }
  const meanRet = barReturns.length ? barReturns.reduce((a, b) => a + b, 0) / barReturns.length : 0;
  const variance = barReturns.length
    ? barReturns.reduce((a, r) => a + (r - meanRet) ** 2, 0) / barReturns.length
    : 0;
  const stdRet = Math.sqrt(variance);
  const downReturns = barReturns.filter((r) => r < 0);
  const downVar = downReturns.length ? downReturns.reduce((a, r) => a + r * r, 0) / barReturns.length : 0;
  const downStd = Math.sqrt(downVar);
  const stepSec = candles.length > 1 ? Math.max(60, candles[1].time - candles[0].time) : 900;
  const barsPerYear = (365 * 86400) / stepSec;
  const sharpe = stdRet > 1e-12 ? (meanRet / stdRet) * Math.sqrt(barsPerYear) : 0;
  const sortino = downStd > 1e-12 ? (meanRet / downStd) * Math.sqrt(barsPerYear) : 0;

  // Buy & hold baseline
  const firstClose = candles[0].close;
  const lastClose = candles[candles.length - 1].close;
  const buyHoldPct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;

  return {
    strategyType,
    strategyName: meta.name,
    params: resolved,
    metrics: {
      initialCapital: Number(capitalStart.toFixed(2)),
      finalEquity: Number(equity.toFixed(2)),
      netPnl: Number(netPnl.toFixed(2)),
      totalReturnPct: Number(totalReturnPct.toFixed(2)),
      buyHoldReturnPct: Number(buyHoldPct.toFixed(2)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      maxDrawdownUsd: Number(maxDrawdownUsd.toFixed(2)),
      winRatePct: trades.length ? Number(((wins.length / trades.length) * 100).toFixed(2)) : 0,
      profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
      sharpeRatio: Number(Math.max(-20, Math.min(20, sharpe)).toFixed(2)),
      sortinoRatio: Number(Math.max(-20, Math.min(20, sortino)).toFixed(2)),
      totalTrades: trades.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      avgWin: wins.length ? Number((grossProfit / wins.length).toFixed(2)) : 0,
      avgLoss: losses.length ? Number((-grossLoss / losses.length).toFixed(2)) : 0,
      totalFees: Number(totalFees.toFixed(2)),
    },
    equityCurve,
    markers: markers.slice(-120),
    trades: trades.slice(-200),
    overlays: evaluation.overlays,
  };
}
