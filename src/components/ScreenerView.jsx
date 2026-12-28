import React, { useEffect, useState, useCallback } from 'react';
import { apiRequest } from '../api.js';

export function ScreenerView({ env, onTradeSymbol, onBacktestSymbol }) {
  const [resolution, setResolution] = useState('15m');
  const [rows, setRows] = useState([]);
  const [source, setSource] = useState('loading');
  const [loading, setLoading] = useState(false);
  const [sortBy, setSortBy] = useState('volumeUsd');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest(`/api/market/screener?env=${encodeURIComponent(env)}&resolution=${encodeURIComponent(resolution)}`);
      setRows(data.rows || []);
      setSource(data.source || 'simulated_offline');
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [env, resolution]);

  useEffect(() => {
    load();
  }, [load]);

  const sorted = [...rows].sort((a, b) => Number(b[sortBy] || 0) - Number(a[sortBy] || 0));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="panel">
        <div className="panel-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h3 className="panel-title">Perpetuals Momentum &amp; Funding Screener</h3>
            <span className={source === 'delta_live' ? 'tag live-feed' : 'tag offline-feed'}>
              {source === 'delta_live' ? 'Delta Live' : 'Demo Feed'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <select aria-label="Screener timeframe" className="select mono" style={{ width: 80, padding: '4px 6px' }} value={resolution} onChange={(e) => setResolution(e.target.value)}>
              {['5m', '15m', '30m', '1h', '4h', '1d'].map((tf) => <option key={tf} value={tf}>{tf}</option>)}
            </select>
            <select aria-label="Sort screener by" className="select" style={{ width: 150, padding: '4px 8px' }} value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="volumeUsd">Sort: 24h Volume</option>
              <option value="change24hPct">Sort: 24h Change %</option>
              <option value="annualizedFundingPct">Sort: Funding APR %</option>
              <option value="atrPct">Sort: Volatility ATR%</option>
              <option value="rsi">Sort: RSI(14)</option>
            </select>
            <button type="button" className="btn btn-sm btn-accent" disabled={loading} onClick={load}>
              {loading ? 'Scanning…' : 'Rescan'}
            </button>
          </div>
        </div>
        <div className="table-wrap">
          {sorted.length === 0 ? (
            <div className="empty-state">{loading ? 'Scanning Delta perpetual contracts…' : 'No screener rows available.'}</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Price</th>
                  <th>24h %</th>
                  <th>EMA 9/21 Trend</th>
                  <th>RSI(14)</th>
                  <th>ATR% Vol</th>
                  <th>Funding 8h / APR</th>
                  <th>Setup</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.symbol}>
                    <td className="mono"><strong>{r.symbol}</strong></td>
                    <td className="mono">{Number(r.price).toLocaleString()}</td>
                    <td className={`mono ${r.change24hPct >= 0 ? 'pos' : 'neg'}`}>
                      {r.change24hPct >= 0 ? '+' : ''}{r.change24hPct}%
                    </td>
                    <td>
                      <span className={`tag ${r.trend === 'BULLISH' ? 'long' : r.trend === 'BEARISH' ? 'short' : ''}`}>
                        {r.trend}
                      </span>
                    </td>
                    <td className={`mono ${r.rsi > 70 ? 'neg' : r.rsi < 30 ? 'pos' : ''}`}>{r.rsi}</td>
                    <td className="mono">{r.atrPct}%</td>
                    <td className={`mono ${r.fundingPct8h >= 0 ? 'warn-text' : 'pos'}`}>
                      {r.fundingPct8h}% <span className="muted">({r.annualizedFundingPct}% APR)</span>
                    </td>
                    <td>
                      <span className={`tag ${r.setup.includes('Long') || r.setup.includes('Bounce') ? 'long' : r.setup.includes('Short') || r.setup.includes('Fade') ? 'short' : ''}`}>
                        {r.setup}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button type="button" className="btn btn-sm btn-accent" onClick={() => onTradeSymbol(r.symbol)}>Trade</button>
                        <button type="button" className="btn btn-sm" onClick={() => onBacktestSymbol(r.symbol)}>Backtest</button>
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
