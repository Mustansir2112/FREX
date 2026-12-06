/**
 * Inline CSS style dictionaries for CommandBar and subcomponents.
 */
import type { CSSProperties } from 'react';

export const mono = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export const S: Record<string, CSSProperties> = {
  panel: {
    position: 'fixed',
    bottom: 20,
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'min(640px, calc(100vw - 32px))',
    maxHeight: 'min(70vh, 640px)',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    padding: 14,
    borderRadius: 10,
    background: 'rgba(15,23,42,0.97)',
    color: '#e2e8f0',
    font: '13px/1.45 ui-sans-serif, system-ui, sans-serif',
    boxShadow: '0 12px 32px rgba(0,0,0,0.4)',
    zIndex: 2147483647,
    pointerEvents: 'auto',
    boxSizing: 'border-box',
  },
  header: { display: 'flex', alignItems: 'center', gap: 10 },
  target: { font: `12px ${mono}`, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  close: { background: 'none', border: 'none', color: '#94a3b8', fontSize: 18, cursor: 'pointer', padding: '0 4px' },
  muted: { color: '#94a3b8' },
  progress: { marginTop: 6, font: `11px ${mono}`, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  spinner: {
    display: 'inline-block', width: 10, height: 10, marginRight: 6, borderRadius: '50%',
    border: '2px solid #475569', borderTopColor: '#60a5fa', verticalAlign: '-1px',
  },
  error: { padding: '8px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.15)', color: '#fca5a5' },
  rationale: { color: '#f1f5f9' },
  pills: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  pill: { padding: '2px 8px', borderRadius: 999, background: 'rgba(255,255,255,0.08)', font: `11px ${mono}` },
  pillWarn: { background: 'rgba(251,191,36,0.15)', color: '#fcd34d' },
  pillLive: { background: 'rgba(96,165,250,0.18)', color: '#bfdbfe' },
  pillOk: { background: 'rgba(74,222,128,0.15)', color: '#bbf7d0' },
  ok: { color: '#bbf7d0' },
  diffScroll: { overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 },
  edit: { borderRadius: 6, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.08)' },
  editHeader: {
    display: 'flex', justifyContent: 'space-between', padding: '4px 8px',
    background: 'rgba(255,255,255,0.04)', font: `11px ${mono}`, color: '#94a3b8',
  },
  diff: { margin: 0, padding: '4px 0', font: `12px/1.5 ${mono}`, overflowX: 'auto' },
  add: { background: 'rgba(74,222,128,0.12)', color: '#bbf7d0', padding: '0 8px', whiteSpace: 'pre' },
  del: { background: 'rgba(248,113,113,0.12)', color: '#fecaca', padding: '0 8px', whiteSpace: 'pre' },
  same: { color: '#94a3b8', padding: '0 8px', whiteSpace: 'pre' },
  mark: { display: 'inline-block', width: 14, opacity: 0.6, userSelect: 'none' },
  details: { font: `11px ${mono}` },
  summary: { cursor: 'pointer', color: '#94a3b8' },
  pre: { margin: '6px 0 0', padding: 8, borderRadius: 6, background: 'rgba(255,255,255,0.04)', whiteSpace: 'pre-wrap' },
  inputRow: { display: 'flex', gap: 8, alignItems: 'flex-end' },
  input: {
    flex: 1, resize: 'none', padding: '8px 10px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.12)',
    background: 'rgba(255,255,255,0.04)', color: '#f1f5f9', font: 'inherit', outline: 'none',
  },
  primary: {
    padding: '8px 14px', borderRadius: 6, border: 'none', background: '#3b82f6', color: '#fff',
    font: '600 13px ui-sans-serif, system-ui, sans-serif', cursor: 'pointer',
  },
  footer: { display: 'flex', gap: 8, alignItems: 'center' },
  danger: {
    padding: '6px 12px', borderRadius: 6, border: '1px solid rgba(248,113,113,0.4)', background: 'transparent',
    color: '#fecaca', font: '12px ui-sans-serif, system-ui, sans-serif', cursor: 'pointer',
  },
  ghost: {
    padding: '6px 12px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.12)', background: 'transparent',
    color: '#cbd5e1', font: '12px ui-sans-serif, system-ui, sans-serif', cursor: 'pointer',
  },
};
