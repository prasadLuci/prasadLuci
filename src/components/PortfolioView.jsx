import React, { useState, useEffect, useRef } from 'react';
import { apiRequest } from '../api.js';

export function PortfolioView({
  env,
  paperAccount,
  trades,
  riskEvents,
  hasKeyForEnv,
  user,
  ensureSignedIn,
  refreshData,
  notify,
}) {
  const [liveData, setLiveData] = useState(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState(null);
  const [resetAmt, setResetAmt] = useState(25000);
  const reqSeqRef = useRef(0);
  const prevUidRef = useRef(user?.uid || null);
  const prevEnvRef = useRef(env);

  useEffect(() => {
    const nextUid = user?.uid || null;
    const uidEnded = prevUidRef.current !== null && prevUidRef.current !== nextUid;
    const envChanged = prevEnvRef.current !== env;
    prevUidRef.current = nextUid;
    prevEnvRef.current = env;
    if (envChanged || uidEnded) {
      reqSeqRef.current += 1;
      setLiveData(null);
      setLiveError(null);
      setLoadingLive(false);
    }
  }, [env, user?.uid]);

  async function loadLiveAccount() {
    const seq = ++reqSeqRef.current;
    setLoadingLive(true);
    setLiveError(null);
    try {
      const ok = await ensureSignedIn();
      if (!ok || seq !== reqSeqRef.current) {
        if (seq === reqSeqRef.current) setLoadingLive(false);
        return;
      }
      const data = await apiRequest(`/api/live/account?env=${encodeURIComponent(env)}`, { requireAuth: true });
      if (seq === reqSeqRef.current) setLiveData(data);
    } catch (err) {
      if (seq === reqSeqRef.current) {
        setLiveError(err.message);
        notify(err.message, 'error');
      }
    } finally {
      if (seq === reqSeqRef.current) setLoadingLive(false);
    }
  }

  async function cancelLiveOrder(order) {
    const seq = reqSeqRef.current;
    try {
      await apiRequest('/api/live/cancel-order', {
        method: 'POST',
        requireAuth: true,
        body: { env, orderId: order.id, productId: order.product_id },
      });
      if (seq !== reqSeqRef.current) return;
      notify(`Cancelled order #${order.id}`, 'success');
      await loadLiveAccount();
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      notify(err.message, 'error');
    }
  }

  async function resetPaper() {
    const seq = reqSeqRef.current;
    try {
      const ok = await ensureSignedIn();
      if (!ok || seq !== reqSeqRef.current) return;
      const res = await apiRequest('/api/paper/reset', {
        method: 'POST',
        requireAuth: true,
        body: { cashBalance: Number(resetAmt) || 25000 },
      });
      if (seq !== reqSeqRef.current) return;
      notify(`Paper account reset to $${Number(res.cashBalance ?? resetAmt).toLocaleString()}.`, 'success');
      await refreshData();
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      notify(err.message, 'error');
    }
  }

  async function closePaperPos(symbol) {
    const seq = reqSeqRef.current;
    try {
      await apiRequest('/api/orders/close-position', {
        method: 'POST',
        requireAuth: true,
        body: { symbol, mode: 'paper', env },
      });
      if (seq !== reqSeqRef.current) return;
      notify(`Closed paper position ${symbol}.`, 'success');
      await refreshData();
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      notify(err.message, 'error');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Paper Simulation Ledger</h3>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="number" className="input mono" style={{ width: 105, padding: '4px 6px', fontSize: 11.5 }} value={resetAmt} onChange={(e) => setResetAmt(e.target.value)} />
            <button type="button" className="btn btn-sm" onClick={resetPaper}>Reset Balance</button>
          </div>
        </div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="kpi-grid">
            <div className="kpi-card">
              <span className="kpi-label">Total Equity</span>
              <span className="kpi-val">${Number(paperAccount?.totalEquity ?? paperAccount?.cashBalance ?? 25000).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Available Cash</span>
              <span className="kpi-val">${Number(paperAccount?.cashBalance ?? 25000).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Unrealized PnL</span>
              <span className={`kpi-val ${(paperAccount?.totalUnrealized || 0) >= 0 ? 'pos' : 'neg'}`}>
                {(paperAccount?.totalUnrealized || 0) >= 0 ? '+' : ''}${Number(paperAccount?.totalUnrealized || 0).toFixed(2)}
              </span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Realized PnL</span>
              <span className={`kpi-val ${(paperAccount?.realizedPnl || 0) >= 0 ? 'pos' : 'neg'}`}>
                {(paperAccount?.realizedPnl || 0) >= 0 ? '+' : ''}${Number(paperAccount?.realizedPnl || 0).toFixed(2)}
              </span>
            </div>
          </div>

          <div className="table-wrap">
            {(!paperAccount?.positions || paperAccount.positions.length === 0) ? (
              <div className="empty-state">No open paper positions. Submit an order in the Terminal or start a strategy bot.</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th>Contracts</th>
                    <th>Entry</th>
                    <th>Mark</th>
                    <th>Margin / Lev</th>
                    <th>Unrealized PnL</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {paperAccount.positions.map((pos) => (
                    <tr key={pos.symbol}>
                      <td className="mono"><strong>{pos.symbol}</strong></td>
                      <td><span className={`tag ${pos.side}`}>{pos.side}</span></td>
                      <td className="mono">{pos.size}</td>
                      <td className="mono">{pos.entryPrice}</td>
                      <td className="mono">{pos.markPrice ?? '—'}</td>
                      <td className="mono">${Number(pos.margin || 0).toFixed(2)} ({pos.leverage}x)</td>
                      <td className={`mono ${(pos.unrealizedPnl || 0) >= 0 ? 'pos' : 'neg'}`}>
                        {(pos.unrealizedPnl !== undefined) ? `${pos.unrealizedPnl >= 0 ? '+' : ''}$${Number(pos.unrealizedPnl).toFixed(2)} (${pos.roePct || 0}%)` : '—'}
                      </td>
                      <td>
                        <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => closePaperPos(pos.symbol)}>
                          Close
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Live Delta Exchange Account ({env.toUpperCase()})</h3>
          <button type="button" className="btn btn-sm btn-accent" disabled={loadingLive} onClick={loadLiveAccount}>
            {loadingLive ? 'Syncing…' : 'Sync Live Account'}
          </button>
        </div>
        <div className="panel-body">
          {!user ? (
            <div className="empty-state">Sign in with Google and connect your Delta API key to inspect live balances and positions.</div>
          ) : !hasKeyForEnv ? (
            <div className="empty-state">No API key connected for <strong>{env}</strong>. Visit the API Keys tab to link one.</div>
          ) : liveError ? (
            <div className="banner danger">{liveError}</div>
          ) : !liveData ? (
            <div className="empty-state">Click <strong>Sync Live Account</strong> to fetch balances, positions, and pending orders from Delta Exchange.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(liveData.balances || []).slice(0, 8).map((b) => (
                  <span key={b.asset_symbol || b.asset_id} className="tag accent mono">
                    {b.asset_symbol || 'ASSET'}: {Number(b.balance || 0).toFixed(4)} (avail {Number(b.available_balance || 0).toFixed(4)})
                  </span>
                ))}
              </div>
              {liveData.openOrders?.length > 0 && (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Order ID</th><th>Symbol</th><th>Side</th><th>Type</th><th>Size</th><th>Limit</th><th>State</th><th></th></tr>
                    </thead>
                    <tbody>
                      {liveData.openOrders.map((o) => (
                        <tr key={o.id}>
                          <td className="mono">{o.id}</td>
                          <td className="mono">{o.product_symbol}</td>
                          <td><span className={`tag ${o.side === 'buy' ? 'long' : 'short'}`}>{o.side}</span></td>
                          <td>{o.order_type}</td>
                          <td className="mono">{o.size}</td>
                          <td className="mono">{o.limit_price || 'MKT'}</td>
                          <td>{o.state}</td>
                          <td><button type="button" className="btn btn-sm btn-danger-outline" onClick={() => cancelLiveOrder(o)}>Cancel</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(!liveData.openOrders || liveData.openOrders.length === 0) && (
                <div className="muted" style={{ fontSize: 12 }}>No pending live orders on Delta Exchange. Open positions: {liveData.positions?.length || 0}.</div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="two-col">
        <div className="panel">
          <div className="panel-head"><h3 className="panel-title">Execution History ({trades.length})</h3></div>
          <div className="table-wrap" style={{ maxHeight: 340, overflowY: 'auto' }}>
            {trades.length === 0 ? (
              <div className="empty-state">No executions recorded yet.</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr><th>Time</th><th>Mode</th><th>Symbol</th><th>Side</th><th>Size</th><th>Price</th><th>PnL</th></tr>
                </thead>
                <tbody>
                  {trades.map((t) => (
                    <tr key={t.id}>
                      <td className="mono muted">{new Date(t.executedAt).toLocaleTimeString()}</td>
                      <td><span className={t.mode === 'live' ? 'tag live-mode' : 'tag paper'}>{t.mode}</span></td>
                      <td className="mono">{t.symbol}</td>
                      <td><span className={`tag ${t.side === 'buy' ? 'long' : 'short'}`}>{t.side}</span></td>
                      <td className="mono">{t.size}</td>
                      <td className="mono">{t.price}</td>
                      <td className={`mono ${(t.realizedPnl || 0) >= 0 ? 'pos' : 'neg'}`}>
                        {t.realizedPnl ? `${t.realizedPnl >= 0 ? '+' : ''}$${Number(t.realizedPnl).toFixed(2)}` : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><h3 className="panel-title">Risk Engine Audit Trail ({riskEvents.length})</h3></div>
          <div className="table-wrap" style={{ maxHeight: 340, overflowY: 'auto' }}>
            {riskEvents.length === 0 ? (
              <div className="empty-state">Pre-trade approvals, blocks, and kill switch actions appear here.</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr><th>Time</th><th>Check</th><th>Status</th><th>Details</th></tr>
                </thead>
                <tbody>
                  {riskEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="mono muted">{new Date(ev.createdAt).toLocaleTimeString()}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{ev.code}</td>
                      <td><span className={ev.approved ? 'tag approved' : 'tag blocked'}>{ev.approved ? 'OK' : 'BLOCK'}</span></td>
                      <td className="sec" style={{ whiteSpace: 'normal', maxWidth: 260, fontSize: 11.5 }}>{ev.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
