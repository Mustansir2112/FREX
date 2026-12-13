/**
 * Presentation components for individual application phases.
 */
import { useState } from 'react';
import type { SessionState } from '@/lib/session';
import { S } from './styles';

type Proposed = Extract<SessionState, { phase: 'proposed' }>;

export function OpeningView() {
  return <div style={S.muted}>Resolving source…</div>;
}

export function GeneratingView({ progress }: { progress: string }) {
  return (
    <div style={S.muted}>
      <span style={S.spinner} /> Generating
      {progress && <div style={S.progress}>{progress}</div>}
    </div>
  );
}

export function DecisionBanner({ state }: { state: Proposed }) {
  if (state.decision === 'accepted') return <div style={S.ok}>Kept. The change is part of your file.</div>;
  if (state.decision === 'discarded') return <div style={S.muted}>All previews in this session were reverted.</div>;
  if (state.decision === 'rejected') {
    return (
      <div style={S.muted}>
        {state.stack > 0
          ? `Reverted this step. ${state.stack} earlier preview(s) still applied.`
          : 'Reverted. Your file is back to how it was.'}
      </div>
    );
  }
  return null;
}

export function ErrorView({
  code,
  message,
}: {
  code: string;
  message: string;
}) {
  const [pairToken, setPairToken] = useState('');
  const [pairPort, setPairPort] = useState('9999');

  const submitPair = () => {
    const t = pairToken.trim();
    const p = Number(pairPort);
    if (t && /^[0-9a-f]{64}$/i.test(t)) {
      window.dispatchEvent(
        new CustomEvent('frex:manual-pair', {
          detail: Number.isInteger(p) && p >= 1 && p <= 65535 ? { token: t, port: p } : t,
        }),
      );
    }
  };

  return (
    <div style={S.error}>
      <div>
        <strong>{code}</strong> — {message}
      </div>
      {code === 'TRANSPORT' && (
        <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(239,68,68,0.2)' }}>
          <div style={{ fontSize: 11, opacity: 0.85, marginBottom: 6 }}>
            If auto-pairing didn't run, enter port and paste the token from your <code>npm run daemon</code> terminal:
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="number"
              min={1}
              max={65535}
              value={pairPort}
              onChange={(e) => setPairPort(e.target.value)}
              aria-label="Daemon port"
              title="Daemon WebSocket port (default 9999)"
              style={{
                width: 68,
                padding: '5px 6px',
                borderRadius: 4,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'rgba(0,0,0,0.3)',
                color: '#fff',
                fontFamily: 'monospace',
                fontSize: 11,
              }}
            />
            <input
              type="text"
              placeholder="Paste 64-char token (e.g. cf7f664c...)"
              value={pairToken}
              onChange={(e) => setPairToken(e.target.value.trim())}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitPair();
                }
              }}
              style={{
                flex: 1,
                padding: '5px 8px',
                borderRadius: 4,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'rgba(0,0,0,0.3)',
                color: '#fff',
                fontFamily: 'monospace',
                fontSize: 11,
              }}
            />
            <button
              type="button"
              style={{
                padding: '5px 12px',
                borderRadius: 4,
                border: 'none',
                background: '#3b82f6',
                color: '#fff',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
              onClick={submitPair}
            >
              Pair
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
