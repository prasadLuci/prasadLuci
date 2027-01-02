import React, { useMemo } from 'react';

const PINE_KEYWORDS = new Set([
  'strategy', 'indicator', 'study', 'if', 'else', 'for', 'to', 'by', 'while', 'var', 'varip',
  'and', 'or', 'not', 'true', 'false', 'na', 'int', 'float', 'bool', 'string', 'color', 'export', 'import',
]);
const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'continue', 'break',
  'true', 'false', 'null', 'undefined', 'new', 'typeof', 'of', 'in',
]);

const TOKEN_RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|#[0-9a-fA-F]{3,8}\b|\b(?:ta|strategy|input|color|math|str|alert|request|syminfo|indicators)\.[a-zA-Z_][a-zA-Z0-9_]*\b|\b\d+(?:\.\d+)?\b|\b[a-zA-Z_][a-zA-Z0-9_]*\b|:=|==|!=|<=|>=|=>)/g;

/**
 * Pure React token highlighter for Pine Script v5 & JavaScript (zero dangerouslySetInnerHTML).
 */
export function PineHighlight({ code, language = 'pinescript' }) {
  const kwSet = language === 'pinescript' ? PINE_KEYWORDS : JS_KEYWORDS;

  const nodes = useMemo(() => {
    const src = String(code || '');
    const out = [];
    let last = 0;
    let m;
    TOKEN_RE.lastIndex = 0;
    let idx = 0;
    while ((m = TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) out.push(src.slice(last, m.index));
      const tok = m[0];
      let cls = '';
      if (tok.startsWith('//') || tok.startsWith('/*')) {
        cls = tok.startsWith('//@version') ? 'tok-directive' : 'tok-comment';
      } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
        cls = 'tok-string';
      } else if (tok.startsWith('#')) {
        cls = 'tok-color';
      } else if (/^\d/.test(tok)) {
        cls = 'tok-number';
      } else if (tok.includes('.')) {
        cls = 'tok-builtin';
      } else if (kwSet.has(tok)) {
        cls = 'tok-keyword';
      } else if (tok === 'plot' || tok === 'alertcondition' || tok === 'signal' || tok === 'log' || tok === 'nz' || tok === 'fixnan') {
        cls = 'tok-func';
      } else if (tok === ':=' || tok === '=>') {
        cls = 'tok-op';
      }
      if (cls) {
        out.push(<span key={idx++} className={cls}>{tok}</span>);
      } else {
        out.push(tok);
      }
      last = m.index + tok.length;
    }
    if (last < src.length) out.push(src.slice(last));
    if (src.endsWith('\n')) out.push(' ');
    return out;
  }, [code, kwSet]);

  return <>{nodes}</>;
}
