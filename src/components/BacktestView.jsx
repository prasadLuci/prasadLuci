import React, { useState, useEffect } from 'react';
import { apiRequest } from '../api.js';
import { auth } from '../firebase.js';
import { CandlestickChart, EquityChart } from './Charts.jsx';

export function BacktestView({
  strategyCatalog,
  tickers,
  env,
  user,
  backtests,
  initialSymbol,
  ensureSignedIn,
  refreshData,
  onDeployBot,
  notify,
}) {
  const [strategyType, setStrategyType] = useState(strategyCatalog[0]?.id || 'ema_cross');
  const [symbol, setSymbol] = useState(initialSymbol || 'BTCUSD');
  const [resolution, setResolution] = useState('15m');
  const [limit, setLimit] = useState(260);
  const [initialCapital, setInitialCapital] = useState(10000);
  const [positionPct, setPositionPct] = useState(30);
  const [leverage, setLeverage] = useState(5);
  const [feeBps, setFeeBps] = useState(5);
  const [direction, setDirection] = useState('both');
  const [params, setParams] = useState({});
  const [running, setRunning] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [sweepResults, setSweepResults] = useState(null);
  const [result, setResult] = useState(null);

  const meta = strategyCatalog.find((s) => s.id === strategyType) || strategyCatalog[0];

  useEffect(() => {
    if (initialSymbol) setSymbol(initialSymbol);
  }, [initialSymbol]);

  useEffect(() => {
    if (!meta) return;
    const defaults = {};
    for (const p of meta.params) defaults[p.key] = p.default;
    setParams(defaults);
    setSweepResults(null);
  }, [strategyType, meta]);

  async function runSweep() {
    setSweeping(true);
    try {
      const data = await apiRequest('/api/backtests/sweep', {
        method: 'POST',
        body: {
          symbol,
          env,
          resolution,
          limit: Number(limit),
          strategyType,
          baseParams: params,
          initialCapital: Number(initialCapital),
          positionPct: Number(positionPct),
          leverage: Number(leverage),
          feeBps: Number(feeBps),
          direction,
        },
      });
      setSweepResults(data);
      notify(`Evaluated ${data.ranked?.length || 0} parameter combos.`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setSweeping(false);
    }
  }

  async function runSimulation(saveToCloud = false) {
    setRunning(true);
    try {
      if (saveToCloud) {
        const ok = await ensureSignedIn();
        if (!ok) {
          setRunning(false);
          return;
        }
      }
      const canSave = saveToCloud && Boolean(auth.currentUser);
      const endpoint = canSave ? '/api/backtests/run' : '/api/backtests/preview';
      const data = await apiRequest(endpoint, {
        method: 'POST',
        requireAuth: canSave,
        body: {
          symbol,
          env,
          resolution,
          limit: Number(limit),
          strategyType,
          params,
          initialCapital: Number(initialCapital),
          positionPct: Number(positionPct),
          leverage: Number(leverage),
          feeBps: Number(feeBps),
          slippageBps: 2,
          direction,
        },
      });
      setResult(data);
      const saved = Boolean(canSave && data.id);
      notify(saved ? 'Backtest completed and saved.' : 'Backtest preview completed.', 'success');
      if (saved) await refreshData();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setRunning(false);
    }
  }

  async function deleteSavedReport(id) {
    if (!id) return;
    setDeletingId(id);
    try {
      await apiRequest(`/api/backtests/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      notify('Deleted saved backtest report.', 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setDeletingId(null);
    }
  }

  const symbols = tickers.length ? tickers.slice(0, 30).map((t) => t.symbol) : ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'];
  const m = result?.metrics;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Historical Strategy Backtester</h3>
          <span className="muted" style={{ fontSize: 11.5 }}>Models fees, slippage, leverage &amp; intrabar SL/TP</span>
        </div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="bt-strat">Strategy</label>
              <select id="bt-strat" className="select" value={strategyType} onChange={(e) => setStrategyType(e.target.value)}>
                {strategyCatalog.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="bt-sym">Symbol</label>
              <select id="bt-sym" className="select mono" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                {symbols.map((sym) => <option key={sym} value={sym}>{sym}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="bt-tf">Timeframe</label>
              <select id="bt-tf" className="select mono" value={resolution} onChange={(e) => setResolution(e.target.value)}>
                {['5m', '15m', '30m', '1h', '2h', '4h', '1d'].map((tf) => <option key={tf} value={tf}>{tf}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="bt-bars">Bars Lookback</label>
              <input id="bt-bars" type="number" min="60" max="500" className="input mono" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="bt-cap">Initial Capital ($)</label>
              <input id="bt-cap" type="number" min="100" className="input mono" value={initialCapital} onChange={(e) => setInitialCapital(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="bt-alloc">Margin / Trade (%)</label>
              <input id="bt-alloc" type="number" min="5" max="100" className="input mono" value={positionPct} onChange={(e) => setPositionPct(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="bt-lev">Leverage (x)</label>
              <input id="bt-lev" type="number" min="1" max="50" className="input mono" value={leverage} onChange={(e) => setLeverage(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="bt-fee">Taker Fee (bps)</label>
              <input id="bt-fee" type="number" min="0" max="50" step="0.5" className="input mono" value={feeBps} onChange={(e) => setFeeBps(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="bt-dir">Direction</label>
              <select id="bt-dir" className="select" value={direction} onChange={(e) => setDirection(e.target.value)}>
                <option value="both">Long & Short</option>
                <option value="long">Long Only</option>
                <option value="short">Short Only</option>
              </select>
            </div>
          </div>

          {meta && (
            <div className="form-grid" style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              {meta.params.map((p) => (
                <div className="field" key={p.key}>
                  <label htmlFor={`bt-p-${p.key}`}>{p.label}</label>
                  <input
                    id={`bt-p-${p.key}`}
                    type="number"
                    step={p.step}
                    min={p.min}
                    max={p.max}
                    className="input mono"
                    value={params[p.key] ?? p.default}
                    onChange={(e) => setParams((prev) => ({ ...prev, [p.key]: Number(e.target.value) }))}
                  />
                </div>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-accent" disabled={running} onClick={() => runSimulation(false)}>
              {running ? 'Simulating…' : 'Run Backtest'}
            </button>
            <button type="button" className="btn" disabled={sweeping} onClick={runSweep}>
              {sweeping ? 'Optimizing…' : 'Optimize Parameters'}
            </button>
            <button type="button" className="btn" disabled={running} onClick={() => runSimulation(true)}>
              Run &amp; Save Report
            </button>
            {result && (
              <button
                type="button"
                className="btn btn-long"
                onClick={() =>
                  onDeployBot({
                    strategyType: result.strategyType,
                    strategyName: result.strategyName,
                    symbol: result.symbol,
                    timeframe: result.timeframe,
                    params: result.params,
                  })
                }
              >
                Deploy as Automated Bot →
              </button>
            )}
          </div>
        </div>
      </div>

      {sweepResults && sweepResults.ranked?.length > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h3 className="panel-title">Parameter Sweep Leaderboard — {sweepResults.symbol} ({sweepResults.timeframe})</h3>
            <span className="muted" style={{ fontSize: 11 }}>Ranked by Sharpe Ratio</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Rank</th><th>Parameters</th><th>Sharpe</th><th>Return</th><th>Win Rate</th><th>Max DD</th><th>Trades</th><th></th></tr>
              </thead>
              <tbody>
                {sweepResults.ranked.map((row, idx) => (
                  <tr key={idx}>
                    <td className="mono">{idx + 1}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(row.params)}</td>
                    <td className={`mono ${row.sharpeRatio >= 0 ? 'pos' : 'neg'}`}>{row.sharpeRatio}</td>
                    <td className={`mono ${row.totalReturnPct >= 0 ? 'pos' : 'neg'}`}>{row.totalReturnPct}%</td>
                    <td className="mono">{row.winRatePct}%</td>
                    <td className="mono neg">-{row.maxDrawdownPct}%</td>
                    <td className="mono">{row.totalTrades}</td>
                    <td>
                      <button type="button" className="btn btn-sm btn-accent" onClick={() => { setParams(row.params); notify('Loaded optimized parameters.', 'success'); }}>
                        Load
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result && m && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <span className="kpi-label">Net PnL</span>
              <span className={`kpi-val ${m.netPnl >= 0 ? 'pos' : 'neg'}`}>
                {m.netPnl >= 0 ? '+' : ''}${m.netPnl.toLocaleString()}
              </span>
              <span className="kpi-sub">Final: ${m.finalEquity.toLocaleString()}</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Return vs B&amp;H</span>
              <span className={`kpi-val ${m.totalReturnPct >= 0 ? 'pos' : 'neg'}`}>
                {m.totalReturnPct >= 0 ? '+' : ''}{m.totalReturnPct}%
              </span>
              <span className="kpi-sub">Buy &amp; Hold: {m.buyHoldReturnPct}%</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Win Rate</span>
              <span className="kpi-val">{m.winRatePct}%</span>
              <span className="kpi-sub">{m.winningTrades}W / {m.losingTrades}L ({m.totalTrades})</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Profit Factor</span>
              <span className="kpi-val">{m.profitFactor}</span>
              <span className="kpi-sub">Fees: ${m.totalFees}</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Max Drawdown</span>
              <span className="kpi-val neg">-{m.maxDrawdownPct}%</span>
              <span className="kpi-sub">-${m.maxDrawdownUsd}</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Sharpe / Sortino</span>
              <span className="kpi-val">{m.sharpeRatio}</span>
              <span className="kpi-sub">Sortino: {m.sortinoRatio}</span>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">{result.symbol} ({result.timeframe}) — Signals &amp; Indicator Overlay</h3>
              <span className={result.dataSource === 'delta_live' ? 'tag live-feed' : 'tag offline-feed'}>
                {result.dataSource === 'delta_live' ? 'Delta Historical Candles' : 'Offline Demo Feed'}
              </span>
            </div>
            <CandlestickChart candles={result.candles || []} overlays={result.overlays || {}} markers={result.markers || []} height={330} />
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">Equity Curve &amp; Underwater Drawdown</h3>
            </div>
            <EquityChart curve={result.equityCurve || []} height={220} />
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">Simulated Trades ({result.trades?.length || 0})</h3>
            </div>
            <div className="table-wrap">
              {(!result.trades || result.trades.length === 0) ? (
                <div className="empty-state">No trades triggered with these parameters. Try loosening filters or increasing lookback bars.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Side</th>
                      <th>Entry</th>
                      <th>Exit</th>
                      <th>Notional</th>
                      <th>Fees</th>
                      <th>Net PnL</th>
                      <th>Return</th>
                      <th>Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.trades.slice().reverse().slice(0, 40).map((t) => (
                      <tr key={t.id}>
                        <td className="mono muted">{t.id}</td>
                        <td><span className={`tag ${t.side}`}>{t.side}</span></td>
                        <td className="mono">{t.entryPrice}</td>
                        <td className="mono">{t.exitPrice}</td>
                        <td className="mono">${t.notional}</td>
                        <td className="mono muted">${t.fees}</td>
                        <td className={`mono ${t.pnl >= 0 ? 'pos' : 'neg'}`}>{t.pnl >= 0 ? '+' : ''}${t.pnl}</td>
                        <td className={`mono ${t.returnPct >= 0 ? 'pos' : 'neg'}`}>{t.returnPct}%</td>
                        <td className="sec">{t.exitReason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}

      {backtests.length > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h3 className="panel-title">Saved Backtest Reports ({backtests.length})</h3>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th>Pair / TF</th>
                  <th>Return</th>
                  <th>Win Rate</th>
                  <th>Sharpe</th>
                  <th>Max DD</th>
                  <th>Source</th>
                  <th>Date</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {backtests.map((b) => (
                  <tr key={b.id}>
                    <td><strong>{b.strategyName || b.strategyType}</strong></td>
                    <td className="mono">{b.symbol} ({b.timeframe})</td>
                    <td className={`mono ${(b.metrics?.totalReturnPct || 0) >= 0 ? 'pos' : 'neg'}`}>
                      {b.metrics?.totalReturnPct ?? 0}%
                    </td>
                    <td className="mono">{b.metrics?.winRatePct ?? 0}%</td>
                    <td className="mono">{b.metrics?.sharpeRatio ?? 0}</td>
                    <td className="mono neg">-{b.metrics?.maxDrawdownPct ?? 0}%</td>
                    <td><span className={b.dataSource === 'delta_live' ? 'tag live-feed' : 'tag offline-feed'}>{b.dataSource === 'delta_live' ? 'Live Data' : 'Demo Data'}</span></td>
                    <td className="muted mono">{new Date(b.createdAt).toLocaleString()}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-outline"
                        disabled={deletingId === b.id}
                        onClick={() => deleteSavedReport(b.id)}
                      >
                        {deletingId === b.id ? 'Deleting…' : 'Delete'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
