import React, { useState, useEffect, useRef } from 'react';
import { apiRequest } from '../api.js';
import { CandlestickChart, EquityChart } from './Charts.jsx';
import { PineHighlight } from './PineHighlight.jsx';
import { CopyButton } from './CopyButton.jsx';

const JS_API_HELPERS = [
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
  "signal(i, 'long' | 'short' | 'close', 'Reason')",
  "plot('Name', seriesArray, '#38bdf8')",
  'log(...values)',
];

const PINE_HELPERS = [
  '//@version=5',
  'strategy("Title", overlay=true)',
  'input.int(9, "Label") / input.float(...) / input.bool(...)',
  'open, high, low, close, volume, hl2, hlc3, ohlc4, bar_index',
  'Lookback indexing: close[1], myVar[2], ta.highest(high, 20)[1]',
  'var float x = na   |   x := close * 0.98',
  'ta.sma / ta.ema / ta.rma / ta.wma / ta.rsi / ta.atr / ta.stdev',
  '[m, s, h] = ta.macd(close, 12, 26, 9)',
  '[basis, upper, lower] = ta.bb(close, 20, 2)',
  '[st, dir] = ta.supertrend(3.0, 10)   (-1=up, 1=down)',
  '[diPlus, diMinus, adx] = ta.dmi(14, 14)',
  'ta.vwap / ta.highest / ta.lowest / ta.stoch / ta.change',
  'ta.crossover(a, b) / ta.crossunder(a, b) / ta.cross(a, b)',
  'ta.valuewhen / ta.barssince / ta.cum / nz(x, 0) / na(x)',
  'strategy.entry("Long", strategy.long, comment="...")',
  'strategy.close("Long") / strategy.close_all()',
  'strategy.exit("XL", from_entry="Long", stop=..., limit=...)',
  'plot(series, "Label", color=color.aqua)',
  'alertcondition(cond, title="...", message="...")',
];

