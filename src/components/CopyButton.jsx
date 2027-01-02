import React, { useState, useRef, useEffect } from 'react';

let lastAnnounced = '';

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export function CopyButton({ text, label = 'Copy', ariaLabel, className = 'btn btn-sm copy-btn', compact = false }) {
  const [status, setStatus] = useState(null); // 'copied' | 'failed' | null
  const [liveMsg, setLiveMsg] = useState('');
  const timerRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  async function handleCopy() {
    const value = String(text ?? '');
    if (!value) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        ok = true;
      } else {
        ok = legacyCopy(value);
      }
    } catch {
      ok = legacyCopy(value);
    }

    clearTimeout(timerRef.current);
    setStatus(null);
    let msg = ok ? 'Copied' : 'Copy failed';
    if (msg === lastAnnounced) msg += '\u00A0';
    lastAnnounced = msg;

    requestAnimationFrame(() => {
      setStatus(ok ? 'copied' : 'failed');
      setLiveMsg(msg);
    });

    timerRef.current = setTimeout(() => {
      setStatus(null);
      setLiveMsg('');
    }, 2000);
  }

  return (
    <span className="copy-wrap">
      <button
        type="button"
        className={className}
        data-copied={status === 'copied' ? '' : undefined}
        data-failed={status === 'failed' ? '' : undefined}
        aria-label={compact ? ariaLabel || label : undefined}
        onClick={handleCopy}
        title={ariaLabel || label}
      >
        {status === 'copied' ? (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        ) : (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        )}
        {!compact && <span>{status === 'copied' ? 'Copied' : status === 'failed' ? 'Failed' : label}</span>}
      </button>
      <span className="copy-tip" role="status">{liveMsg}</span>
    </span>
  );
}
