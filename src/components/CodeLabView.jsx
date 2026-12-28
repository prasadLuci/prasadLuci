import React, { useState, useEffect, useRef } from 'react';
import { apiRequest } from '../api.js';
import { CandlestickChart, EquityChart } from './Charts.jsx';

const API_HELPERS = [
  'candles[]  { time, open, high, low, close, volume }',
  'closes[], highs[], lows[], volumes[]',
  'params     { ...your JSON parameters }',
  'indicators.sma(values, period)',
  'indicators.ema(values, period)',
  'indicators.rsi(values, period)',
  'indicators.macd(values, fast, slow, sig)',
  'indicators.bollingerBands(values, period, mult)',
  'indicators.atr(candles, period)',
  'indicators.supertrend(candles, period, mult)',
  'indicators.vwap(candles)',
  'indicators.donchian(candles, period)',
  'indicators.adx(candles, period)',
  'indicators.stochastic(candles, k, d)',
  'indicators.crossAbove(a, b, i) / crossBelow(a, b, i)',
  "signal(i, 'long' | 'short', 'Reason')",
  "plot('Name', seriesArray, '#38bdf8')",
  'log(...values)',
];

export function CodeLabView({
  env,
  tickers,
  customStrategies,
  user,
  ensureSignedIn,
  onDeployCustomBot,
  notify,
}) {
  const [templates, setTemplates] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [name, setName] = useState('EMA + RSI Trend Filter');
  const [description, setDescription] = useState('');
  const [symbol, setSymbol] = useState('BTCUSD');
  const [resolution, setResolution] = useState('15m');
  const [limit, setLimit] = useState(240);
  const [leverage, setLeverage] = useState(5);
  const [initialCapital, setInitialCapital] = useState(10000);
  const [paramsText, setParamsText] = useState(
    JSON.stringify({ fast: 9, slow: 21, rsiPeriod: 14, stopLossPct: 1.5, takeProfitPct: 3.2 }, null, 2)
  );
  const [code, setCode] = useState('// Loading starter templates...');
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [consoleLogs, setConsoleLogs] = useState([]);
  const gutterRef = useRef(null);
  const editorRef = useRef(null);
  const prevUidRef = useRef(user?.uid || null);
  const reqEpochRef = useRef(0);

  useEffect(() => {
    const nextUid = user?.uid || null;
    const prevUid = prevUidRef.current;
    prevUidRef.current = nextUid;
    if (prevUid !== null && prevUid !== nextUid) {
      reqEpochRef.current += 1;
      setActiveId(null);
      setResult(null);
      setErrorMsg(null);
      setConsoleLogs([]);
      setRunning(false);
      setSaving(false);
      if (templates[0]) {
        setName(templates[0].name);
        setDescription(templates[0].description || '');
        setResolution(templates[0].defaultTimeframe || '15m');
        setParamsText(JSON.stringify(templates[0].defaultParams || {}, null, 2));
        setCode(templates[0].code);
      } else {
        setName('');
        setDescription('');
        setResolution('15m');
        setParamsText('{}');
        setCode('');
      }
    }
  }, [user?.uid, templates]);

  useEffect(() => {
    apiRequest('/api/custom-strategies/templates')
      .then((d) => {
        const list = d.templates || [];
        setTemplates(list);
        if (list[0]) {
          setName(list[0].name);
          setDescription(list[0].description);
          setResolution(list[0].defaultTimeframe || '15m');
          setParamsText(JSON.stringify(list[0].defaultParams || {}, null, 2));
          setCode(list[0].code);
        }
      })
      .catch(() => {});
  }, []);

  const lineCount = Math.max(12, code.split('\n').length);
  const lineNumbers = Array.from({ length: lineCount }, (_, i) => i + 1).join('\n');

  function loadTemplate(tpl) {
    setActiveId(null);
    setName(tpl.name);
    setDescription(tpl.description || '');
    setResolution(tpl.defaultTimeframe || '15m');
    setParamsText(JSON.stringify(tpl.defaultParams || {}, null, 2));
    setCode(tpl.code);
    setErrorMsg(null);
    setConsoleLogs([`Loaded template: ${tpl.name}`]);
  }

  function loadSaved(cs) {
    setActiveId(cs.id);
    setName(cs.name);
    setDescription(cs.description || '');
    setResolution(cs.defaultTimeframe || '15m');
    setParamsText(JSON.stringify(cs.params || {}, null, 2));
    setCode(cs.code);
    setErrorMsg(null);
    setConsoleLogs([`Opened saved strategy: ${cs.name}`]);
  }

  function parseParams() {
    if (!paramsText.trim()) return {};
    try {
      const obj = JSON.parse(paramsText);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('Parameters JSON must be an object.');
      }
      return obj;
    } catch (err) {
      throw new Error(`Invalid Parameters JSON: ${err.message}`);
    }
  }

  async function runCode() {
    const epoch = reqEpochRef.current;
    setRunning(true);
    setErrorMsg(null);
    try {
      const ok = await ensureSignedIn();
      if (!ok || epoch !== reqEpochRef.current) {
        if (epoch === reqEpochRef.current) setRunning(false);
        return;
      }
      const parsedParams = parseParams();
      const res = await apiRequest('/api/custom-strategies/test', {
        method: 'POST',
        requireAuth: true,
        body: {
          name,
          code,
          symbol,
          env,
          resolution,
          limit: Number(limit),
          params: parsedParams,
          initialCapital: Number(initialCapital),
          positionPct: 30,
          leverage: Number(leverage),
          feeBps: 5,
          direction: 'both',
        },
      });
      if (epoch !== reqEpochRef.current) return;
      setResult(res);
      setConsoleLogs([
        `✓ Executed in ${res.durationMs}ms • ${res.signalCount} signal(s) • ${res.metrics?.totalTrades || 0} trade(s)`,
        ...(res.logs || []),
      ]);
      notify(`Custom strategy ran in ${res.durationMs}ms.`, 'success');
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      setErrorMsg(err.message);
      setConsoleLogs([`✕ Error: ${err.message}`]);
      notify(err.message, 'error');
    } finally {
      if (epoch === reqEpochRef.current) setRunning(false);
    }
  }

  async function saveStrategy(asNew = false) {
    const epoch = reqEpochRef.current;
    setSaving(true);
    setErrorMsg(null);
    try {
      const ok = await ensureSignedIn();
      if (!ok || epoch !== reqEpochRef.current) {
        if (epoch === reqEpochRef.current) setSaving(false);
        return;
      }
      const parsedParams = parseParams();
      if (activeId && !asNew) {
        const res = await apiRequest(`/api/custom-strategies/${activeId}`, {
          method: 'PATCH',
          requireAuth: true,
          body: { name, description, code, defaultTimeframe: resolution, params: parsedParams },
        });
        if (epoch !== reqEpochRef.current) return;
        notify(`Updated "${res.customStrategy.name}".`, 'success');
      } else {
        const res = await apiRequest('/api/custom-strategies', {
          method: 'POST',
          requireAuth: true,
          body: { name, description, code, defaultTimeframe: resolution, params: parsedParams },
        });
        if (epoch !== reqEpochRef.current) return;
        setActiveId(res.customStrategy.id);
        notify(`Saved "${res.customStrategy.name}".`, 'success');
      }
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      setErrorMsg(err.message);
      notify(err.message, 'error');
    } finally {
      if (epoch === reqEpochRef.current) setSaving(false);
    }
  }

  async function deleteSaved(id, stratName) {
    const epoch = reqEpochRef.current;
    try {
      await apiRequest(`/api/custom-strategies/${id}`, { method: 'DELETE', requireAuth: true });
      if (epoch !== reqEpochRef.current) return;
      if (activeId === id) setActiveId(null);
      notify(`Deleted "${stratName}".`, 'success');
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    }
  }

  async function handleDeploy() {
    const epoch = reqEpochRef.current;
    try {
      const ok = await ensureSignedIn();
      if (!ok || epoch !== reqEpochRef.current) return;
      let targetId = activeId;
      const parsedParams = parseParams();
      if (!targetId) {
        const res = await apiRequest('/api/custom-strategies', {
          method: 'POST',
          requireAuth: true,
          body: { name, description, code, defaultTimeframe: resolution, params: parsedParams },
        });
        if (epoch !== reqEpochRef.current) return;
        targetId = res.customStrategy.id;
        setActiveId(targetId);
      }
      if (epoch !== reqEpochRef.current) return;
      onDeployCustomBot?.({
        strategyType: 'custom_code',
        customStrategyId: targetId,
        strategyName: name,
        symbol,
        timeframe: resolution,
        params: parsedParams,
      });
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    }
  }

  function handleKeyDown(e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.target;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${code.slice(0, start)}  ${code.slice(end)}`;
      setCode(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runCode();
    }
  }

  const symbols = tickers.length ? tickers.slice(0, 30).map((t) => t.symbol) : ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'];
  const m = result?.metrics;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h3 className="panel-title">Custom Strategy Code Lab</h3>
            <span className="tag accent">Isolated WASM Sandbox • 1.2s Timeout</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm btn-accent" disabled={running} onClick={runCode}>
              {running ? 'Running…' : '▶ Run & Backtest (Ctrl+Enter)'}
            </button>
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => saveStrategy(false)}>
              {saving ? 'Saving…' : activeId ? 'Update Saved' : 'Save Strategy'}
            </button>
            {activeId && (
              <button type="button" className="btn btn-sm" disabled={saving} onClick={() => saveStrategy(true)}>
                Save As New
              </button>
            )}
            <button type="button" className="btn btn-sm btn-long" onClick={handleDeploy}>
              Deploy as Bot →
            </button>
          </div>
        </div>

        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="cl-name">Strategy Name</label>
              <input id="cl-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </div>
            <div className="field">
              <label htmlFor="cl-sym">Test Symbol</label>
              <select id="cl-sym" className="select mono" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                {symbols.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cl-tf">Timeframe</label>
              <select id="cl-tf" className="select mono" value={resolution} onChange={(e) => setResolution(e.target.value)}>
                {['5m', '15m', '30m', '1h', '2h', '4h', '1d'].map((tf) => <option key={tf} value={tf}>{tf}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cl-bars">Bars</label>
              <input id="cl-bars" type="number" min="60" max="500" className="input mono" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cl-cap">Capital ($)</label>
              <input id="cl-cap" type="number" min="100" className="input mono" value={initialCapital} onChange={(e) => setInitialCapital(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cl-lev">Leverage (x)</label>
              <input id="cl-lev" type="number" min="1" max="50" className="input mono" value={leverage} onChange={(e) => setLeverage(e.target.value)} />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 11, fontWeight: 600 }}>TEMPLATES:</span>
            {templates.map((tpl) => (
              <button key={tpl.id} type="button" className="btn btn-sm" onClick={() => loadTemplate(tpl)} title={tpl.description}>
                {tpl.name}
              </button>
            ))}
          </div>

          {errorMsg && <div className="banner danger">{errorMsg}</div>}

          <div className="code-lab-grid">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div className="code-editor-shell">
                <pre ref={gutterRef} className="code-gutter" aria-hidden="true">{lineNumbers}</pre>
                <textarea
                  ref={editorRef}
                  aria-label="Custom strategy JavaScript code"
                  className="code-textarea"
                  spellCheck={false}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={handleKeyDown}
                  onScroll={(e) => {
                    if (gutterRef.current) gutterRef.current.scrollTop = e.target.scrollTop;
                  }}
                />
              </div>

              <div className="code-console">
                <div style={{ fontSize: 10, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 4 }}>CONSOLE OUTPUT</div>
                {consoleLogs.length === 0 ? (
                  <div className="muted" style={{ fontSize: 11.5 }}>Click Run &amp; Backtest to evaluate your code on market candles.</div>
                ) : (
                  consoleLogs.map((ln, idx) => (
                    <div key={idx} className="mono" style={{ fontSize: 11.5, color: ln.startsWith('✕') ? 'var(--short)' : ln.startsWith('✓') ? 'var(--long)' : 'var(--text-secondary)' }}>
                      {ln}
                    </div>
                  ))
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              <div className="field">
                <label htmlFor="cl-params">Parameters (JSON)</label>
                <textarea
                  id="cl-params"
                  className="input mono"
                  style={{ minHeight: 132, fontSize: 11.5, lineHeight: 1.45, resize: 'vertical' }}
                  value={paramsText}
                  onChange={(e) => setParamsText(e.target.value)}
                />
              </div>

              <div className="panel" style={{ background: 'var(--bg-canvas)' }}>
                <div className="panel-head" style={{ padding: '6px 10px' }}>
                  <span className="panel-title" style={{ fontSize: 10.5 }}>Sandbox API Reference</span>
                </div>
                <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 210, overflowY: 'auto' }}>
                  {API_HELPERS.map((line) => (
                    <code key={line} className="mono sec" style={{ fontSize: 10.5 }}>{line}</code>
                  ))}
                </div>
              </div>

              <div className="panel" style={{ background: 'var(--bg-canvas)' }}>
                <div className="panel-head" style={{ padding: '6px 10px' }}>
                  <span className="panel-title" style={{ fontSize: 10.5 }}>Saved Code Strategies ({customStrategies.length})</span>
                </div>
                <div style={{ padding: 6, maxHeight: 150, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {customStrategies.length === 0 ? (
                    <div className="muted" style={{ fontSize: 11, padding: 6 }}>No saved strategies yet.</div>
                  ) : (
                    customStrategies.map((cs) => (
                      <div
                        key={cs.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '5px 7px',
                          borderRadius: 4,
                          background: activeId === cs.id ? 'var(--accent-dim)' : 'var(--bg-surface)',
                          border: '1px solid var(--border)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => loadSaved(cs)}
                          style={{ background: 'none', border: 'none', textAlign: 'left', padding: 0, flex: 1, minWidth: 0 }}
                        >
                          <div style={{ fontSize: 11.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cs.name}</div>
                          <div className="muted mono" style={{ fontSize: 10 }}>{cs.defaultTimeframe || '15m'}</div>
                        </button>
                        <button type="button" className="btn btn-sm btn-danger-outline" style={{ padding: '2px 6px' }} onClick={() => deleteSaved(cs.id, cs.name)}>
                          ×
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {result && m && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <span className="kpi-label">Net PnL</span>
              <span className={`kpi-val ${m.netPnl >= 0 ? 'pos' : 'neg'}`}>{m.netPnl >= 0 ? '+' : ''}${m.netPnl.toLocaleString()}</span>
              <span className="kpi-sub">Final: ${m.finalEquity.toLocaleString()}</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Return</span>
              <span className={`kpi-val ${m.totalReturnPct >= 0 ? 'pos' : 'neg'}`}>{m.totalReturnPct >= 0 ? '+' : ''}{m.totalReturnPct}%</span>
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
              <span className="kpi-label">Sharpe</span>
              <span className="kpi-val">{m.sharpeRatio}</span>
              <span className="kpi-sub">Sortino: {m.sortinoRatio}</span>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">{result.symbol} ({result.timeframe}) — Custom Overlays &amp; Signals</h3>
              <span className={result.dataSource === 'delta_live' ? 'tag live-feed' : 'tag offline-feed'}>
                {result.dataSource === 'delta_live' ? 'Delta Historical Candles' : 'Offline Demo Feed'}
              </span>
            </div>
            <CandlestickChart candles={result.candles || []} overlays={result.overlays || {}} markers={result.markers || []} height={330} />
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">Equity &amp; Drawdown Curve</h3>
            </div>
            <EquityChart curve={result.equityCurve || []} height={210} />
          </div>
        </>
      )}
    </div>
  );
}
