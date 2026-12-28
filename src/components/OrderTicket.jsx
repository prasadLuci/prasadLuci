import React, { useState, useEffect } from 'react';
import { apiRequest } from '../api.js';

export function OrderTicket({
  symbol,
  ticker,
  env,
  mode,
  liveArmed,
  killSwitchActive,
  hasKeyForEnv,
  ensureSignedIn,
  onExecuted,
  notify,
}) {
  const [side, setSide] = useState('buy');
  const [orderType, setOrderType] = useState('market_order');
  const [size, setSize] = useState(5);
  const [limitPrice, setLimitPrice] = useState('');
  const [leverage, setLeverage] = useState(5);
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showCalc, setShowCalc] = useState(false);
  const [calcEquity, setCalcEquity] = useState(10000);
  const [calcRiskPct, setCalcRiskPct] = useState(1.0);

  const marketPrice = Number(ticker?.close || ticker?.mark_price || 0);
  const contractVal = Number(ticker?.contract_value || 1);

  useEffect(() => {
    if (orderType === 'limit_order' && !limitPrice && marketPrice > 0) {
      setLimitPrice(String(marketPrice));
    }
  }, [orderType, marketPrice, limitPrice]);

  const refPrice = orderType === 'limit_order' && Number(limitPrice) > 0 ? Number(limitPrice) : marketPrice;
  const notional = Number(size || 0) * contractVal * refPrice;
  const marginReq = leverage > 0 ? notional / leverage : notional;
  const estFee = notional * 0.0005;
  const estLiqPrice =
    refPrice > 0 && leverage > 1
      ? side === 'buy'
        ? refPrice * (1 - 0.9 / leverage)
        : refPrice * (1 + 0.9 / leverage)
      : null;

  const slNum = Number(stopLoss || 0);
  const tpNum = Number(takeProfit || 0);
  const stopDist = slNum > 0 && refPrice > 0 ? Math.abs(refPrice - slNum) : 0;
  const targetDist = tpNum > 0 && refPrice > 0 ? Math.abs(tpNum - refPrice) : 0;
  const riskUsd = (Math.max(10, Number(calcEquity) || 0) * Math.max(0.1, Number(calcRiskPct) || 0)) / 100;
  const calcContracts = stopDist > 0 && contractVal > 0 ? Math.max(1, Math.floor(riskUsd / (stopDist * contractVal))) : 0;
  const rrRatio = stopDist > 0 && targetDist > 0 ? targetDist / stopDist : 0;

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const ok = await ensureSignedIn();
      if (!ok) {
        setSubmitting(false);
        return;
      }
      const res = await apiRequest('/api/orders/place', {
        method: 'POST',
        requireAuth: true,
        body: {
          mode,
          env,
          symbol,
          side,
          orderType,
          size: Number(size),
          limitPrice: orderType === 'limit_order' ? Number(limitPrice) : undefined,
          leverage: Number(leverage),
          reduceOnly,
          stopLoss: stopLoss ? Number(stopLoss) : null,
          takeProfit: takeProfit ? Number(takeProfit) : null,
          reason: `Manual ${orderType === 'limit_order' ? 'Limit' : 'Market'} ticket`,
        },
      });
      notify(
        `${mode === 'live' ? 'LIVE' : 'PAPER'} ${side.toUpperCase()} ${size} ${symbol} ${res.fill?.action || 'submitted'} @ ${res.trade?.price || refPrice}`,
        'success'
      );
      setStopLoss('');
      setTakeProfit('');
      onExecuted?.();
    } catch (err) {
      notify(err.hint ? `${err.message} (${err.hint})` : err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h3 className="panel-title">Order Ticket</h3>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button type="button" className="btn btn-sm" style={{ padding: '2px 7px', fontSize: 10.5 }} onClick={() => setShowCalc((v) => !v)}>
            {showCalc ? 'Hide Calc' : 'Risk Calc'}
          </button>
          <span className={mode === 'live' ? 'tag live-mode' : 'tag paper'}>
            {mode === 'live' ? 'LIVE DELTA' : 'PAPER SIM'}
          </span>
        </div>
      </div>
      <form className="panel-body" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="side-tabs">
          <button type="button" className={`side-tab long ${side === 'buy' ? 'active' : ''}`} onClick={() => setSide('buy')}>
            Buy / Long
          </button>
          <button type="button" className={`side-tab short ${side === 'sell' ? 'active' : ''}`} onClick={() => setSide('sell')}>
            Sell / Short
          </button>
        </div>

        <div className="field">
          <label htmlFor="order-type">Order Type</label>
          <select id="order-type" className="select" value={orderType} onChange={(e) => setOrderType(e.target.value)}>
            <option value="market_order">Market Order</option>
            <option value="limit_order">Limit Order</option>
          </select>
        </div>

        {orderType === 'limit_order' && (
          <div className="field">
            <label htmlFor="limit-price">Limit Price ({symbol})</label>
            <input
              id="limit-price"
              type="number"
              step="any"
              className="input mono"
              value={limitPrice}
              onChange={(e) => setLimitPrice(e.target.value)}
              required
            />
          </div>
        )}

        <div className="field">
          <label htmlFor="order-size">Contracts (1 = {contractVal} {symbol.replace(/USD.*|INR.*/, '')})</label>
          <input
            id="order-size"
            type="number"
            min="1"
            step="1"
            className="input mono"
            value={size}
            onChange={(e) => setSize(e.target.value)}
            required
          />
          <div className="quick-sizes">
            {[1, 5, 10, 25, 50].map((q) => (
              <button key={q} type="button" className="quick-chip" onClick={() => setSize(q)}>
                {q}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <label htmlFor="order-lev">Leverage</label>
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--accent)' }}>{leverage}x</span>
          </div>
          <input
            id="order-lev"
            type="range"
            min="1"
            max="50"
            value={leverage}
            onChange={(e) => setLeverage(Number(e.target.value))}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="order-sl">Stop Loss (opt)</label>
            <input id="order-sl" type="number" step="any" className="input mono" placeholder="SL price" value={stopLoss} onChange={(e) => setStopLoss(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="order-tp">Take Profit (opt)</label>
            <input id="order-tp" type="number" step="any" className="input mono" placeholder="TP price" value={takeProfit} onChange={(e) => setTakeProfit(e.target.value)} />
          </div>
        </div>

        {showCalc && (
          <div className="risk-calc-box">
            <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', color: 'var(--accent)' }}>
              POSITION SIZE CALCULATOR
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <div className="field">
                <label htmlFor="calc-eq">Equity ($)</label>
                <input id="calc-eq" type="number" className="input mono" style={{ padding: '4px 6px', fontSize: 11.5 }} value={calcEquity} onChange={(e) => setCalcEquity(Number(e.target.value))} />
              </div>
              <div className="field">
                <label htmlFor="calc-rk">Risk %</label>
                <input id="calc-rk" type="number" step="0.1" min="0.1" max="20" className="input mono" style={{ padding: '4px 6px', fontSize: 11.5 }} value={calcRiskPct} onChange={(e) => setCalcRiskPct(Number(e.target.value))} />
              </div>
            </div>
            <div style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Max Risk Amount</span>
                <span className="mono warn-text">${riskUsd.toFixed(2)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Suggested Size</span>
                <span className="mono">{calcContracts > 0 ? `${calcContracts} contracts` : 'Enter SL price'}</span>
              </div>
              {rrRatio > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span className="muted">Risk / Reward</span>
                  <span className="mono pos">1 : {rrRatio.toFixed(2)}</span>
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-sm btn-accent"
              disabled={calcContracts <= 0}
              onClick={() => setSize(calcContracts)}
            >
              Apply {calcContracts > 0 ? `${calcContracts} ` : ''}Contracts
            </button>
          </div>
        )}

        <label className="checkbox-row">
          <input type="checkbox" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} />
          <span>Reduce-only order</span>
        </label>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="muted">Est. Notional</span>
            <span className="mono">${notional.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="muted">Margin Required</span>
            <span className="mono">${marginReq.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="muted">Est. Taker Fee (0.05%)</span>
            <span className="mono">${estFee.toFixed(2)}</span>
          </div>
          {estLiqPrice && (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="muted">Est. Liquidation</span>
              <span className="mono warn-text">{estLiqPrice.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
            </div>
          )}
        </div>

        {mode === 'live' && (!liveArmed || !hasKeyForEnv) && (
          <div className="banner warn" style={{ fontSize: 11, padding: '6px 8px' }}>
            {!hasKeyForEnv
              ? 'Connect a verified Delta API key in API Keys before live orders.'
              : 'Live mode is disarmed. Arm it in the top bar first.'}
          </div>
        )}

        {killSwitchActive && (
          <div className="banner danger" style={{ fontSize: 11, padding: '6px 8px' }}>
            Emergency Kill Switch is engaged. Orders are blocked.
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || killSwitchActive}
          className={`btn ${side === 'buy' ? 'btn-long' : 'btn-short'}`}
          style={{ width: '100%', padding: '9px 12px' }}
        >
          {submitting
            ? 'Submitting…'
            : `${side === 'buy' ? 'Buy / Long' : 'Sell / Short'} ${symbol} (${mode === 'live' ? 'LIVE' : 'PAPER'})`}
        </button>
      </form>
    </div>
  );
}