export function CodeLabView({
  env,
  tickers,
  customStrategies,
  webhooks = [],
  user,
  ensureSignedIn,
  onDeployCustomBot,
  onOpenWebhooks,
  notify,
}) {
  const [language, setLanguage] = useState('pinescript');
  const [jsTemplates, setJsTemplates] = useState([]);
  const [pineTemplates, setPineTemplates] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [name, setName] = useState('EMA Cross + RSI Filter');
  const [description, setDescription] = useState('');
  const [symbol, setSymbol] = useState('BTCUSD');
  const [resolution, setResolution] = useState('15m');
  const [limit, setLimit] = useState(240);
  const [leverage, setLeverage] = useState(5);
  const [initialCapital, setInitialCapital] = useState(10000);
  const [paramsText, setParamsText] = useState(
    JSON.stringify({ fastLen: 9, slowLen: 21, rsiLen: 14, stopLossPct: 1.5, takeProfitPct: 3.2 }, null, 2)
  );
  const [code, setCode] = useState('//@version=5\n// Loading Pine Script templates...');
  const [pineMeta, setPineMeta] = useState(null);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [consoleLogs, setConsoleLogs] = useState([]);
  const [selectedWebhookId, setSelectedWebhookId] = useState('');

  const gutterRef = useRef(null);
  const highlightRef = useRef(null);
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
      setSelectedWebhookId('');
    }
  }, [user?.uid]);

  useEffect(() => {
    apiRequest('/api/custom-strategies/templates')
      .then((d) => {
        const jsList = d.templates || [];
        const pList = d.pineTemplates || [];
        setJsTemplates(jsList);
        setPineTemplates(pList);
        if (pList[0]) {
          setLanguage('pinescript');
          setName(pList[0].name);
          setDescription(pList[0].description || '');
          setResolution(pList[0].defaultTimeframe || '15m');
          setParamsText(JSON.stringify(pList[0].defaultParams || {}, null, 2));
          setCode(pList[0].code);
        } else if (jsList[0]) {
          setLanguage('javascript');
          setName(jsList[0].name);
          setDescription(jsList[0].description || '');
          setResolution(jsList[0].defaultTimeframe || '15m');
          setParamsText(JSON.stringify(jsList[0].defaultParams || {}, null, 2));
          setCode(jsList[0].code);
        }
      })
      .catch(() => {});
  }, []);

  // Debounced live Pine Script metadata inspection (auto-extracts input.* and alertcondition)
  useEffect(() => {
    if (language !== 'pinescript' || !code.trim()) {
      setPineMeta(null);
      return;
    }
    const timer = setTimeout(() => {
      apiRequest('/api/custom-strategies/pine-inspect', {
        method: 'POST',
        body: { code },
      })
        .then((res) => setPineMeta(res.meta || null))
        .catch(() => {});
    }, 450);
    return () => clearTimeout(timer);
  }, [code, language]);

  const templates = language === 'pinescript' ? pineTemplates : jsTemplates;
  const lineCount = Math.max(14, code.split('\n').length);
  const lineNumbers = Array.from({ length: lineCount }, (_, i) => i + 1).join('\n');

  function switchLanguage(nextLang) {
    if (nextLang === language) return;
    setLanguage(nextLang);
    setActiveId(null);
    setResult(null);
    setErrorMsg(null);
    const list = nextLang === 'pinescript' ? pineTemplates : jsTemplates;
    if (list[0]) {
      setName(list[0].name);
      setDescription(list[0].description || '');
      setResolution(list[0].defaultTimeframe || '15m');
      setParamsText(JSON.stringify(list[0].defaultParams || {}, null, 2));
      setCode(list[0].code);
      setConsoleLogs([`Switched to ${nextLang === 'pinescript' ? 'Pine Script v5' : 'JavaScript WASM'} studio.`]);
    }
  }

  function loadTemplate(tpl) {
    setActiveId(null);
    setLanguage(tpl.language || language);
    setName(tpl.name);
    setDescription(tpl.description || '');
    setResolution(tpl.defaultTimeframe || '15m');
    setParamsText(JSON.stringify(tpl.defaultParams || {}, null, 2));
    setCode(tpl.code);
    setErrorMsg(null);
    setConsoleLogs([`Loaded template: ${tpl.name}`]);
  }

  function loadSaved(cs) {
    const lang = cs.language === 'pinescript' ? 'pinescript' : 'javascript';
    setActiveId(cs.id);
    setLanguage(lang);
    setName(cs.name);
    setDescription(cs.description || '');
    setResolution(cs.defaultTimeframe || '15m');
    setParamsText(JSON.stringify(cs.params || {}, null, 2));
    setCode(cs.code);
    setErrorMsg(null);
    setConsoleLogs([`Opened saved ${lang === 'pinescript' ? 'Pine Script' : 'JS'} strategy: ${cs.name}`]);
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
          language,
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
        `✓ Executed ${language === 'pinescript' ? 'Pine v5' : 'JS'} in ${res.durationMs}ms • ${res.signalCount} signal(s) • ${res.metrics?.totalTrades || 0} trade(s)`,
        ...(res.warnings || []).map((w) => `⚠ ${w}`),
        ...(res.logs || []),
      ]);
      notify(`${language === 'pinescript' ? 'Pine Script' : 'Custom strategy'} ran in ${res.durationMs}ms.`, 'success');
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
          body: { name, description, language, code, defaultTimeframe: resolution, params: parsedParams },
        });
        if (epoch !== reqEpochRef.current) return;
        notify(`Updated "${res.customStrategy.name}".`, 'success');
      } else {
        const res = await apiRequest('/api/custom-strategies', {
          method: 'POST',
          requireAuth: true,
          body: { name, description, language, code, defaultTimeframe: resolution, params: parsedParams },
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

  async function handleDeploy(targetMode = 'webhook') {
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
          body: { name, description, language, code, defaultTimeframe: resolution, params: parsedParams },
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
        mode: targetMode,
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
      const pad = language === 'pinescript' ? '    ' : '  ';
      const next = `${code.slice(0, start)}${pad}${code.slice(end)}`;
      setCode(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + pad.length;
      });
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runCode();
    }
  }

  function syncScroll(e) {
    const top = e.target.scrollTop;
    const left = e.target.scrollLeft;
    if (gutterRef.current) gutterRef.current.scrollTop = top;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = top;
      highlightRef.current.scrollLeft = left;
    }
  }

  const symbols = tickers.length ? tickers.slice(0, 30).map((t) => t.symbol) : ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'];
  const m = result?.metrics;
  const activeWh = webhooks.find((w) => w.id === selectedWebhookId) || webhooks[0] || null;
  const originHint = typeof window !== 'undefined' ? window.location.origin : 'https://deltaforge-algo.cloud.run';
  const tvUrl = activeWh ? activeWh.webhookUrl : `${originHint}/api/webhooks/tradingview/<WEBHOOK_ID>`;
  const tvJson = JSON.stringify(
    {
      secret: activeWh ? `YOUR_SECRET (${activeWh.secretHint})` : 'YOUR_WEBHOOK_SECRET',
      action: '{{strategy.order.action}}',
      symbol,
      price: '{{strategy.order.price}}',
      strategy: name,
      comment: '{{strategy.order.comment}}',
      bar_time: '{{timenow}}',
    },
    null,
    2
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h3 className="panel-title">Pine Script Studio &amp; Code Lab</h3>
            <div className="lang-toggle" role="group" aria-label="Strategy language">
              <button
                type="button"
                className={`lang-btn ${language === 'pinescript' ? 'active' : ''}`}
                aria-pressed={language === 'pinescript'}
                onClick={() => switchLanguage('pinescript')}
              >
                Pine Script v5
              </button>
              <button
                type="button"
                className={`lang-btn ${language === 'javascript' ? 'active' : ''}`}
                aria-pressed={language === 'javascript'}
                onClick={() => switchLanguage('javascript')}
              >
                JavaScript
              </button>
            </div>
            <span className="tag accent">Isolated WASM Sandbox</span>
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
            <button type="button" className="btn btn-sm" onClick={() => onOpenWebhooks?.(activeId || '')}>
              Delta Webhooks →
            </button>
            <button type="button" className="btn btn-sm btn-long" onClick={() => handleDeploy('webhook')}>
              Run via Delta Webhook Bot →
            </button>
            <button type="button" className="btn btn-sm" onClick={() => handleDeploy('paper')}>
              Paper Bot →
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
            <span className="muted" style={{ fontSize: 11, fontWeight: 600 }}>
              {language === 'pinescript' ? 'PINE v5 TEMPLATES:' : 'JS TEMPLATES:'}
            </span>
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
                <div className="code-editor-overlay">
                  <pre ref={highlightRef} className="code-highlight" aria-hidden="true">
                    <PineHighlight code={code} language={language} />
                  </pre>
                  <textarea
                    ref={editorRef}
                    aria-label={language === 'pinescript' ? 'Pine Script v5 strategy code' : 'Custom strategy JavaScript code'}
                    className="code-textarea overlaid"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    onKeyDown={handleKeyDown}
                    onScroll={syncScroll}
                  />
                </div>
              </div>

              <div className="code-console">
                <div style={{ fontSize: 10, letterSpacing: '0.06em', color: 'var(--text-muted)', marginBottom: 4 }}>
                  CONSOLE OUTPUT
                </div>
                {consoleLogs.length === 0 ? (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Click Run &amp; Backtest to evaluate your {language === 'pinescript' ? 'Pine Script v5' : 'JavaScript'} strategy on Delta Exchange candles.
                  </div>
                ) : (
                  consoleLogs.map((ln, idx) => (
                    <div
                      key={idx}
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        color: ln.startsWith('✕') ? 'var(--short)' : ln.startsWith('✓') ? 'var(--long)' : ln.startsWith('⚠') ? 'var(--warn)' : 'var(--text-secondary)',
                      }}
                    >
                      {ln}
                    </div>
                  ))
                )}
              </div>

              {language === 'pinescript' && (
                <div className="panel" style={{ background: 'var(--bg-canvas)' }}>
                  <div className="panel-head" style={{ padding: '7px 10px' }}>
                    <span className="panel-title" style={{ fontSize: 10.5 }}>TradingView Webhook Alert Bridge</span>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {webhooks.length > 0 && (
                        <select
                          aria-label="Select webhook for alert payload"
                          className="select"
                          style={{ padding: '3px 6px', fontSize: 11, width: 'auto' }}
                          value={activeWh?.id || ''}
                          onChange={(e) => setSelectedWebhookId(e.target.value)}
                        >
                          {webhooks.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.mode})</option>)}
                        </select>
                      )}
                      <CopyButton text={tvJson} label="Copy Alert JSON" ariaLabel="Copy TradingView alert JSON" />
                      <CopyButton text={tvUrl} label="Copy URL" ariaLabel="Copy webhook URL" />
                    </div>
                  </div>
                  <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="mono sec" style={{ fontSize: 11 }}>
                      URL: <code>{tvUrl}</code>
                    </div>
                    <pre className="code-preview mono" style={{ margin: 0, maxHeight: 130 }}>{tvJson}</pre>
                    <div className="muted" style={{ fontSize: 10.5 }}>
                      Run this Pine strategy directly here on Delta Exchange candles, OR paste the URL + JSON above into a TradingView Alert for instant webhook execution.
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              {language === 'pinescript' && pineMeta?.inputs?.length > 0 && (
                <div className="panel" style={{ background: 'var(--bg-canvas)' }}>
                  <div className="panel-head" style={{ padding: '6px 10px' }}>
                    <span className="panel-title" style={{ fontSize: 10.5 }}>Detected Pine Inputs ({pineMeta.inputs.length})</span>
                  </div>
                  <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {pineMeta.inputs.map((inp) => (
                      <div key={inp.key} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                        <span className="sec">{inp.label} <code className="muted">({inp.key})</code></span>
                        <span className="mono" style={{ color: 'var(--accent)' }}>{String(inp.defaultValue)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="field">
                <label htmlFor="cl-params">Parameter Overrides (JSON)</label>
                <textarea
                  id="cl-params"
                  className="input mono"
                  style={{ minHeight: 120, fontSize: 11.5, lineHeight: 1.45, resize: 'vertical' }}
                  value={paramsText}
                  onChange={(e) => setParamsText(e.target.value)}
                />
              </div>

              <div className="panel" style={{ background: 'var(--bg-canvas)' }}>
                <div className="panel-head" style={{ padding: '6px 10px' }}>
                  <span className="panel-title" style={{ fontSize: 10.5 }}>
                    {language === 'pinescript' ? 'Pine Script v5 Reference' : 'Sandbox JS API Reference'}
                  </span>
                </div>
                <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 210, overflowY: 'auto' }}>
                  {(language === 'pinescript' ? PINE_HELPERS : JS_API_HELPERS).map((line) => (
                    <code key={line} className="mono sec" style={{ fontSize: 10.5 }}>{line}</code>
                  ))}
                </div>
              </div>

              <div className="panel" style={{ background: 'var(--bg-canvas)' }}>
                <div className="panel-head" style={{ padding: '6px 10px' }}>
                  <span className="panel-title" style={{ fontSize: 10.5 }}>Saved Strategies ({customStrategies.length})</span>
                </div>
                <div style={{ padding: 6, maxHeight: 170, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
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
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 2 }}>
                            <span className="tag" style={{ fontSize: 9, padding: '1px 4px' }}>
                              {cs.language === 'pinescript' ? 'PINE v5' : 'JS'}
                            </span>
                            <span className="muted mono" style={{ fontSize: 10 }}>{cs.defaultTimeframe || '15m'}</span>
                          </div>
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
              <h3 className="panel-title">{result.symbol} ({result.timeframe}) — Strategy Overlays &amp; Signals</h3>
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
