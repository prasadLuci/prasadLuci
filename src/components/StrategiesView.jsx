import React, { useState, useEffect, useRef } from 'react';
import { apiRequest } from '../api.js';

export function StrategiesView({
  strategyCatalog,
  customStrategies = [],
  tickers,
  env,
  strategies,
  controlState,
  user,
  ensureSignedIn,
  refreshData,
  notify,
  prefill,
  clearPrefill,
}) {
  const [selectedType, setSelectedType] = useState(strategyCatalog[0]?.id || 'ema_cross');
  const [customStrategyId, setCustomStrategyId] = useState('');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('BTCUSD');
  const [timeframe, setTimeframe] = useState('15m');
  const [mode, setMode] = useState('paper');
  const [orderSize, setOrderSize] = useState(2);
  const [leverage, setLeverage] = useState(5);
  const [direction, setDirection] = useState('both');
  const [params, setParams] = useState({});
  const [creating, setCreating] = useState(false);

  const DEFAULT_RISK_FORM = {
    maxOrderNotionalUsd: 5000,
    maxOpenPositions: 5,
    maxDailyLossUsd: 500,
    maxLeverage: 20,
    cooldownSeconds: 10,
  };
  const [riskForm, setRiskForm] = useState(DEFAULT_RISK_FORM);
  const prevUidRef = useRef(user?.uid || null);
  const reqEpochRef = useRef(0);

  useEffect(() => {
    const nextUid = user?.uid || null;
    const prevUid = prevUidRef.current;
    prevUidRef.current = nextUid;
    if (prevUid !== null && prevUid !== nextUid) {
      reqEpochRef.current += 1;
      setCustomStrategyId('');
      setSelectedType((prev) => (prev === 'custom_code' ? (strategyCatalog[0]?.id || 'ema_cross') : prev));
      setName('');
      setParams({});
      setCreating(false);
    }
  }, [user?.uid, strategyCatalog]);

  useEffect(() => {
    setRiskForm({ ...DEFAULT_RISK_FORM, ...(controlState?.riskLimits || {}) });
  }, [controlState]);

  const activeCustom = selectedType === 'custom_code' ? customStrategies.find((c) => c.id === customStrategyId) : null;
  const activeMeta =
    selectedType === 'custom_code'
      ? { id: 'custom_code', name: activeCustom?.name || 'Custom Code Strategy', params: [] }
      : strategyCatalog.find((s) => s.id === selectedType) || strategyCatalog[0];

  useEffect(() => {
    if (selectedType === 'custom_code') return;
    if (!activeMeta) return;
    const defaults = {};
    for (const p of activeMeta.params || []) defaults[p.key] = p.default;
    setParams(defaults);
    setTimeframe(activeMeta.defaultTimeframe || '15m');
  }, [selectedType, activeMeta]);

  useEffect(() => {
    if (prefill) {
      setSelectedType(prefill.strategyType);
      setCustomStrategyId(prefill.customStrategyId || '');
      setSymbol(prefill.symbol || 'BTCUSD');
      setTimeframe(prefill.timeframe || '15m');
      setParams(prefill.params || {});
      setName(`${prefill.symbol || 'BTCUSD'} ${prefill.strategyName || prefill.strategyType}`);
      clearPrefill?.();
    }
  }, [prefill, clearPrefill]);

  async function handleCreate(startImmediately) {
    const epoch = reqEpochRef.current;
    setCreating(true);
    try {
      const ok = await ensureSignedIn();
      if (epoch !== reqEpochRef.current) return;
      if (!ok) {
        setCreating(false);
        return;
      }
      await apiRequest('/api/strategies', {
        method: 'POST',
        requireAuth: true,
        body: {
          name: name.trim() || `${symbol} ${activeMeta?.name}`,
          strategyType: selectedType,
          ...(selectedType === 'custom_code' ? { customStrategyId } : {}),
          symbol,
          env,
          timeframe,
          mode,
          orderSize: Number(orderSize),
          leverage: Number(leverage),
          direction,
          params,
          startImmediately,
        },
      });
      if (epoch !== reqEpochRef.current) return;
      notify(startImmediately ? 'Strategy bot created and started.' : 'Strategy bot saved (paused).', 'success');
      setName('');
      await refreshData();
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    } finally {
      if (epoch === reqEpochRef.current) setCreating(false);
    }
  }

  async function toggleBot(bot, nextStatus) {
    const epoch = reqEpochRef.current;
    try {
      await apiRequest(`/api/strategies/${bot.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: { status: nextStatus },
      });
      if (epoch !== reqEpochRef.current) return;
      notify(`${bot.name} → ${nextStatus.toUpperCase()}`, 'success');
      await refreshData();
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    }
  }

  async function deleteBot(bot) {
    const epoch = reqEpochRef.current;
    try {
      await apiRequest(`/api/strategies/${bot.id}`, { method: 'DELETE', requireAuth: true });
      if (epoch !== reqEpochRef.current) return;
      notify(`Deleted ${bot.name}.`, 'success');
      await refreshData();
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    }
  }

  async function saveRiskLimits(e) {
    e.preventDefault();
    const epoch = reqEpochRef.current;
    try {
      const ok = await ensureSignedIn();
      if (epoch !== reqEpochRef.current || !ok) return;
      await apiRequest('/api/control-state', {
        method: 'POST',
        requireAuth: true,
        body: { riskLimits: riskForm },
      });
      if (epoch !== reqEpochRef.current) return;
      notify('Global pre-trade risk limits updated.', 'success');
      await refreshData();
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    }
  }

  const symbols = tickers.length ? tickers.slice(0, 30).map((t) => t.symbol) : ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Strategy Library — Choose Automated Engine</h3>
          <span className="muted" style={{ fontSize: 11.5 }}>Evaluates every closed candle every 15s</span>
        </div>
        <div className="panel-body">
          <div className="strategy-grid">
            {strategyCatalog.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`strategy-card ${selectedType === s.id ? 'selected' : ''}`}
                onClick={() => { setSelectedType(s.id); setCustomStrategyId(''); }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <strong style={{ fontSize: 13 }}>{s.name}</strong>
                  <span className="tag accent">{s.category}</span>
                </div>
                <span className="sec" style={{ fontSize: 11.5 }}>{s.summary}</span>
                <span className="muted mono" style={{ fontSize: 10.5 }}>Default TF: {s.defaultTimeframe}</span>
              </button>
            ))}
            {customStrategies.map((cs) => (
              <button
                key={cs.id}
                type="button"
                className={`strategy-card ${selectedType === 'custom_code' && customStrategyId === cs.id ? 'selected' : ''}`}
                onClick={() => {
                  setSelectedType('custom_code');
                  setCustomStrategyId(cs.id);
                  setParams(cs.params || {});
                  setTimeframe(cs.defaultTimeframe || '15m');
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <strong style={{ fontSize: 13 }}>{cs.name}</strong>
                  <span className="tag running">Custom Code</span>
                </div>
                <span className="sec" style={{ fontSize: 11.5 }}>{cs.description || 'User-authored sandboxed JS strategy.'}</span>
                <span className="muted mono" style={{ fontSize: 10.5 }}>Default TF: {cs.defaultTimeframe || '15m'}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="two-col">
        <div className="panel">
          <div className="panel-head">
            <h3 className="panel-title">Deploy Bot — {activeMeta?.name}</h3>
            <span className={mode === 'live' ? 'tag live-mode' : 'tag paper'}>{mode.toUpperCase()}</span>
          </div>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="bot-name">Bot Name</label>
                <input id="bot-name" className="input" placeholder={`${symbol} ${activeMeta?.name}`} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="bot-sym">Symbol</label>
                <select id="bot-sym" className="select mono" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                  {symbols.map((sym) => <option key={sym} value={sym}>{sym}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="bot-tf">Timeframe</label>
                <select id="bot-tf" className="select mono" value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>
                  {['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'].map((tf) => <option key={tf} value={tf}>{tf}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="bot-mode">Execution Mode</label>
                <select id="bot-mode" className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="paper">Paper Simulation</option>
                  <option value="live">Live Delta Exchange</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="bot-size">Contracts / Order</label>
                <input id="bot-size" type="number" min="1" className="input mono" value={orderSize} onChange={(e) => setOrderSize(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="bot-lev">Leverage</label>
                <input id="bot-lev" type="number" min="1" max="50" className="input mono" value={leverage} onChange={(e) => setLeverage(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="bot-dir">Direction</label>
                <select id="bot-dir" className="select" value={direction} onChange={(e) => setDirection(e.target.value)}>
                  <option value="both">Long & Short</option>
                  <option value="long">Long Only</option>
                  <option value="short">Short Only</option>
                </select>
              </div>
            </div>

            {activeMeta && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div className="panel-title" style={{ marginBottom: 8 }}>Strategy Parameters</div>
                <div className="form-grid">
                  {activeMeta.params.map((p) => (
                    <div className="field" key={p.key}>
                      <label htmlFor={`param-${p.key}`}>{p.label}</label>
                      <input
                        id={`param-${p.key}`}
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
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-accent" disabled={creating} onClick={() => handleCreate(true)}>
                {creating ? 'Creating…' : 'Create & Start Bot'}
              </button>
              <button type="button" className="btn" disabled={creating} onClick={() => handleCreate(false)}>
                Save Paused
              </button>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h3 className="panel-title">Global Pre-Trade Risk Limits</h3>
          </div>
          <form className="panel-body" onSubmit={saveRiskLimits} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="rl-notional">Max Order Notional ($)</label>
                <input id="rl-notional" type="number" className="input mono" value={riskForm.maxOrderNotionalUsd} onChange={(e) => setRiskForm((r) => ({ ...r, maxOrderNotionalUsd: Number(e.target.value) }))} />
              </div>
              <div className="field">
                <label htmlFor="rl-pos">Max Open Positions</label>
                <input id="rl-pos" type="number" className="input mono" value={riskForm.maxOpenPositions} onChange={(e) => setRiskForm((r) => ({ ...r, maxOpenPositions: Number(e.target.value) }))} />
              </div>
              <div className="field">
                <label htmlFor="rl-loss">Daily Loss Circuit Breaker ($)</label>
                <input id="rl-loss" type="number" className="input mono" value={riskForm.maxDailyLossUsd} onChange={(e) => setRiskForm((r) => ({ ...r, maxDailyLossUsd: Number(e.target.value) }))} />
              </div>
              <div className="field">
                <label htmlFor="rl-lev">Max Leverage Cap (x)</label>
                <input id="rl-lev" type="number" className="input mono" value={riskForm.maxLeverage} onChange={(e) => setRiskForm((r) => ({ ...r, maxLeverage: Number(e.target.value) }))} />
              </div>
              <div className="field">
                <label htmlFor="rl-cd">Bot Cooldown (seconds)</label>
                <input id="rl-cd" type="number" className="input mono" value={riskForm.cooldownSeconds} onChange={(e) => setRiskForm((r) => ({ ...r, cooldownSeconds: Number(e.target.value) }))} />
              </div>
            </div>
            <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>
              Every manual and automated order is checked against these limits before hitting the paper ledger or Delta Exchange.
            </p>
            <button type="submit" className="btn">Save Risk Limits</button>
          </form>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Active & Saved Strategy Bots ({strategies.length})</h3>
        </div>
        <div className="table-wrap">
          {strategies.length === 0 ? (
            <div className="empty-state">No automated bots created yet. Pick a strategy above and click Create &amp; Start Bot.</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Symbol</th>
                  <th>TF</th>
                  <th>Mode</th>
                  <th>Size / Lev</th>
                  <th>Status</th>
                  <th>Last Signal / Evaluation</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {strategies.map((bot) => (
                  <tr key={bot.id}>
                    <td><strong>{bot.name}</strong><div className="muted" style={{ fontSize: 10.5 }}>{bot.strategyType}</div></td>
                    <td className="mono">{bot.symbol}</td>
                    <td className="mono">{bot.timeframe}</td>
                    <td><span className={bot.mode === 'live' ? 'tag live-mode' : 'tag paper'}>{bot.mode}</span></td>
                    <td className="mono">{bot.orderSize} / {bot.leverage}x</td>
                    <td><span className={`tag ${bot.status}`}>{bot.status}</span></td>
                    <td style={{ maxWidth: 320, whiteSpace: 'normal', fontSize: 11.5 }} className="sec">
                      {bot.lastSignal}
                      <div className="muted mono" style={{ fontSize: 10 }}>
                        Trades: {bot.stats?.trades || 0} • Errors: {bot.stats?.errors || 0}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 5 }}>
                        {bot.status === 'running' ? (
                          <button type="button" className="btn btn-sm" onClick={() => toggleBot(bot, 'paused')}>Pause</button>
                        ) : (
                          <button type="button" className="btn btn-sm btn-long" onClick={() => toggleBot(bot, 'running')}>Start</button>
                        )}
                        <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => deleteBot(bot)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
