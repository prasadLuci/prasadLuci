import React, { useEffect, useState, useCallback, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, doc, query, where, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { auth, db, signInWithGoogle, signOutUser, normalizeLocalhostForAuth, isEmbeddedFrame, handleFirestoreError, OperationType } from './firebase.js';
import { apiRequest } from './api.js';
import { CandlestickChart } from './components/Charts.jsx';
import { OrderTicket } from './components/OrderTicket.jsx';
import { ApiKeysView } from './components/ApiKeysView.jsx';
import { StrategiesView } from './components/StrategiesView.jsx';
import { BacktestView } from './components/BacktestView.jsx';
import { PortfolioView } from './components/PortfolioView.jsx';
import { CodeLabView } from './components/CodeLabView.jsx';
import { ScreenerView } from './components/ScreenerView.jsx';
import { WebhooksView } from './components/WebhooksView.jsx';

const TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];
const DEFAULT_CONTROL_STATE = {
  killSwitchActive: false,
  liveArmed: false,
  liveArmedEnvs: { india_prod: false, india_testnet: false, global_prod: false },
  riskLimits: {},
};

function NavIcon({ name }) {
  const props = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' };
  if (name === 'terminal') return <svg {...props}><path d="M3 17l5-5 4 4 9-9" /><path d="M14 7h7v7" /></svg>;
  if (name === 'screener') return <svg {...props}><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>;
  if (name === 'codelab') return <svg {...props}><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></svg>;
  if (name === 'webhooks') return <svg {...props}><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>;
  if (name === 'strategies') return <svg {...props}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>;
  if (name === 'backtest') return <svg {...props}><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 15l3-4 3 3 4-6" /></svg>;
  if (name === 'portfolio') return <svg {...props}><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" /><path d="M3 5v14a2 2 0 0 0 2 2h16v-5" /><path d="M18 12a2 2 0 0 0 0 4h4v-4Z" /></svg>;
  return <svg {...props}><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;
}

