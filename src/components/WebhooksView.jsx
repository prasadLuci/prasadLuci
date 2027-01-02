import React, { useState, useEffect, useRef } from 'react';
import { apiRequest } from '../api.js';
import { CopyButton } from './CopyButton.jsx';

const DEFAULT_DELTA_TEMPLATE = JSON.stringify(
  {
    strategy_id: 'YOUR_DELTA_STRATEGY_ID',
    symbol: '{{ticker}}',
    side: '{{strategy.order.action}}',
    qty: '{{strategy.order.contracts}}',
  },
  null,
  2
);

function buildSnippet(webhook, secretToken) {
  const sec = secretToken || 'PASTE_YOUR_SECRET_HERE';
  const sym = webhook?.defaultSymbol || 'BTCUSD';
  const url = webhook?.webhookUrl || '';
  const name = webhook?.strategyName || webhook?.name || 'Delta Pine Strategy';
  const strategyJson = JSON.stringify(
    {
      secret: sec,
      action: '{{strategy.order.action}}',
      symbol: webhook?.allowSymbolOverride ? '{{ticker}}' : sym,
      price: '{{strategy.order.price}}',
      comment: '{{strategy.order.comment}}',
      strategy: name,
      bar_time: '{{timenow}}',
    },
    null,
    2
  );
  const pineSnippet = `// TradingView Alert Webhook URL: ${url}
whSecret = "${sec}"
if longCond
    strategy.entry("Long", strategy.long, alert_message='{"secret":"' + whSecret + '","action":"buy","symbol":"${sym}","price":"' + str.tostring(close) + '","comment":"Long Signal"}')
if shortCond
    strategy.entry("Short", strategy.short, alert_message='{"secret":"' + whSecret + '","action":"sell","symbol":"${sym}","price":"' + str.tostring(close) + '","comment":"Short Signal"}')
if closeCond
    strategy.close_all(alert_message='{"secret":"' + whSecret + '","action":"close","symbol":"${sym}","comment":"Exit Signal"}')`;
  return { strategyJson, pineSnippet };
}

