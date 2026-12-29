import React, { useState, useEffect, useRef } from 'react';
import { apiRequest } from '../api.js';

export function ApiKeysView({
  environments,
  env,
  onEnvChange,
  keyStatus,
  user,
  ensureSignedIn,
  refreshKeys,
  refreshUserData,
  notify,
}) {
  const [label, setLabel] = useState('Primary Algo Key');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [diag, setDiag] = useState(null);
  const prevUidRef = useRef(user?.uid || null);
  const reqEpochRef = useRef(0);

  useEffect(() => {
    const nextUid = user?.uid || null;
    const prevUid = prevUidRef.current;
    prevUidRef.current = nextUid;
    if (prevUid !== null && prevUid !== nextUid) {
      reqEpochRef.current += 1;
      setApiKey('');
      setApiSecret('');
      setDiag(null);
      setBusy(false);
      setTesting(false);
    }
  }, [user?.uid]);

  const envObj = environments.find((e) => e.id === env) || environments[0];
  const connected = keyStatus?.keys?.[env] || null;
  const persistence = keyStatus?.persistenceMode || 'encrypted_session_memory';

  async function handleConnect(e) {
    e.preventDefault();
    const epoch = reqEpochRef.current;
    setDiag(null);
    setBusy(true);
    try {
      const ok = await ensureSignedIn();
      if (epoch !== reqEpochRef.current) return;
      if (!ok) {
        setBusy(false);
        return;
      }
      const res = await apiRequest('/api/keys/connect', {
        method: 'POST',
        requireAuth: true,
        body: { env, label, apiKey, apiSecret },
      });
      if (epoch !== reqEpochRef.current) return;
      setApiKey('');
      setApiSecret('');
      setDiag({
        ok: true,
        title: 'API Key Verified & Encrypted',
        detail: `Authenticated ${envObj?.label} wallet endpoint (${res.key?.latencyMs || '-'}ms). Key stored as ${res.key?.maskedKey}.`,
        balances: res.balances || [],
      });
      notify(`Connected ${envObj?.label} API key successfully.`, 'success');
      await (refreshUserData ? refreshUserData() : refreshKeys());
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      setDiag({
        ok: false,
        title: err.code || 'Verification Failed',
        detail: err.message,
        hint: err.hint,
        clientIp: err.clientIp,
      });
      notify(err.message, 'error');
    } finally {
      if (epoch === reqEpochRef.current) setBusy(false);
    }
  }

  async function handleTest() {
    const epoch = reqEpochRef.current;
    setTesting(true);
    setDiag(null);
    try {
      const res = await apiRequest('/api/keys/test', {
        method: 'POST',
        requireAuth: true,
        body: { env },
      });
      if (epoch !== reqEpochRef.current) return;
      setDiag({
        ok: true,
        title: 'Signature & Connectivity Check Passed',
        detail: `Round-trip latency: ${res.verification.latencyMs}ms • Read Wallet OK • Read Positions ${res.verification.permissions?.readPositions ? 'OK' : 'Restricted'} • Read Orders ${res.verification.permissions?.readOrders ? 'OK' : 'Restricted'}`,
        balances: res.verification.balances || [],
      });
      notify('API key check passed.', 'success');
      await refreshKeys();
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      setDiag({
        ok: false,
        title: err.code || 'Connection Check Failed',
        detail: err.message,
        hint: err.hint,
        clientIp: err.clientIp,
      });
      notify(err.message, 'error');
    } finally {
      if (epoch === reqEpochRef.current) setTesting(false);
    }
  }

  async function handleDisconnect() {
    const epoch = reqEpochRef.current;
    setBusy(true);
    try {
      await apiRequest(`/api/keys?env=${encodeURIComponent(env)}`, {
        method: 'DELETE',
        requireAuth: true,
      });
      if (epoch !== reqEpochRef.current) return;
      setDiag(null);
      notify(`Disconnected ${envObj?.label} API key and disarmed live mode.`, 'success');
      await (refreshUserData ? refreshUserData() : refreshKeys());
    } catch (err) {
      if (epoch !== reqEpochRef.current) return;
      notify(err.message, 'error');
    } finally {
      if (epoch === reqEpochRef.current) setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <h3 className="panel-title">Delta Exchange API Key Vault</h3>
          <span className={persistence === 'encrypted_persistent' ? 'tag live-feed' : 'tag paper'}>
            {persistence === 'encrypted_persistent' ? 'AES-256-GCM Persistent' : 'AES-256-GCM Session Memory'}
          </span>
        </div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {environments.map((eObj) => {
              const has = Boolean(keyStatus?.keys?.[eObj.id]?.verified);
              return (
                <button
                  key={eObj.id}
                  type="button"
                  className={`btn btn-sm ${env === eObj.id ? 'btn-accent' : ''}`}
                  onClick={() => {
                    onEnvChange(eObj.id);
                    setDiag(null);
                  }}
                >
                  <span className="status-dot" style={{ color: has ? (env === eObj.id ? '#06121b' : 'var(--long)') : 'var(--text-muted)' }} />
                  {eObj.label}
                </button>
              );
            })}
          </div>

          {envObj && (
            <div className="banner info">
              <div>
                <strong>{envObj.label}</strong> — <span className="mono">{envObj.restUrl}</span>
                <div style={{ fontSize: 11.5, marginTop: 2, opacity: 0.9 }}>{envObj.settlementNote}</div>
              </div>
              <a href={envObj.apiMgmtUrl} target="_blank" rel="noopener noreferrer" style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
                Open API Keys ↗
              </a>
            </div>
          )}

          {persistence !== 'encrypted_persistent' && (
            <div className="banner warn" style={{ fontSize: 11.5 }}>
              API secrets are encrypted in server RAM with AES-256-GCM for this server session and never sent back to the browser or written plaintext to storage. Set <code>VAULT_ENCRYPTION_KEY</code> in the server environment to persist encrypted keys across restarts.
            </div>
          )}

          {!user && (
            <div className="banner info">
              <span>Sign in with Google to bind encrypted Delta Exchange API keys to your account.</span>
              <button type="button" className="btn btn-sm btn-accent" onClick={ensureSignedIn}>
                Sign in with Google
              </button>
            </div>
          )}

          {diag && (
            <div className={`banner ${diag.ok ? 'success' : 'danger'}`} style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
              <strong>{diag.title}</strong>
              <span>{diag.detail}</span>
              {diag.clientIp && (
                <div className="mono" style={{ fontSize: 11.5 }}>
                  IP to whitelist: <b>{diag.clientIp}</b>
                </div>
              )}
              {diag.hint && <span style={{ fontSize: 11.5, opacity: 0.9 }}>Tip: {diag.hint}</span>}
              {diag.balances?.length > 0 && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                  {diag.balances.map((b) => (
                    <span key={b.asset} className="tag accent mono">
                      {b.asset}: {Number(b.available).toFixed(4)} avail
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="two-col">
        <div className="panel">
          <div className="panel-head">
            <h3 className="panel-title">
              {connected ? `Replace ${envObj?.shortLabel} Key` : `Connect ${envObj?.shortLabel} API Key`}
            </h3>
          </div>
          <form className="panel-body" onSubmit={handleConnect} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="field">
              <label htmlFor="key-label">Key Label</label>
              <input id="key-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} />
            </div>
            <div className="field">
              <label htmlFor="delta-api-key">Delta API Key</label>
              <input
                id="delta-api-key"
                className="input mono"
                autoComplete="off"
                placeholder="Paste your Delta Exchange API Key"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="delta-api-secret">Delta API Secret</label>
              <input
                id="delta-api-secret"
                type="password"
                className="input mono"
                autoComplete="new-password"
                placeholder="Paste your Delta Exchange API Secret"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                required
              />
            </div>
            <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>
              Submitting immediately runs a signed read-only HMAC-SHA256 verification against <span className="mono">/v2/wallet/balances</span>. No orders are placed during verification.
            </p>
            <button type="submit" disabled={busy} className="btn btn-accent">
              {busy ? 'Verifying & Encrypting…' : 'Verify & Connect API Key'}
            </button>
          </form>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h3 className="panel-title">Connected Credential Status</h3>
          </div>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {connected ? (
              <>
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <span className="kpi-label">Masked Key</span>
                    <span className="kpi-val" style={{ fontSize: 14 }}>{connected.maskedKey}</span>
                    <span className="kpi-sub">{connected.label}</span>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-label">Round-Trip</span>
                    <span className="kpi-val" style={{ fontSize: 14 }}>{connected.latencyMs ? `${connected.latencyMs}ms` : 'Verified'}</span>
                    <span className="kpi-sub">{envObj?.shortLabel}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="tag approved">Read Wallet</span>
                  <span className={connected.permissions?.readPositions ? 'tag approved' : 'tag paused'}>
                    Read Positions
                  </span>
                  <span className={connected.permissions?.readOrders ? 'tag approved' : 'tag paused'}>
                    Read Orders
                  </span>
                </div>
                {connected.verifiedAt && (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Last verified: <span className="mono">{new Date(connected.verifiedAt).toLocaleString()}</span>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn" onClick={handleTest} disabled={testing}>
                    {testing ? 'Testing…' : 'Re-verify Signature'}
                  </button>
                  <button type="button" className="btn btn-danger-outline" onClick={handleDisconnect} disabled={busy}>
                    {connected.source === 'env' ? 'Disarm Live Mode' : 'Disconnect Key'}
                  </button>
                </div>
                {connected.source === 'env' && (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Loaded from server environment (<code>DELTA_API_KEY</code>). Disconnecting disarms live trading for this environment without removing the server env key.
                  </div>
                )}
              </>
            ) : (
              <div className="empty-state">
                No API key connected for <strong>{envObj?.label}</strong> yet.<br />
                Recommended: start with a <strong>Delta Demo (Testnet)</strong> key before connecting production funds.
              </div>
            )}

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 5 }}>
              <strong style={{ color: 'var(--text-primary)' }}>Delta Exchange Security Checklist</strong>
              <span>• Enable only <b>Read Data</b> and <b>Trading</b> permissions — never withdraw.</span>
              <span>• Delta India API keys enforce <b>IP whitelisting</b> (Indian IP addresses required unless institutional).</span>
              <span>• Request signatures use HMAC-SHA256 with a strict <b>5-second timestamp window</b>.</span>
              <span>• Demo keys only work on <span className="mono">cdn-ind.testnet.deltaex.org</span>; India prod keys only on <span className="mono">api.india.delta.exchange</span>.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