export default function App() {
  const [tab, setTab] = useState('terminal');
  const [env, setEnv] = useState('india_prod');
  const [environments, setEnvironments] = useState([
    { id: 'india_prod', label: 'India Production', shortLabel: 'IN PROD', restUrl: 'https://api.india.delta.exchange', apiMgmtUrl: 'https://www.delta.exchange/app/account/manageapikeys', settlementNote: 'INR-settled perpetuals, options & spot (Indian IP whitelist required)' },
    { id: 'india_testnet', label: 'India Demo (Testnet)', shortLabel: 'TESTNET', restUrl: 'https://cdn-ind.testnet.deltaex.org', apiMgmtUrl: 'https://demo.delta.exchange/app/account/manageapikeys', settlementNote: 'Paper funds on Delta Demo — separate demo API keys required' },
    { id: 'global_prod', label: 'Global Production', shortLabel: 'GLOBAL', restUrl: 'https://api.delta.exchange', apiMgmtUrl: 'https://global.delta.exchange/app/account/manageapikeys', settlementNote: 'USDT/USD-settled global derivatives (Global API keys only)' },
  ]);
  const [strategyCatalog, setStrategyCatalog] = useState([]);
  const [symbol, setSymbol] = useState('BTCUSD');
  const [resolution, setResolution] = useState('15m');
  const [tickers, setTickers] = useState([]);
  const [marketSource, setMarketSource] = useState('loading');
  const [orderbook, setOrderbook] = useState({ buy: [], sell: [] });
  const [candles, setCandles] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');

  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [keyStatus, setKeyStatus] = useState({ persistenceMode: 'encrypted_session_memory', keys: {} });
  const [controlState, setControlState] = useState(DEFAULT_CONTROL_STATE);
  const [mode, setMode] = useState('paper');
  const [showLiveModal, setShowLiveModal] = useState(false);

  const [strategies, setStrategies] = useState([]);
  const [customStrategies, setCustomStrategies] = useState([]);
  const [webhooks, setWebhooks] = useState([]);
  const [deltaWebhooks, setDeltaWebhooks] = useState([]);
  const [webhookLogs, setWebhookLogs] = useState([]);
  const [webhookStrategyId, setWebhookStrategyId] = useState('');
  const [backtests, setBacktests] = useState([]);
  const [trades, setTrades] = useState([]);
  const [riskEvents, setRiskEvents] = useState([]);
  const [paperAccount, setPaperAccount] = useState(null);
  const [botPrefill, setBotPrefill] = useState(null);
  const [backtestSymbol, setBacktestSymbol] = useState('BTCUSD');

  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const userRefreshSeq = useRef(0);

  const notify = useCallback((msg, type = 'info') => {
    setToast({ msg, type });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4600);
  }, []);

  useEffect(() => {
    normalizeLocalhostForAuth();
  }, []);

  // Load health metadata (environments + strategy catalog)
  useEffect(() => {
    apiRequest('/api/health')
      .then((h) => {
        if (h.environments?.length) setEnvironments(h.environments);
        if (h.strategies?.length) setStrategyCatalog(h.strategies);
      })
      .catch(() => {});
  }, []);

  // Auth listener + bounded, ordered owner-scoped Firestore realtime listeners
  useEffect(() => {
    let unsubs = [];
    let prevUid = null;
    const stopAuth = onAuthStateChanged(auth, (u) => {
      unsubs.forEach((fn) => fn());
      unsubs = [];
      const nextUid = u?.uid || null;
      if (prevUid !== nextUid) {
        userRefreshSeq.current += 1;
        setStrategies([]);
        setCustomStrategies([]);
        setWebhooks([]);
        setDeltaWebhooks([]);
        setWebhookLogs([]);
        setWebhookStrategyId('');
        setBacktests([]);
        setTrades([]);
        setRiskEvents([]);
        setPaperAccount(null);
        setKeyStatus({ persistenceMode: 'encrypted_session_memory', keys: {} });
        setControlState(DEFAULT_CONTROL_STATE);
        setShowLiveModal(false);
        setBotPrefill(null);
        setMode('paper');
        prevUid = nextUid;
      }
      setUser(u);
      setAuthError(null);
      if (!u) return;

      const uid = u.uid;
      unsubs.push(
        onSnapshot(
          query(collection(db, 'strategies'), where('ownerId', '==', uid), limit(25)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            setStrategies(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'strategies')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'customStrategies'), where('ownerId', '==', uid), limit(25)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
            setCustomStrategies(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'customStrategies')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'webhookLogs'), where('ownerId', '==', uid), orderBy('receivedAt', 'desc'), limit(60)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setWebhookLogs(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'webhookLogs')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'backtests'), where('ownerId', '==', uid), orderBy('createdAt', 'desc'), limit(50)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setBacktests(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'backtests')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'trades'), where('ownerId', '==', uid), orderBy('executedAt', 'desc'), limit(80)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setTrades(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'trades')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'riskEvents'), where('ownerId', '==', uid), orderBy('createdAt', 'desc'), limit(80)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setRiskEvents(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'riskEvents')
        )
      );
      unsubs.push(
        onSnapshot(
          doc(db, 'paperAccounts', uid),
          (snap) => {
            if (snap.exists()) {
              const raw = snap.data();
              // Replace with fresh doc fields and clear derived mark-to-market totals until backend refreshes them
              setPaperAccount({
                ...raw,
                totalMargin: undefined,
                totalUnrealized: undefined,
                totalEquity: undefined,
              });
            } else {
              setPaperAccount(null);
            }
          },
          (err) => handleFirestoreError(err, OperationType.GET, `paperAccounts/${uid}`)
        )
      );
    });
    return () => {
      stopAuth();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const refreshKeys = useCallback(async () => {
    if (!auth.currentUser) return;
    const seq = userRefreshSeq.current;
    try {
      const ks = await apiRequest('/api/keys/status', { requireAuth: true });
      if (seq !== userRefreshSeq.current) return;
      setKeyStatus(ks);
    } catch {}
  }, []);

  const refreshUserData = useCallback(async () => {
    if (!auth.currentUser) return;
    const seq = ++userRefreshSeq.current;
    try {
      const [ctrl, paper, ks, wh, dw] = await Promise.all([
        apiRequest('/api/control-state', { requireAuth: true }),
        apiRequest(`/api/paper/account?env=${encodeURIComponent(env)}`, { requireAuth: true }),
        apiRequest('/api/keys/status', { requireAuth: true }),
        apiRequest('/api/webhooks', { requireAuth: true }).catch(() => ({ webhooks: [] })),
        apiRequest('/api/delta-webhooks', { requireAuth: true }).catch(() => ({ deltaWebhooks: [] })),
      ]);
      if (seq !== userRefreshSeq.current) return;
      setControlState(ctrl);
      setPaperAccount(paper);
      setKeyStatus(ks);
      setWebhooks(wh.webhooks || []);
      setDeltaWebhooks(dw.deltaWebhooks || []);
      if (!ctrl.liveArmedEnvs?.[env]) setMode('paper');
    } catch {}
  }, [env]);

  useEffect(() => {
    if (user) refreshUserData();
  }, [user, env, refreshUserData]);

  // Public Market Polling
  useEffect(() => {
    let active = true;
    const loadTickers = () =>
      apiRequest(`/api/market/tickers?env=${encodeURIComponent(env)}`)
        .then((d) => {
          if (!active) return;
          setTickers(d.tickers || []);
          setMarketSource(d.source || 'simulated_offline');
        })
        .catch(() => {});
    loadTickers();
    const id = setInterval(loadTickers, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [env]);

  useEffect(() => {
    let active = true;
    const loadSymbolData = () => {
      apiRequest(`/api/market/candles?symbol=${encodeURIComponent(symbol)}&resolution=${encodeURIComponent(resolution)}&limit=180&env=${encodeURIComponent(env)}`)
        .then((d) => {
          if (!active) return;
          setCandles(d.candles || []);
        })
        .catch(() => {});
      apiRequest(`/api/market/orderbook/${encodeURIComponent(symbol)}?env=${encodeURIComponent(env)}&depth=10`)
        .then((d) => {
          if (!active) return;
          setOrderbook({ buy: d.buy || [], sell: d.sell || [] });
        })
        .catch(() => {});
    };
    loadSymbolData();
    const id = setInterval(loadSymbolData, 6000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [symbol, resolution, env]);

  const ensureSignedIn = useCallback(async () => {
    if (auth.currentUser) return true;
    try {
      setAuthError(null);
      await signInWithGoogle();
      notify('Signed in with Google.', 'success');
      return true;
    } catch (err) {
      const code = err?.code || '';
      if (['auth/popup-blocked', 'auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/unauthorized-domain'].includes(code) || isEmbeddedFrame()) {
        setAuthError(code || 'popup_blocked');
      } else {
        notify(err.message || 'Sign-in failed.', 'error');
      }
      return false;
    }
  }, [notify]);

  const hasKeyForEnv = Boolean(keyStatus?.keys?.[env]?.verified);
  const isEnvLiveArmed = Boolean(controlState.liveArmedEnvs?.[env]);
  const currentTicker = tickers.find((t) => t.symbol === symbol) || tickers[0] || null;
  const filteredTickers = tickers.filter((t) => t.symbol.toLowerCase().includes(searchQuery.trim().toLowerCase()));
  const maxBookSize = Math.max(
    1,
    ...orderbook.buy.map((r) => r.size),
    ...orderbook.sell.map((r) => r.size)
  );

  async function toggleKillSwitch() {
    const startUid = auth.currentUser?.uid || null;
    const ok = await ensureSignedIn();
    if (!ok) return;
    const activeUid = auth.currentUser?.uid || null;
    if (startUid !== null && startUid !== activeUid) return;
    const seq = userRefreshSeq.current;
    const engage = !controlState.killSwitchActive;
    try {
      const next = await apiRequest('/api/control-state', {
        method: 'POST',
        requireAuth: true,
        body: { killSwitchActive: engage },
      });
      if (seq !== userRefreshSeq.current && (auth.currentUser?.uid || null) !== activeUid) return;
      setControlState(next);
      if (engage) {
        setMode('paper');
        const failedEnvs = Array.isArray(next.cancelFailures) ? next.cancelFailures.map((f) => f.env).join(', ') : '';
        notify(
          failedEnvs
            ? `EMERGENCY KILL SWITCH ENGAGED — bots halted & live disarmed. Cancel unconfirmed on: ${failedEnvs}. Check Delta directly.`
            : 'EMERGENCY KILL SWITCH ENGAGED — bots halted & live disarmed.',
          'error'
        );
      } else {
        notify('Kill Switch reset. Live mode remains disarmed.', 'success');
      }
      await refreshUserData();
    } catch (err) {
      if (seq !== userRefreshSeq.current && (auth.currentUser?.uid || null) !== activeUid) return;
      notify(err.message, 'error');
    }
  }

  async function armLiveMode() {
    const activeUid = auth.currentUser?.uid || null;
    const seq = userRefreshSeq.current;
    try {
      const next = await apiRequest('/api/control-state', {
        method: 'POST',
        requireAuth: true,
        body: { liveArmed: true, confirmLive: true, env },
      });
      if (seq !== userRefreshSeq.current || (auth.currentUser?.uid || null) !== activeUid) return;
      setControlState(next);
      setMode('live');
      setShowLiveModal(false);
      notify(`LIVE execution armed for ${env.toUpperCase()}. Real orders enabled.`, 'error');
    } catch (err) {
      if (seq !== userRefreshSeq.current || (auth.currentUser?.uid || null) !== activeUid) return;
      notify(err.message, 'error');
      setShowLiveModal(false);
    }
  }

  async function disarmLiveMode() {
    if (user && isEnvLiveArmed) {
      const activeUid = auth.currentUser?.uid || null;
      const seq = userRefreshSeq.current;
      try {
        const next = await apiRequest('/api/control-state', {
          method: 'POST',
          requireAuth: true,
          body: { liveArmed: false, env },
        });
        if (seq !== userRefreshSeq.current || (auth.currentUser?.uid || null) !== activeUid) return;
        setControlState(next);
        setMode('paper');
        notify(`Switched back to Paper Simulation Mode (${env}).`, 'success');
      } catch (err) {
        if (seq !== userRefreshSeq.current || (auth.currentUser?.uid || null) !== activeUid) return;
        notify(`Failed to disarm live mode on server: ${err.message}`, 'error');
        await refreshUserData();
      }
    } else {
      setMode('paper');
    }
  }

  const standaloneUrl = typeof window !== 'undefined' ? window.location.href : '#';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="24" height="24" rx="5" fill="#131d2c" stroke="#38bdf8" strokeWidth="1.5" />
            <path d="M8 19L12.5 11.5L16 15.5L20 8.5" stroke="#10b981" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="20" cy="8.5" r="2" fill="#38bdf8" />
          </svg>
          <div>
            <h1 className="brand-title">DELTAFORGE</h1>
            <span className="brand-sub">Delta Exchange Algo Desk</span>
          </div>
        </div>

        <div className="topbar-controls">
          <select
            aria-label="Delta Exchange environment"
            className="env-select"
            value={env}
            onChange={(e) => {
              const nextEnv = e.target.value;
              setEnv(nextEnv);
              if (!controlState.liveArmedEnvs?.[nextEnv]) setMode('paper');
            }}
          >
            {environments.map((eObj) => (
              <option key={eObj.id} value={eObj.id}>{eObj.label}</option>
            ))}
          </select>

          <button
            type="button"
            className={`mode-btn ${mode === 'live' && isEnvLiveArmed ? 'live' : 'paper'}`}
            onClick={() => {
              if (mode === 'live' && isEnvLiveArmed) disarmLiveMode();
              else setShowLiveModal(true);
            }}
          >
            <span className="status-dot" />
            {mode === 'live' && isEnvLiveArmed ? 'LIVE ARMED' : 'PAPER MODE'}
          </button>

          <button
            type="button"
            className={`kill-btn ${controlState.killSwitchActive ? 'active' : ''}`}
            onClick={toggleKillSwitch}
          >
            {controlState.killSwitchActive ? 'RESUME' : 'HALT ALL'}
          </button>

          <button
            type="button"
            className={`key-btn ${hasKeyForEnv ? 'ok' : ''}`}
            onClick={() => setTab('keys')}
          >
            <span className="status-dot" />
            {hasKeyForEnv ? 'API CONNECTED' : 'CONNECT KEYS'}
          </button>

          {user ? (
            <button type="button" className="auth-btn" onClick={() => signOutUser()} title={user.email || 'Sign out'}>
              {(user.displayName || user.email || 'Account').split(' ')[0]} · Sign out
            </button>
          ) : (
            <button type="button" className="auth-btn primary" onClick={ensureSignedIn}>
              Sign in with Google
            </button>
          )}
        </div>
      </header>

      <div className="app-body">
        <nav className="nav-rail" aria-label="Primary navigation">
          {[
            { id: 'terminal', label: 'Terminal' },
            { id: 'screener', label: 'Screener' },
            { id: 'codelab', label: 'Pine Studio' },
            { id: 'webhooks', label: 'Webhooks' },
            { id: 'strategies', label: 'Strategies' },
            { id: 'backtest', label: 'Backtest' },
            { id: 'portfolio', label: 'Portfolio' },
            { id: 'keys', label: 'API Keys' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <NavIcon name={item.id} />
              <span className="nav-label">{item.label}</span>
            </button>
          ))}
          <div className="nav-footer">
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 4 }}>
              <span className="status-dot" style={{ color: marketSource === 'delta_live' ? 'var(--long)' : 'var(--warn)' }} />
              <span>{marketSource === 'delta_live' ? 'Delta Feed Live' : 'Offline Demo Feed'}</span>
            </div>
            <div className="mono">{strategies.filter((b) => b.status === 'running').length} bot(s) running</div>
          </div>
        </nav>

        <main className="main-pane">
          {(authError || isEmbeddedFrame()) && !user && authError && (
            <div className="banner info">
              <span>Google Sign-In popup was blocked or restricted inside the preview frame.</span>
              <a href={standaloneUrl} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-accent">
                Open in Browser to Sign In
              </a>
            </div>
          )}

          {controlState.killSwitchActive && (
            <div className="banner danger">
              <span><strong>Emergency Kill Switch Engaged:</strong> All automated strategies are paused and new order execution is blocked.</span>
              <button type="button" className="btn btn-sm" onClick={toggleKillSwitch}>Reset Kill Switch</button>
            </div>
          )}

          {marketSource === 'simulated_offline' && (
            <div className="banner warn" style={{ fontSize: 11.5, padding: '6px 12px' }}>
              <span>
                <strong>Offline Demo Feed:</strong> Delta Exchange public market API could not be reached from this network. Charts and orderbook show deterministic demo prices; live orders and API key verification always hit real Delta Exchange servers.
              </span>
              <span className="tag offline-feed">SIMULATED DATA</span>
            </div>
          )}

          {tab === 'terminal' && (
            <>
              <div className="symbol-strip">
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <span className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{symbol}</span>
                  <span className={marketSource === 'delta_live' ? 'tag live-feed' : 'tag offline-feed'}>
                    {marketSource === 'delta_live' ? 'LIVE' : 'DEMO FEED'}
                  </span>
                </div>
                <div className="symbol-stats">
                  <div className="stat-item">
                    <span className="stat-label">Last Price</span>
                    <span className={`stat-value ${(currentTicker?.change_24h_pct || 0) >= 0 ? 'pos' : 'neg'}`}>
                      {currentTicker ? Number(currentTicker.close).toLocaleString() : '—'}
                    </span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-label">24h Change</span>
                    <span className={`stat-value ${(currentTicker?.change_24h_pct || 0) >= 0 ? 'pos' : 'neg'}`}>
                      {currentTicker ? `${currentTicker.change_24h_pct >= 0 ? '+' : ''}${currentTicker.change_24h_pct}%` : '—'}
                    </span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-label">Mark Price</span>
                    <span className="stat-value">{currentTicker ? Number(currentTicker.mark_price).toLocaleString() : '—'}</span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-label">Funding Rate</span>
                    <span className="stat-value">{currentTicker ? `${(Number(currentTicker.funding_rate || 0) * 100).toFixed(4)}%` : '—'}</span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-label">24h High / Low</span>
                    <span className="stat-value sec">
                      {currentTicker ? `${Number(currentTicker.high).toLocaleString()} / ${Number(currentTicker.low).toLocaleString()}` : '—'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="terminal-grid">
                <div className="panel">
                  <div className="panel-head">
                    <h3 className="panel-title">Markets</h3>
                  </div>
                  <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                    <input
                      aria-label="Filter trading pairs"
                      className="input mono"
                      style={{ padding: '5px 8px', fontSize: 12 }}
                      placeholder="Filter symbol…"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <div className="watchlist">
                    {filteredTickers.slice(0, 30).map((t) => (
                      <button
                        key={t.symbol}
                        type="button"
                        className={`watch-row ${symbol === t.symbol ? 'active' : ''}`}
                        onClick={() => setSymbol(t.symbol)}
                      >
                        <div>
                          <div className="mono" style={{ fontWeight: 600, fontSize: 12 }}>{t.symbol}</div>
                          <div className="muted" style={{ fontSize: 10 }}>{t.contract_type === 'spot' ? 'Spot' : 'Perp'}</div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div className="mono" style={{ fontSize: 12 }}>{Number(t.close).toLocaleString()}</div>
                          <div className={`mono ${t.change_24h_pct >= 0 ? 'pos' : 'neg'}`} style={{ fontSize: 10.5 }}>
                            {t.change_24h_pct >= 0 ? '+' : ''}{t.change_24h_pct}%
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
                  <div className="panel">
                    <div className="panel-head">
                      <div className="tf-group">
                        {TIMEFRAMES.map((tf) => (
                          <button key={tf} type="button" className={`tf-btn ${resolution === tf ? 'active' : ''}`} onClick={() => setResolution(tf)}>
                            {tf}
                          </button>
                        ))}
                      </div>
                      <span className="muted mono" style={{ fontSize: 11 }}>{candles.length} bars</span>
                    </div>
                    <CandlestickChart candles={candles} height={370} />
                  </div>

                  <div className="panel">
                    <div className="panel-head">
                      <h3 className="panel-title">L2 Orderbook Depth — {symbol}</h3>
                    </div>
                    <div className="panel-body ob-grid">
                      <div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', fontSize: 10.5, color: 'var(--text-muted)', padding: '0 6px 4px' }}>
                          <span>Bid Price</span><span style={{ textAlign: 'right' }}>Size</span>
                        </div>
                        {orderbook.buy.slice(0, 8).map((row, idx) => (
                          <div key={idx} className="ob-row">
                            <div className="ob-bar bid" style={{ width: `${(row.size / maxBookSize) * 100}%` }} />
                            <span className="pos">{Number(row.price).toLocaleString()}</span>
                            <span style={{ textAlign: 'right' }}>{row.size}</span>
                          </div>
                        ))}
                      </div>
                      <div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', fontSize: 10.5, color: 'var(--text-muted)', padding: '0 6px 4px' }}>
                          <span>Ask Price</span><span style={{ textAlign: 'right' }}>Size</span>
                        </div>
                        {orderbook.sell.slice(0, 8).map((row, idx) => (
                          <div key={idx} className="ob-row">
                            <div className="ob-bar ask" style={{ width: `${(row.size / maxBookSize) * 100}%` }} />
                            <span className="neg">{Number(row.price).toLocaleString()}</span>
                            <span style={{ textAlign: 'right' }}>{row.size}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <OrderTicket
                  symbol={symbol}
                  ticker={currentTicker}
                  env={env}
                  mode={mode}
                  liveArmed={isEnvLiveArmed}
                  killSwitchActive={controlState.killSwitchActive}
                  hasKeyForEnv={hasKeyForEnv}
                  ensureSignedIn={ensureSignedIn}
                  onExecuted={refreshUserData}
                  notify={notify}
                />
              </div>
            </>
          )}

          {tab === 'screener' && (
            <ScreenerView
              env={env}
              onTradeSymbol={(sym) => {
                setSymbol(sym);
                setTab('terminal');
              }}
              onBacktestSymbol={(sym) => {
                setBacktestSymbol(sym);
                setTab('backtest');
              }}
            />
          )}

          {tab === 'codelab' && (
            <CodeLabView
              env={env}
              tickers={tickers}
              customStrategies={customStrategies}
              webhooks={webhooks}
              user={user}
              ensureSignedIn={ensureSignedIn}
              onDeployCustomBot={(cfg) => {
                setBotPrefill(cfg);
                setTab('strategies');
              }}
              onOpenWebhooks={(stratId) => {
                setWebhookStrategyId(stratId || '');
                setTab('webhooks');
              }}
              notify={notify}
            />
          )}

          {tab === 'webhooks' && (
            <WebhooksView
              env={env}
              tickers={tickers}
              customStrategies={customStrategies}
              webhookLogs={webhookLogs}
              webhooks={webhooks}
              setWebhooks={setWebhooks}
              deltaWebhooks={deltaWebhooks}
              setDeltaWebhooks={setDeltaWebhooks}
              user={user}
              ensureSignedIn={ensureSignedIn}
              refreshData={refreshUserData}
              onOpenPineStudio={() => setTab('codelab')}
              notify={notify}
              initialStrategyId={webhookStrategyId}
            />
          )}

          {tab === 'strategies' && (
            <StrategiesView
              strategyCatalog={strategyCatalog}
              customStrategies={customStrategies}
              deltaWebhooks={deltaWebhooks}
              tickers={tickers}
              env={env}
              strategies={strategies}
              controlState={controlState}
              user={user}
              ensureSignedIn={ensureSignedIn}
              refreshData={refreshUserData}
              onOpenWebhooks={() => setTab('webhooks')}
              notify={notify}
              prefill={botPrefill}
              clearPrefill={() => setBotPrefill(null)}
            />
          )}

          {tab === 'backtest' && (
            <BacktestView
              strategyCatalog={strategyCatalog}
              tickers={tickers}
              env={env}
              user={user}
              backtests={backtests}
              initialSymbol={backtestSymbol}
              ensureSignedIn={ensureSignedIn}
              refreshData={refreshUserData}
              onDeployBot={(cfg) => {
                setBotPrefill(cfg);
                setTab('strategies');
              }}
              notify={notify}
            />
          )}

          {tab === 'portfolio' && (
            <PortfolioView
              env={env}
              paperAccount={paperAccount}
              trades={trades}
              riskEvents={riskEvents}
              hasKeyForEnv={hasKeyForEnv}
              user={user}
              ensureSignedIn={ensureSignedIn}
              refreshData={refreshUserData}
              notify={notify}
            />
          )}

          {tab === 'keys' && (
            <ApiKeysView
              environments={environments}
              env={env}
              onEnvChange={setEnv}
              keyStatus={keyStatus}
              user={user}
              ensureSignedIn={ensureSignedIn}
              refreshKeys={refreshKeys}
              refreshUserData={refreshUserData}
              notify={notify}
            />
          )}
        </main>
      </div>

      {showLiveModal && (
        <div className="modal-backdrop" onClick={() => setShowLiveModal(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="panel-head">
              <h3 className="panel-title" style={{ color: 'var(--short)' }}>Arm Live Delta Exchange Execution</h3>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 12.5 }}>
                Arming <strong>LIVE MODE</strong> authorizes real signed orders to be submitted to{' '}
                <strong className="mono">{environments.find((e) => e.id === env)?.restUrl}</strong> using your verified API key.
              </p>
              {!hasKeyForEnv && (
                <div className="banner warn" style={{ fontSize: 12 }}>
                  No verified API key is connected for this environment yet. Connect one in the API Keys tab first.
                </div>
              )}
              <div className="muted" style={{ fontSize: 11.5 }}>
                Pre-trade risk limits and the Emergency Kill Switch remain enforced on every live order.
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setShowLiveModal(false)}>Stay in Paper Mode</button>
                <button type="button" className="btn btn-short" disabled={!hasKeyForEnv} onClick={armLiveMode}>
                  Confirm &amp; Arm Live
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast-bar ${toast.type}`}>{toast.msg}</div>}
    </div>
  );
}
