import React, { useEffect, useRef, useState } from 'react';

function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
  if (n >= 10) return n.toFixed(2);
  if (n >= 1) return n.toFixed(3);
  return n.toFixed(5);
}

function fmtShortTime(epochSec) {
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function CandlestickChart({ candles = [], overlays = {}, markers = [], height = 370 }) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const [size, setSize] = useState({ w: 680, h: height });
  const [hoverIdx, setHoverIdx] = useState(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(280, Math.floor(entry.contentRect.width));
        setSize({ w, h: height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0d1118';
    ctx.fillRect(0, 0, size.w, size.h);

    if (!candles.length) {
      ctx.fillStyle = '#64738b';
      ctx.font = '12px IBM Plex Sans, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Loading market candles…', size.w / 2, size.h / 2);
      return;
    }

    const pad = { top: 22, right: 68, bottom: 26, left: 10 };
    const plotW = size.w - pad.left - pad.right;
    const volH = Math.round((size.h - pad.top - pad.bottom) * 0.2);
    const priceH = size.h - pad.top - pad.bottom - volH - 10;
    const priceTop = pad.top;
    const volTop = priceTop + priceH + 10;

    let minP = Infinity;
    let maxP = -Infinity;
    let maxV = 0;

    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (c.volume > maxV) maxV = c.volume;
    }

    for (const ov of Object.values(overlays || {})) {
      for (const v of ov?.values || []) {
        if (v !== null && Number.isFinite(v)) {
          if (v < minP) minP = v;
          if (v > maxP) maxP = v;
        }
      }
    }

    const range = Math.max(maxP - minP, maxP * 0.002, 1e-6);
    minP -= range * 0.06;
    maxP += range * 0.06;
    const adjRange = maxP - minP;

    const xAt = (i) => pad.left + ((i + 0.5) / candles.length) * plotW;
    const yAt = (p) => priceTop + ((maxP - p) / adjRange) * priceH;

    // Subtle horizontal price levels
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
    ctx.lineWidth = 1;
    ctx.font = '10.5px JetBrains Mono, monospace';
    ctx.fillStyle = '#64738b';
    ctx.textAlign = 'left';

    const levels = 5;
    for (let k = 0; k <= levels; k++) {
      const p = maxP - (k / levels) * adjRange;
      const y = Math.round(yAt(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(size.w - pad.right, y);
      ctx.stroke();
      ctx.fillText(fmtPrice(p), size.w - pad.right + 6, y + 3);
    }

    // Time ticks
    ctx.textAlign = 'center';
    const xTicks = Math.min(6, Math.max(3, Math.floor(plotW / 110)));
    for (let k = 0; k < xTicks; k++) {
      const idx = Math.min(candles.length - 1, Math.round((k / (xTicks - 1)) * (candles.length - 1)));
      ctx.fillText(fmtShortTime(candles[idx].time), xAt(idx), size.h - 8);
    }

    // Volume bars
    const barW = Math.max(1.5, (plotW / candles.length) * 0.68);
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const vh = maxV > 0 ? (c.volume / maxV) * volH : 0;
      ctx.fillStyle = c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(239, 68, 68, 0.25)';
      ctx.fillRect(xAt(i) - barW / 2, volTop + volH - vh, barW, vh);
    }

    // Candles
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const bull = c.close >= c.open;
      const col = bull ? '#10b981' : '#ef4444';
      const x = xAt(i);
      const yHigh = yAt(c.high);
      const yLow = yAt(c.low);
      const yOpen = yAt(c.open);
      const yClose = yAt(c.close);

      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yHigh);
      ctx.lineTo(x, yLow);
      ctx.stroke();

      ctx.fillStyle = col;
      const top = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillRect(x - barW / 2, top, barW, bodyH);
    }

    // Overlay lines
    for (const ov of Object.values(overlays || {})) {
      if (!ov?.values) continue;
      ctx.strokeStyle = ov.color || '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < Math.min(candles.length, ov.values.length); i++) {
        const val = ov.values[i];
        if (val === null || !Number.isFinite(val)) {
          started = false;
          continue;
        }
        const x = xAt(i);
        const y = yAt(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Trade markers from backtests
    if (markers?.length) {
      const timeToIdx = new Map();
      candles.forEach((c, idx) => timeToIdx.set(c.time, idx));
      for (const m of markers) {
        const idx = timeToIdx.get(m.time);
        if (idx === undefined) continue;
        const x = xAt(idx);
        const y = yAt(m.price);
        if (m.type === 'entry') {
          ctx.fillStyle = m.side === 'long' ? '#10b981' : '#ef4444';
          ctx.beginPath();
          if (m.side === 'long') {
            ctx.moveTo(x, y + 7);
            ctx.lineTo(x - 5, y + 16);
            ctx.lineTo(x + 5, y + 16);
          } else {
            ctx.moveTo(x, y - 7);
            ctx.lineTo(x - 5, y - 16);
            ctx.lineTo(x + 5, y - 16);
          }
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.strokeStyle = (m.pnl || 0) >= 0 ? '#38bdf8' : '#f59e0b';
          ctx.fillStyle = '#0d1118';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(x, y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // Last price dashed line + label
    const last = candles[candles.length - 1];
    const lastY = Math.round(yAt(last.close)) + 0.5;
    const lastCol = last.close >= last.open ? '#10b981' : '#ef4444';
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = lastCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, lastY);
    ctx.lineTo(size.w - pad.right, lastY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = lastCol;
    ctx.fillRect(size.w - pad.right + 1, lastY - 9, pad.right - 2, 18);
    ctx.fillStyle = '#04140e';
    ctx.font = 'bold 10.5px JetBrains Mono, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(fmtPrice(last.close), size.w - pad.right + 5, lastY + 3.5);

    // Crosshair
    if (hoverIdx !== null && candles[hoverIdx]) {
      const hx = Math.round(xAt(hoverIdx)) + 0.5;
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, size.h - pad.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [candles, overlays, markers, size, hoverIdx]);

  const onMove = (e) => {
    if (!candles.length || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const padLeft = 10;
    const plotW = Math.max(1, rect.width - 78);
    const ratio = (x - padLeft) / plotW;
    if (ratio < 0 || ratio > 1) {
      setHoverIdx(null);
      return;
    }
    const idx = Math.max(0, Math.min(candles.length - 1, Math.floor(ratio * candles.length)));
    setHoverIdx(idx);
  };

  const activeBar = hoverIdx !== null ? candles[hoverIdx] : candles[candles.length - 1];

  return (
    <div ref={wrapRef} className="chart-box" style={{ height }}>
      <canvas
        ref={canvasRef}
        onMouseMove={onMove}
        onMouseLeave={() => setHoverIdx(null)}
      />
      {activeBar && (
        <div className="chart-tooltip">
          <span className="muted">{fmtShortTime(activeBar.time)}</span>
          <span>O <b className="mono">{fmtPrice(activeBar.open)}</b></span>
          <span>H <b className="mono pos">{fmtPrice(activeBar.high)}</b></span>
          <span>L <b className="mono neg">{fmtPrice(activeBar.low)}</b></span>
          <span>C <b className={activeBar.close >= activeBar.open ? 'mono pos' : 'mono neg'}>{fmtPrice(activeBar.close)}</b></span>
          <span>V <b className="mono sec">{Number(activeBar.volume).toLocaleString()}</b></span>
        </div>
      )}
    </div>
  );
}

export function EquityChart({ curve = [], height = 220 }) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const [w, setW] = useState(640);
  const [hoverIdx, setHoverIdx] = useState(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setW(Math.max(260, Math.floor(entry.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0d1118';
    ctx.fillRect(0, 0, w, height);

    if (curve.length < 2) {
      ctx.fillStyle = '#64738b';
      ctx.font = '12px IBM Plex Sans, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Run a backtest to plot equity & drawdown', w / 2, height / 2);
      return;
    }

    const pad = { top: 20, right: 64, bottom: 24, left: 10 };
    const plotW = w - pad.left - pad.right;
    const eqH = Math.round((height - pad.top - pad.bottom) * 0.72);
    const ddTop = pad.top + eqH + 10;
    const ddH = height - pad.bottom - ddTop;

    const eqVals = curve.map((p) => Number(p.equity));
    const ddVals = curve.map((p) => Number(p.drawdownPct || 0));
    const startEq = eqVals[0];
    const minEq = Math.min(...eqVals) * 0.992;
    const maxEq = Math.max(...eqVals) * 1.008;
    const eqRange = Math.max(maxEq - minEq, 1);
    const maxDd = Math.max(...ddVals, 1);

    const xAt = (i) => pad.left + (i / (curve.length - 1)) * plotW;
    const yEq = (v) => pad.top + ((maxEq - v) / eqRange) * eqH;
    const yDd = (d) => ddTop + (d / maxDd) * ddH;

    // Grid
    ctx.strokeStyle = 'rgba(148,163,184,0.09)';
    ctx.font = '10.5px JetBrains Mono, monospace';
    ctx.fillStyle = '#64738b';
    ctx.textAlign = 'left';
    for (let k = 0; k <= 3; k++) {
      const v = maxEq - (k / 3) * eqRange;
      const y = Math.round(yEq(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillText(`$${Math.round(v).toLocaleString()}`, w - pad.right + 5, y + 3);
    }

    // Baseline
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(148,163,184,0.35)';
    ctx.beginPath();
    ctx.moveTo(pad.left, yEq(startEq));
    ctx.lineTo(w - pad.right, yEq(startEq));
    ctx.stroke();
    ctx.setLineDash([]);

    const positive = eqVals[eqVals.length - 1] >= startEq;
    const lineCol = positive ? '#10b981' : '#ef4444';

    // Equity area
    ctx.beginPath();
    ctx.moveTo(xAt(0), pad.top + eqH);
    curve.forEach((p, i) => ctx.lineTo(xAt(i), yEq(p.equity)));
    ctx.lineTo(xAt(curve.length - 1), pad.top + eqH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + eqH);
    grad.addColorStop(0, positive ? 'rgba(16,185,129,0.28)' : 'rgba(239,68,68,0.28)');
    grad.addColorStop(1, 'rgba(13,17,24,0.02)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Equity line
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    curve.forEach((p, i) => (i === 0 ? ctx.moveTo(xAt(i), yEq(p.equity)) : ctx.lineTo(xAt(i), yEq(p.equity))));
    ctx.stroke();

    // Drawdown area
    ctx.beginPath();
    ctx.moveTo(xAt(0), ddTop);
    curve.forEach((p, i) => ctx.lineTo(xAt(i), yDd(p.drawdownPct || 0)));
    ctx.lineTo(xAt(curve.length - 1), ddTop);
    ctx.closePath();
    ctx.fillStyle = 'rgba(239,68,68,0.22)';
    ctx.fill();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.fillText(`-${maxDd.toFixed(1)}%`, w - pad.right + 5, ddTop + ddH - 1);

    if (hoverIdx !== null && curve[hoverIdx]) {
      const hx = xAt(hoverIdx);
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(226,232,240,0.4)';
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, height - pad.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [curve, w, height, hoverIdx]);

  const active = hoverIdx !== null ? curve[hoverIdx] : curve[curve.length - 1];

  return (
    <div ref={wrapRef} className="chart-box" style={{ height, minHeight: height }}>
      <canvas
        ref={canvasRef}
        onMouseMove={(e) => {
          if (!curve.length || !canvasRef.current) return;
          const r = canvasRef.current.getBoundingClientRect();
          const ratio = (e.clientX - r.left - 10) / Math.max(1, r.width - 74);
          if (ratio < 0 || ratio > 1) return setHoverIdx(null);
          setHoverIdx(Math.max(0, Math.min(curve.length - 1, Math.round(ratio * (curve.length - 1)))));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      />
      {active && (
        <div className="chart-tooltip">
          <span className="muted">{fmtShortTime(active.time)}</span>
          <span>Eq <b className="mono">${Number(active.equity).toLocaleString()}</b></span>
          <span>DD <b className="mono neg">-{Number(active.drawdownPct || 0).toFixed(2)}%</b></span>
        </div>
      )}
    </div>
  );
}