export function WebhooksView({
  env,
  tickers,
  customStrategies,
  webhookLogs,
  webhooks,
  setWebhooks,
  deltaWebhooks,
  setDeltaWebhooks,
  user,
  ensureSignedIn,
  refreshData,
  onOpenPineStudio,
  notify,
  initialStrategyId = '',
}) {
  const [subTab, setSubTab] = useState('delta_outbound'); // 'delta_outbound' | 'tv_inbound'

  // --- Tab 1: Paste Webhook Link FROM Delta Exchange Trading Bot (Outbound) ---
  const [dwName, setDwName] = useState('Delta India Trading Bot');
  const [dwEnv, setDwEnv] = useState(env || 'india_prod');
  const [dwUrl, setDwUrl] = useState('');
  const [dwTemplate, setDwTemplate] = useState(DEFAULT_DELTA_TEMPLATE);
  const [dwSymbolFormat, setDwSymbolFormat] = useState('BTCUSD');
  const [dwMode, setDwMode] = useState('paper'); // 'paper' (dry-run) | 'live'
  const [dwConfirmLive, setDwConfirmLive] = useState(false);
  const [dwSaving, setDwSaving] = useState(false);
  const [dwPreview, setDwPreview] = useState(null);
  const [dwPreviewErr, setDwPreviewErr] = useState(null);
  const [dwTestId, setDwTestId] = useState('');
  const [dwTestAction, setDwTestAction] = useState('buy');
  const [dwTestSymbol, setDwTestSymbol] = useState('BTCUSD');
  const [dwTestQty, setDwTestQty] = useState(1);
  const [dwTesting, setDwTesting] = useState(false);
  const [dwTestResult, setDwTestResult] = useState(null);

  // --- Tab 2: Inbound TradingView -> DeltaForge Webhooks ---
  const [name, setName] = useState('TradingView Pine Alert');
  const [mode, setMode] = useState('paper');
  const [targetEnv, setTargetEnv] = useState(env || 'india_prod');
  const [defaultSymbol, setDefaultSymbol] = useState('BTCUSD');
  const [defaultOrderSize, setDefaultOrderSize] = useState(2);
  const [defaultLeverage, setDefaultLeverage] = useState(5);
  const [direction, setDirection] = useState('both');
  const [customStrategyId, setCustomStrategyId] = useState(initialStrategyId || '');
  const [allowSymbolOverride, setAllowSymbolOverride] = useState(true);
  const [allowSizeOverride, setAllowSizeOverride] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState(null);
  const [payloadModalWh, setPayloadModalWh] = useState(null);
  const [testTargetId, setTestTargetId] = useState('');
  const [testAction, setTestAction] = useState('buy');
  const [testSymbol, setTestSymbol] = useState('BTCUSD');
  const [testing, setTesting] = useState(false);
  const [testOutput, setTestOutput] = useState(null);

  const [loading, setLoading] = useState(false);
  const reqEpochRef = useRef(0);

  useEffect(() => {
    setTargetEnv(env || 'india_prod');
    setDwEnv(env || 'india_prod');
  }, [env]);

  useEffect(() => {
    if (initialStrategyId) setCustomStrategyId(initialStrategyId);
  }, [initialStrategyId]);

  useEffect(() => {
    if (!user) {
      setWebhooks([]);
      setDeltaWebhooks([]);
      setRevealedSecret(null);
      setPayloadModalWh(null);
      setTestTargetId('');
      setDwTestId('');
      setTestOutput(null);
      setDwTestResult(null);
      return;
    }
    const epoch = ++reqEpochRef.current;
    setLoading(true);
    Promise.all([
      apiRequest('/api/delta-webhooks', { requireAuth: true }).catch(() => ({ deltaWebhooks: [] })),
      apiRequest('/api/webhooks', { requireAuth: true }).catch(() => ({ webhooks: [] })),
    ])
      .then(([dwRes, whRes]) => {
        if (epoch !== reqEpochRef.current) return;
        const dwList = dwRes.deltaWebhooks || [];
        const whList = whRes.webhooks || [];
        setDeltaWebhooks(dwList);
        setWebhooks(whList);
        if (dwList[0] && !dwTestId) setDwTestId(dwList[0].id);
        if (whList[0] && !testTargetId) {
          setTestTargetId(whList[0].id);
          setTestSymbol(whList[0].defaultSymbol || 'BTCUSD');
        }
      })
      .finally(() => {
        if (epoch === reqEpochRef.current) setLoading(false);
      });
  }, [user]);

  // Debounced live JSON preview for pasted Delta Exchange template
  useEffect(() => {
    if (!user || !dwTemplate.trim()) {
      setDwPreview(null);
      setDwPreviewErr(null);
      return;
    }
    const timer = setTimeout(() => {
      apiRequest('/api/delta-webhooks/preview', {
        method: 'POST',
        requireAuth: true,
        body: {
          messageTemplate: dwTemplate,
          symbolFormat: dwSymbolFormat,
          symbol: dwTestSymbol,
          qty: Number(dwTestQty) || 1,
          action: dwTestAction,
          env: dwEnv,
        },
      })
        .then((res) => {
          setDwPreview(res.renderedJson);
          setDwPreviewErr(null);
        })
        .catch((err) => {
          setDwPreview(null);
          setDwPreviewErr(err.message);
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [user, dwTemplate, dwSymbolFormat, dwTestSymbol, dwTestQty, dwTestAction, dwEnv]);

  async function reloadAll() {
    if (!user) return;
    const [dwRes, whRes] = await Promise.all([
      apiRequest('/api/delta-webhooks', { requireAuth: true }).catch(() => ({ deltaWebhooks: [] })),
      apiRequest('/api/webhooks', { requireAuth: true }).catch(() => ({ webhooks: [] })),
    ]);
    setDeltaWebhooks(dwRes.deltaWebhooks || []);
    setWebhooks(whRes.webhooks || []);
  }

  async function handleSaveDeltaWebhook(e) {
    e.preventDefault();
    const ok = await ensureSignedIn();
    if (!ok) return;
    if (dwMode === 'live' && !dwConfirmLive) {
      return notify('Please tick the confirmation box to enable live orders to Delta Exchange.', 'error');
    }
    setDwSaving(true);
    try {
      const res = await apiRequest('/api/delta-webhooks', {
        method: 'POST',
        requireAuth: true,
        body: {
          name: dwName.trim() || 'Delta Trading Bot Webhook',
          webhookUrl: dwUrl.trim(),
          messageTemplate: dwTemplate.trim(),
          symbolFormat: dwSymbolFormat,
          env: dwEnv,
          mode: dwMode,
          confirmLive: dwConfirmLive,
        },
      });
      await reloadAll();
      setDwTestId(res.deltaWebhook.id);
      setDwUrl('');
      setDwConfirmLive(false);
      notify(`Saved Delta Exchange Trading Bot webhook "${res.deltaWebhook.name}" (${res.deltaWebhook.mode === 'live' ? 'LIVE POST' : 'DRY-RUN'}).`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setDwSaving(false);
    }
  }

  async function toggleDeltaWebhookEnabled(dw) {
    try {
      const res = await apiRequest(`/api/delta-webhooks/${dw.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: { enabled: !dw.enabled },
      });
      setDeltaWebhooks((prev) => prev.map((x) => (x.id === dw.id ? res.deltaWebhook : x)));
      notify(`${dw.name} → ${res.deltaWebhook.enabled ? 'ACTIVE' : 'PAUSED'}`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function toggleDeltaWebhookMode(dw) {
    const nextMode = dw.mode === 'live' ? 'paper' : 'live';
    try {
      const res = await apiRequest(`/api/delta-webhooks/${dw.id}`, {
        method: 'PATCH',
        requireAuth: true,
        body: { mode: nextMode, confirmLive: nextMode === 'live' },
      });
      setDeltaWebhooks((prev) => prev.map((x) => (x.id === dw.id ? res.deltaWebhook : x)));
      notify(`${dw.name} switched to ${nextMode === 'live' ? 'LIVE POST to Delta Exchange' : 'DRY-RUN mode'}.`, nextMode === 'live' ? 'error' : 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function deleteDeltaWebhook(dw) {
    try {
      const res = await apiRequest(`/api/delta-webhooks/${dw.id}`, { method: 'DELETE', requireAuth: true });
      setDeltaWebhooks((prev) => prev.filter((x) => x.id !== dw.id));
      if (dwTestId === dw.id) setDwTestId('');
      notify(`Deleted "${dw.name}"${res.pausedBots ? ` and paused ${res.pausedBots} linked bot(s)` : ''}.`, 'success');
      await refreshData?.();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function testDeltaWebhook(sendReal = false) {
    const ok = await ensureSignedIn();
    if (!ok) return;
    if (!dwTestId) return notify('Select a saved Delta Exchange webhook first.', 'error');
    setDwTesting(true);
    setDwTestResult(null);
    try {
      const res = await apiRequest(`/api/delta-webhooks/${dwTestId}/test`, {
        method: 'POST',
        requireAuth: true,
        body: {
          action: dwTestAction,
          symbol: dwTestSymbol,
          qty: Number(dwTestQty) || 1,
          sendReal,
        },
      });
      setDwTestResult({ ok: true, data: res });
      notify(res.message || 'Delta webhook test completed.', 'success');
      await reloadAll();
    } catch (err) {
      setDwTestResult({ ok: false, data: { error: err.message } });
      notify(err.message, 'error');
    } finally {
      setDwTesting(false);
    }
  }

  // Inbound TradingView handlers
  async function handleCreateInbound(e) {
    e.preventDefault();
    const ok = await ensureSignedIn();
    if (!ok) return;
    setCreating(true);
    try {
      const res = await apiRequest('/api/webhooks', {
        method: 'POST',
        requireAuth: true,
        body: {
          name: name.trim() || 'TradingView Pine Alert',
          mode,
          env: targetEnv,
          defaultSymbol,
          defaultOrderSize: Number(defaultOrderSize),
          defaultLeverage: Number(defaultLeverage),
          direction,
          customStrategyId,
          allowSymbolOverride,
          allowSizeOverride,
        },
      });
      await reloadAll();
      setRevealedSecret({ webhook: res.webhook, secret: res.secret });
      setTestTargetId(res.webhook.id);
      setTestSymbol(res.webhook.defaultSymbol);
      notify('Incoming webhook link created. Copy your secret token now — it is shown once.', 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setCreating(false);
    }
  }

  async function toggleEnabled(wh) {
    try {
      const res = await apiRequest(`/api/webhooks/${wh.id}`, { method: 'PATCH', requireAuth: true, body: { enabled: !wh.enabled } });
      setWebhooks((prev) => prev.map((item) => (item.id === wh.id ? res.webhook : item)));
      notify(`${wh.name} → ${res.webhook.enabled ? 'ACTIVE' : 'PAUSED'}`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function rotateSecret(wh) {
    try {
      const res = await apiRequest(`/api/webhooks/${wh.id}/rotate-secret`, { method: 'POST', requireAuth: true });
      setWebhooks((prev) => prev.map((item) => (item.id === wh.id ? res.webhook : item)));
      setRevealedSecret({ webhook: res.webhook, secret: res.secret });
      notify(`Rotated secret for "${wh.name}".`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function deleteWebhook(wh) {
    try {
      await apiRequest(`/api/webhooks/${wh.id}`, { method: 'DELETE', requireAuth: true });
      setWebhooks((prev) => prev.filter((item) => item.id !== wh.id));
      if (revealedSecret?.webhook?.id === wh.id) setRevealedSecret(null);
      if (payloadModalWh?.id === wh.id) setPayloadModalWh(null);
      if (testTargetId === wh.id) setTestTargetId('');
      notify(`Deleted webhook "${wh.name}".`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function fireTestSignal() {
    const ok = await ensureSignedIn();
    if (!ok) return;
    if (!testTargetId) return notify('Select a webhook to test first.', 'error');
    setTesting(true);
    setTestOutput(null);
    try {
      const wh = webhooks.find((w) => w.id === testTargetId);
      const res = await apiRequest(`/api/webhooks/${testTargetId}/test`, {
        method: 'POST',
        requireAuth: true,
        body: {
          dryRun: wh?.mode === 'live',
          payload: { action: testAction, symbol: testSymbol, comment: 'Manual test signal from Webhooks desk' },
        },
      });
      setTestOutput({ ok: true, data: res });
      notify(res.message || 'Test webhook fired.', 'success');
      await reloadAll();
      await refreshData?.();
    } catch (err) {
      setTestOutput({ ok: false, data: { error: err.message } });
      notify(err.message, 'error');
    } finally {
      setTesting(false);
    }
  }

  const symbols = tickers.length ? tickers.slice(0, 30).map((t) => t.symbol) : ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'];
  const pineList = customStrategies.filter((s) => s.language === 'pinescript');
  const activeRevealSnippet = revealedSecret ? buildSnippet(revealedSecret.webhook, revealedSecret.secret) : null;
  const modalSnippet = payloadModalWh ? buildSnippet(payloadModalWh, revealedSecret?.webhook?.id === payloadModalWh.id ? revealedSecret.secret : 'YOUR_SECRET_TOKEN') : null;
  const originHint = typeof window !== 'undefined' ? window.location.origin : 'https://deltaforge-algo.cloud.run';
  const selectedDw = deltaWebhooks.find((d) => d.id === dwTestId) || null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h3 className="panel-title">Delta Exchange &amp; TradingView Webhooks</h3>
            <div className="lang-toggle" role="group" aria-label="Webhook direction">
              <button
                type="button"
                className={`lang-btn ${subTab === 'delta_outbound' ? 'active' : ''}`}
                aria-pressed={subTab === 'delta_outbound'}
                onClick={() => setSubTab('delta_outbound')}
              >
                From Delta Exchange (Trading Bot)
              </button>
              <button
                type="button"
                className={`lang-btn ${subTab === 'tv_inbound' ? 'active' : ''}`}
                aria-pressed={subTab === 'tv_inbound'}
                onClick={() => setSubTab('tv_inbound')}
              >
                To DeltaForge (TradingView Alerts)
              </button>
            </div>
          </div>
          <span className="tag accent">No API Key Needed for Delta Bot Link</span>
        </div>
        <div className="panel-body">
          {subTab === 'delta_outbound' ? (
            <div className="sec" style={{ fontSize: 12 }}>
              Paste the <strong>Webhook URL</strong> and <strong>Alert Message JSON</strong> generated in{' '}
              <strong>Delta Exchange → AlgoHub → Trading Bot → Create Webhook</strong>. Then attach any Pine Script v5 strategy bot in DeltaForge to automatically send buy, sell, and close orders straight to Delta Exchange — no TradingView paid plan, API keys, or IP whitelisting needed.
            </div>
          ) : (
            <div className="sec" style={{ fontSize: 12 }}>
              Use a unique DeltaForge URL (<code>{originHint}/api/webhooks/tradingview/&lt;ID&gt;</code>) to receive alerts from TradingView into DeltaForge&apos;s risk-gated Paper or Live REST execution engine.
            </div>
          )}
        </div>
      </div>

      {subTab === 'delta_outbound' ? (
        <>
          <div className="two-col">
            <div className="panel">
              <div className="panel-head">
                <h3 className="panel-title">Connect Delta Exchange Trading Bot Webhook</h3>
                <span className={dwMode === 'live' ? 'tag live-mode' : 'tag paper'}>
                  {dwMode === 'live' ? 'LIVE POST' : 'DRY-RUN DEFAULT'}
                </span>
              </div>
              <form className="panel-body" onSubmit={handleSaveDeltaWebhook} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="dw-name">Bot Link Name</label>
                    <input id="dw-name" className="input" maxLength={80} value={dwName} onChange={(e) => setDwName(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="dw-env">Delta Environment</label>
                    <select id="dw-env" className="select" value={dwEnv} onChange={(e) => setDwEnv(e.target.value)}>
                      <option value="india_prod">India Production</option>
                      <option value="india_testnet">India Demo (Testnet)</option>
                      <option value="global_prod">Global Production</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="dw-symfmt">Symbol Format for {'{{ticker}}'}</label>
                    <select id="dw-symfmt" className="select mono" value={dwSymbolFormat} onChange={(e) => setDwSymbolFormat(e.target.value)}>
                      <option value="BTCUSD">BTCUSD (Plain)</option>
                      <option value="SYMBOL.P">BTCUSD.P</option>
                      <option value="DELTAIN:SYMBOL.P">DELTAIN:BTCUSD.P</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="dw-mode">Send Mode</label>
                    <select id="dw-mode" className="select" value={dwMode} onChange={(e) => setDwMode(e.target.value)}>
                      <option value="paper">Dry-Run (Log Only — Safe)</option>
                      <option value="live">Live POST to Delta Exchange</option>
                    </select>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="dw-url">Webhook URL from Delta Exchange (official HTTPS `*.delta.exchange` or `*.deltaex.org`)</label>
                  <input
                    id="dw-url"
                    type="url"
                    className="input mono"
                    placeholder="https://api.india.delta.exchange/..."
                    value={dwUrl}
                    onChange={(e) => setDwUrl(e.target.value)}
                    required
                  />
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    Stored server-side only (masked in UI) — never exposed to browser scripts.
                  </span>
                </div>

                <div className="field">
                  <label htmlFor="dw-tpl">Alert Message JSON from Delta Exchange (keep `strategy_id` &amp; quotes intact)</label>
                  <textarea
                    id="dw-tpl"
                    className="input mono"
                    style={{ minHeight: 118, fontSize: 11.5, lineHeight: 1.45, resize: 'vertical' }}
                    value={dwTemplate}
                    onChange={(e) => setDwTemplate(e.target.value)}
                    required
                  />
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    Supported placeholders: <code>{'{{strategy.order.action}}'}</code> (lowercase buy/sell), <code>{'{{strategy.order.contracts}}'}</code> (whole lots), <code>{'{{ticker}}'}</code>, <code>{'{{close}}'}</code>, <code>{'{{strategy.market_position}}'}</code>, <code>{'{{interval}}'}</code>, <code>{'{{timenow}}'}</code>.
                  </span>
                </div>

                {dwPreviewErr && <div className="banner danger" style={{ fontSize: 11.5 }}>{dwPreviewErr}</div>}
                {dwPreview && !dwPreviewErr && (
                  <div className="field">
                    <label>Live Rendered Preview (sent when Pine triggers)</label>
                    <pre className="code-preview mono" style={{ maxHeight: 115 }}>{dwPreview}</pre>
                  </div>
                )}

                {dwMode === 'live' && (
                  <label className="checkbox-row" style={{ color: 'var(--short)' }}>
                    <input type="checkbox" checked={dwConfirmLive} onChange={(e) => setDwConfirmLive(e.target.checked)} />
                    <span>I confirm live Pine Script signals will POST real market orders to this Delta Exchange Trading Bot webhook.</span>
                  </label>
                )}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn-accent" disabled={dwSaving}>
                    {dwSaving ? 'Saving…' : 'Save Delta Webhook Link'}
                  </button>
                  <button type="button" className="btn" onClick={() => onOpenPineStudio?.()}>
                    Write Pine Script Strategy →
                  </button>
                </div>
              </form>
            </div>

            <div className="panel">
              <div className="panel-head">
                <h3 className="panel-title">Setup Guide &amp; Signal Tester</h3>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <ol className="sec" style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, lineHeight: 1.65 }}>
                  <li>Log in to <strong>Delta Exchange</strong> → <strong>AlgoHub</strong> → <strong>Trading Bot</strong> → <strong>Create Webhook</strong> (requires 2FA).</li>
                  <li>Verify email OTP + 2FA, then copy the <strong>Webhook URL</strong> and <strong>Alert Message JSON</strong>.</li>
                  <li>Paste both into the form on the left and save in <strong>Dry-Run</strong> mode first.</li>
                  <li>Go to <strong>Pine Studio</strong>, write or pick a Pine Script v5 strategy, test it on candles, then click <strong>Deploy as Bot →</strong> and choose <strong>Delta Exchange Webhook Bot</strong>.</li>
                  <li>Switch the saved link to <strong>LIVE POST</strong> once dry-run logs match your expected lots &amp; side.</li>
                </ol>

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
                  <div className="panel-title" style={{ fontSize: 11 }}>Test Outbound Delta Webhook</div>
                  <div className="form-grid">
                    <div className="field">
                      <label htmlFor="dwt-link">Saved Delta Webhook</label>
                      <select id="dwt-link" className="select" value={dwTestId} onChange={(e) => setDwTestId(e.target.value)}>
                        <option value="">Select link…</option>
                        {deltaWebhooks.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.mode})</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="dwt-action">Action</label>
                      <select id="dwt-action" className="select mono" value={dwTestAction} onChange={(e) => setDwTestAction(e.target.value)}>
                        <option value="buy">buy (lowercase)</option>
                        <option value="sell">sell (lowercase)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="dwt-sym">Symbol</label>
                      <select id="dwt-sym" className="select mono" value={dwTestSymbol} onChange={(e) => setDwTestSymbol(e.target.value)}>
                        {symbols.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="dwt-qty">Whole Lots (Qty)</label>
                      <input id="dwt-qty" type="number" min="1" max="100000" step="1" className="input mono" value={dwTestQty} onChange={(e) => setDwTestQty(e.target.value)} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-sm btn-accent" disabled={dwTesting || !dwTestId} onClick={() => testDeltaWebhook(false)}>
                      {dwTesting ? 'Running…' : 'Dry-Run Preview'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-outline"
                      disabled={dwTesting || !dwTestId || selectedDw?.mode !== 'live'}
                      onClick={() => testDeltaWebhook(true)}
                      title={selectedDw?.mode !== 'live' ? 'Switch this webhook to LIVE POST to send a real order test' : 'Sends a real order to Delta Exchange'}
                    >
                      Send Real Test to Delta
                    </button>
                  </div>
                  {dwTestResult && (
                    <pre className="code-preview mono" style={{ borderColor: dwTestResult.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)', maxHeight: 145 }}>
                      {JSON.stringify(dwTestResult.data, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">Saved Delta Exchange Bot Webhooks ({deltaWebhooks.length})</h3>
              {loading && <span className="muted" style={{ fontSize: 11 }}>Loading…</span>}
            </div>
            <div className="table-wrap">
              {!user ? (
                <div className="empty-state">
                  <button type="button" className="btn btn-accent" onClick={ensureSignedIn}>Sign in with Google</button>
                  <div style={{ marginTop: 8 }}>to connect your Delta Exchange Trading Bot webhook link.</div>
                </div>
              ) : deltaWebhooks.length === 0 ? (
                <div className="empty-state">No Delta Exchange webhook links saved yet. Paste your URL &amp; JSON message from Delta Exchange above.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name / Env</th>
                      <th>Delta URL (Masked)</th>
                      <th>Strategy ID Hint</th>
                      <th>Send Mode</th>
                      <th>Stats (OK / Fail / Dry)</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deltaWebhooks.map((dw) => (
                      <tr key={dw.id}>
                        <td>
                          <strong>{dw.name}</strong>
                          <div className="muted mono" style={{ fontSize: 10 }}>{dw.env} · {dw.symbolFormat}</div>
                        </td>
                        <td className="mono sec" style={{ fontSize: 11 }}>{dw.maskedUrl}</td>
                        <td className="mono muted">{dw.strategyIdHint || '—'}</td>
                        <td>
                          <span className={dw.mode === 'live' ? 'tag live-mode' : 'tag paper'}>
                            {dw.mode === 'live' ? 'LIVE POST' : 'DRY-RUN'}
                          </span>
                        </td>
                        <td className="mono">
                          <span className="pos">{dw.stats?.succeeded || 0}</span> / <span className="neg">{dw.stats?.failed || 0}</span> / <span className="muted">{dw.stats?.dryRuns || 0}</span>
                        </td>
                        <td>
                          <span className={`tag ${dw.enabled ? 'running' : 'paused'}`}>{dw.enabled ? 'Active' : 'Paused'}</span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 5 }}>
                            <button type="button" className="btn btn-sm" onClick={() => toggleDeltaWebhookMode(dw)}>
                              {dw.mode === 'live' ? 'Set Dry-Run' : 'Arm Live'}
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => toggleDeltaWebhookEnabled(dw)}>
                              {dw.enabled ? 'Pause' : 'Resume'}
                            </button>
                            <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => deleteDeltaWebhook(dw)}>
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          {revealedSecret && activeRevealSnippet && (
            <div className="panel" style={{ borderColor: 'rgba(16, 185, 129, 0.45)', background: 'rgba(16, 185, 129, 0.04)' }}>
              <div className="panel-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h3 className="panel-title" style={{ color: 'var(--long)' }}>
                    Save Your Webhook Credentials — {revealedSecret.webhook.name}
                  </h3>
                  <span className="tag running">Shown Once</span>
                </div>
                <button type="button" className="btn btn-sm" onClick={() => setRevealedSecret(null)}>Dismiss</button>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="field">
                  <label>Webhook URL (paste into TradingView → Notifications → Webhook URL)</label>
                  <div className="copy-row">
                    <input readOnly className="input mono" value={revealedSecret.webhook.webhookUrl} />
                    <CopyButton text={revealedSecret.webhook.webhookUrl} label="Copy URL" ariaLabel="Copy webhook URL" />
                  </div>
                </div>
                <div className="field">
                  <label>Webhook Secret Token (stored hashed — save this safely)</label>
                  <div className="copy-row">
                    <input readOnly className="input mono" value={revealedSecret.secret} />
                    <CopyButton text={revealedSecret.secret} label="Copy Secret" ariaLabel="Copy webhook secret token" />
                  </div>
                </div>
                <div className="two-col">
                  <div className="field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <label>TradingView Alert Message (JSON)</label>
                      <CopyButton text={activeRevealSnippet.strategyJson} label="Copy JSON" ariaLabel="Copy TradingView alert JSON" />
                    </div>
                    <pre className="code-preview mono">{activeRevealSnippet.strategyJson}</pre>
                  </div>
                  <div className="field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <label>Pine Script v5 Webhook Snippet</label>
                      <CopyButton text={activeRevealSnippet.pineSnippet} label="Copy Pine" ariaLabel="Copy Pine Script webhook snippet" />
                    </div>
                    <pre className="code-preview mono">{activeRevealSnippet.pineSnippet}</pre>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="two-col">
            <div className="panel">
              <div className="panel-head">
                <h3 className="panel-title">Create Incoming Webhook Link</h3>
                <span className={mode === 'live' ? 'tag live-mode' : 'tag paper'}>{mode.toUpperCase()}</span>
              </div>
              <form className="panel-body" onSubmit={handleCreateInbound} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="wh-name">Webhook Name</label>
                    <input id="wh-name" className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="wh-mode">Execution Mode</label>
                    <select id="wh-mode" className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
                      <option value="paper">Paper Simulation (Safe Default)</option>
                      <option value="live">Live Delta Exchange (API Key)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="wh-env">Delta Environment</label>
                    <select id="wh-env" className="select" value={targetEnv} onChange={(e) => setTargetEnv(e.target.value)}>
                      <option value="india_prod">India Production</option>
                      <option value="india_testnet">India Demo (Testnet)</option>
                      <option value="global_prod">Global Production</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="wh-sym">Default Symbol</label>
                    <select id="wh-sym" className="select mono" value={defaultSymbol} onChange={(e) => setDefaultSymbol(e.target.value)}>
                      {symbols.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="wh-size">Contracts / Alert</label>
                    <input id="wh-size" type="number" min="1" max="100000" className="input mono" value={defaultOrderSize} onChange={(e) => setDefaultOrderSize(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="wh-lev">Leverage (x)</label>
                    <input id="wh-lev" type="number" min="1" max="100" className="input mono" value={defaultLeverage} onChange={(e) => setDefaultLeverage(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="wh-dir">Allowed Direction</label>
                    <select id="wh-dir" className="select" value={direction} onChange={(e) => setDirection(e.target.value)}>
                      <option value="both">Long &amp; Short</option>
                      <option value="long">Long Only</option>
                      <option value="short">Short Only</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="wh-strat">Link Pine / Code Strategy (Optional)</label>
                    <select id="wh-strat" className="select" value={customStrategyId} onChange={(e) => setCustomStrategyId(e.target.value)}>
                      <option value="">None (TradingView External)</option>
                      {pineList.map((s) => <option key={s.id} value={s.id}>Pine: {s.name}</option>)}
                      {customStrategies.filter((s) => s.language !== 'pinescript').map((s) => <option key={s.id} value={s.id}>JS: {s.name}</option>)}
                    </select>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', paddingTop: 4 }}>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={allowSymbolOverride} onChange={(e) => setAllowSymbolOverride(e.target.checked)} />
                    <span>Allow dynamic symbol (<code>{'{{ticker}}'}</code>)</span>
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={allowSizeOverride} onChange={(e) => setAllowSizeOverride(e.target.checked)} />
                    <span>Allow contract size override</span>
                  </label>
                </div>
                <button type="submit" className="btn btn-accent" disabled={creating}>
                  {creating ? 'Generating…' : 'Generate Incoming Webhook Link'}
                </button>
              </form>
            </div>

            <div className="panel">
              <div className="panel-head">
                <h3 className="panel-title">Incoming Signal Tester</h3>
                <span className="tag">{webhooks.find((w) => w.id === testTargetId)?.mode === 'live' ? 'Live Dry-Run Only' : 'Executes Paper'}</span>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="wt-target">Target Webhook</label>
                    <select id="wt-target" className="select" value={testTargetId} onChange={(e) => setTestTargetId(e.target.value)}>
                      <option value="">Select webhook…</option>
                      {webhooks.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.mode})</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="wt-action">Signal Action</label>
                    <select id="wt-action" className="select mono" value={testAction} onChange={(e) => setTestAction(e.target.value)}>
                      <option value="buy">buy (Enter Long)</option>
                      <option value="sell">sell (Enter Short)</option>
                      <option value="close">close (Exit Position)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="wt-sym">Symbol</label>
                    <select id="wt-sym" className="select mono" value={testSymbol} onChange={(e) => setTestSymbol(e.target.value)}>
                      {symbols.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
                <button type="button" className="btn btn-long" disabled={testing || !testTargetId} onClick={fireTestSignal}>
                  {testing ? 'Sending Test Alert…' : 'Fire Test Webhook Signal'}
                </button>
                {testOutput && (
                  <pre className="code-preview mono" style={{ borderColor: testOutput.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)', maxHeight: 150 }}>
                    {JSON.stringify(testOutput.data, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3 className="panel-title">Your Incoming TradingView Links ({webhooks.length})</h3>
            </div>
            <div className="table-wrap">
              {!user ? (
                <div className="empty-state">
                  <button type="button" className="btn btn-accent" onClick={ensureSignedIn}>Sign in with Google</button>
                </div>
              ) : webhooks.length === 0 ? (
                <div className="empty-state">No incoming webhook links created yet.</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name / Strategy</th>
                      <th>Webhook URL</th>
                      <th>Mode / Env</th>
                      <th>Defaults</th>
                      <th>Secret</th>
                      <th>Stats (Rx / Exec / Rej)</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {webhooks.map((wh) => (
                      <tr key={wh.id}>
                        <td><strong>{wh.name}</strong>{wh.strategyName && <div className="muted" style={{ fontSize: 10.5 }}>{wh.strategyName}</div>}</td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <code className="mono sec" style={{ fontSize: 11 }}>{wh.webhookUrl.slice(0, 44)}…</code>
                            <CopyButton text={wh.webhookUrl} compact ariaLabel={`Copy URL for ${wh.name}`} />
                          </div>
                        </td>
                        <td><span className={wh.mode === 'live' ? 'tag live-mode' : 'tag paper'}>{wh.mode}</span><div className="muted mono" style={{ fontSize: 10 }}>{wh.env}</div></td>
                        <td className="mono">{wh.defaultSymbol} · {wh.defaultOrderSize} @ {wh.defaultLeverage}x</td>
                        <td className="mono muted">{wh.secretHint}</td>
                        <td className="mono">{wh.stats?.received || 0} / <span className="pos">{wh.stats?.executed || 0}</span> / <span className="neg">{(wh.stats?.rejected || 0) + (wh.stats?.errors || 0)}</span></td>
                        <td><span className={`tag ${wh.enabled ? 'running' : 'paused'}`}>{wh.enabled ? 'Active' : 'Paused'}</span></td>
                        <td>
                          <div style={{ display: 'flex', gap: 5 }}>
                            <button type="button" className="btn btn-sm" onClick={() => setPayloadModalWh(wh)}>JSON</button>
                            <button type="button" className="btn btn-sm" onClick={() => toggleEnabled(wh)}>{wh.enabled ? 'Pause' : 'Resume'}</button>
                            <button type="button" className="btn btn-sm" onClick={() => rotateSecret(wh)}>Rotate</button>
                            <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => deleteWebhook(wh)}>Delete</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}

      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Webhook Delivery History ({webhookLogs.length})</h3>
          <span className="muted" style={{ fontSize: 11 }}>Secrets &amp; strategy IDs redacted • Live updates</span>
        </div>
        <div className="table-wrap">
          {webhookLogs.length === 0 ? (
            <div className="empty-state">No webhook deliveries yet. Run a dry-run test above or start a Pine Script bot.</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Dir</th>
                  <th>Webhook</th>
                  <th>Status</th>
                  <th>Action</th>
                  <th>Symbol</th>
                  <th>Qty / Price</th>
                  <th>Outcome / Message</th>
                </tr>
              </thead>
              <tbody>
                {webhookLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="mono muted" style={{ fontSize: 11 }}>
                      {log.receivedAt ? new Date(log.receivedAt).toLocaleString() : '—'}
                    </td>
                    <td>
                      <span className={`tag ${log.direction === 'outbound' ? 'accent' : ''}`}>
                        {log.direction === 'outbound' ? 'OUT → DELTA' : 'IN ← TV'}
                      </span>
                    </td>
                    <td>{log.webhookName || log.webhookId?.slice(0, 8)}</td>
                    <td>
                      <span className={`tag ${log.status === 'executed' ? 'approved' : log.status === 'ignored' ? 'paused' : 'blocked'}`}>
                        {log.status}
                      </span>
                    </td>
                    <td className="mono">{log.action}</td>
                    <td className="mono">{log.symbol || '—'}</td>
                    <td className="mono">{log.size ? `${log.size}` : '—'}{log.price ? ` @ ${log.price}` : ''}</td>
                    <td style={{ maxWidth: 340, whiteSpace: 'normal', fontSize: 11.5 }} className="sec">
                      {log.message}
                      {log.exchangeOrderId && <div className="muted mono" style={{ fontSize: 10 }}>Order #{log.exchangeOrderId}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {payloadModalWh && modalSnippet && (
        <div className="modal-backdrop" onClick={() => setPayloadModalWh(null)}>
          <div className="modal-box" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-head">
              <h3 className="panel-title">TradingView Setup — {payloadModalWh.name}</h3>
              <button type="button" className="btn btn-sm" onClick={() => setPayloadModalWh(null)}>Close</button>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <label>Webhook URL</label>
                <div className="copy-row">
                  <input readOnly className="input mono" value={payloadModalWh.webhookUrl} />
                  <CopyButton text={payloadModalWh.webhookUrl} label="Copy URL" ariaLabel="Copy webhook URL" />
                </div>
              </div>
              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label>TradingView Alert Message JSON</label>
                  <CopyButton text={modalSnippet.strategyJson} label="Copy JSON" ariaLabel="Copy alert message JSON" />
                </div>
                <pre className="code-preview mono">{modalSnippet.strategyJson}</pre>
              </div>
              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label>Pine Script v5 Alert Helper</label>
                  <CopyButton text={modalSnippet.pineSnippet} label="Copy Pine" ariaLabel="Copy Pine Script alert helper" />
                </div>
                <pre className="code-preview mono">{modalSnippet.pineSnippet}</pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
