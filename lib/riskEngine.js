/**
 * Deterministic pre-trade risk gate enforced before EVERY paper or live order.
 */

export const DEFAULT_RISK_LIMITS = {
  maxOrderNotionalUsd: 5000,
  maxOpenPositions: 5,
  maxDailyLossUsd: 500,
  maxLeverage: 20,
  cooldownSeconds: 10,
};

export function evaluateRiskGate({
  order,
  mode, // 'paper' | 'live'
  killSwitchActive = false,
  liveArmed = false,
  hasVerifiedLiveKey = false,
  openPositionsCount = 0,
  dailyRealizedPnlUsd = 0,
  lastOrderTimestampMs = 0,
  limits = {},
}) {
  const cfg = { ...DEFAULT_RISK_LIMITS, ...limits };
  const now = Date.now();
  const size = Number(order.size || 0);
  const price = Number(order.price || 0);
  const leverage = Number(order.leverage || 1);
  const contractValue = Number(order.contractValue || 1);
  const notionalUsd = size * contractValue * (price > 0 ? price : 1);

  if (killSwitchActive) {
    return { approved: false, code: 'KILL_SWITCH_ACTIVE', reason: 'Emergency Kill Switch is engaged. Disengage to resume trading.' };
  }

  if (mode === 'live') {
    if (!liveArmed) {
      return {
        approved: false,
        code: 'LIVE_NOT_ARMED',
        reason: 'Live execution is disarmed. Explicitly arm LIVE mode in the header bar before placing real Delta Exchange orders.',
      };
    }
    if (!hasVerifiedLiveKey) {
      return {
        approved: false,
        code: 'NO_VERIFIED_KEY',
        reason: 'No verified Delta Exchange API key is connected for the selected environment.',
      };
    }
  }

  if (!Number.isFinite(size) || size <= 0) {
    return { approved: false, code: 'INVALID_SIZE', reason: 'Order size must be a positive number of contracts.' };
  }

  if (!order.reduceOnly && leverage > cfg.maxLeverage) {
    return {
      approved: false,
      code: 'LEVERAGE_CAP',
      reason: `Requested leverage (${leverage}x) exceeds your configured max cap (${cfg.maxLeverage}x).`,
    };
  }

  if (!order.reduceOnly && dailyRealizedPnlUsd <= -Math.abs(cfg.maxDailyLossUsd)) {
    return {
      approved: false,
      code: 'DAILY_LOSS_BREAKER',
      reason: `Daily loss circuit breaker triggered (PnL ${dailyRealizedPnlUsd.toFixed(2)} <= -${Math.abs(cfg.maxDailyLossUsd).toFixed(2)}).`,
    };
  }

  if (!order.reduceOnly && openPositionsCount >= cfg.maxOpenPositions) {
    return {
      approved: false,
      code: 'MAX_POSITIONS',
      reason: `Open position limit reached (${openPositionsCount}/${cfg.maxOpenPositions}). Close a position or raise the cap.`,
    };
  }

  if (price > 0 && notionalUsd > cfg.maxOrderNotionalUsd && !order.reduceOnly) {
    return {
      approved: false,
      code: 'NOTIONAL_CAP',
      reason: `Order notional ($${notionalUsd.toFixed(0)}) exceeds max allowed order size ($${cfg.maxOrderNotionalUsd}).`,
    };
  }

  if ((order.source === 'bot' || order.source === 'webhook') && !order.reduceOnly && lastOrderTimestampMs > 0) {
    const elapsedSec = (now - lastOrderTimestampMs) / 1000;
    if (elapsedSec < cfg.cooldownSeconds) {
      return {
        approved: false,
        code: 'COOLDOWN_ACTIVE',
        reason: `Order cooldown active (${(cfg.cooldownSeconds - elapsedSec).toFixed(1)}s remaining).`,
      };
    }
  }

  return {
    approved: true,
    code: 'APPROVED',
    reason: mode === 'live' ? 'Passed all pre-trade risk checks for LIVE execution.' : 'Passed all pre-trade risk checks for PAPER simulation.',
    notionalUsd: Number(notionalUsd.toFixed(2)),
  };
}
