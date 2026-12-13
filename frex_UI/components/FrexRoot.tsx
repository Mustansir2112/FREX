/**
 * Root React component for the FREX in-page extension UI.
 */
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties } from 'react';
import type { Picker, PickerState } from '@/lib/picker';
import { hasPendingPreview, initialState, reduce } from '@/lib/session';
import { Overlay } from './Overlay';
import { CommandBar } from './CommandBar';
import { sendFrame, useExtensionBridge } from './hooks/useExtensionBridge';
import { usePreviewApplier } from './hooks/usePreviewApplier';

type Props = { picker: Picker };

const newRequestId = () => crypto.randomUUID();

export function FrexRoot({ picker }: Props) {
  const [pick, setPick] = useState<PickerState>(() => picker.state);
  const [session, dispatch] = useReducer(reduce, initialState);
  const [conn, setConn] = useState<{ status: string; detail?: string }>({ status: 'idle' });
  const [, setTick] = useState(0);

  useEffect(() => picker.subscribe(setPick), [picker]);

  // Extension messaging and event bridge
  useExtensionBridge(session, dispatch, setConn, newRequestId);

  // Route A CSS preview application & element detachment watcher
  usePreviewApplier(session, sendFrame, newRequestId);

  // Closing with previews on disk discards them, then closes once confirmed
  const closeAfterDiscard = useRef(false);
  useEffect(() => {
    if (!closeAfterDiscard.current || session.phase !== 'proposed') return;
    if (session.decision === 'discarded') {
      closeAfterDiscard.current = false;
      dispatch({ type: 'dismiss' });
    } else if (session.decision === null && session.decisionError) {
      closeAfterDiscard.current = false;
    }
  }, [session]);

  useEffect(() => {
    if (!pick.armed) return;
    const bump = () => setTick((n) => n + 1);
    window.addEventListener('scroll', bump, { passive: true, capture: true });
    window.addEventListener('resize', bump, { passive: true });
    return () => {
      window.removeEventListener('scroll', bump, { capture: true });
      window.removeEventListener('resize', bump);
    };
  }, [pick.armed]);

  const onSubmit = useCallback(
    (prompt: string) => {
      if (!('sessionId' in session) || !session.sessionId) return;
      const requestId = newRequestId();
      const scope = 'scope' in session ? session.scope : undefined;
      dispatch({ type: 'submit', prompt, requestId });
      void sendFrame({
        id: requestId,
        t: 'turn.submit',
        sessionId: session.sessionId,
        prompt,
        ...(scope ? { scope } : {}),
      }).then((ok) => {
        if (!ok) dispatch({ type: 'transport-lost' });
      });
    },
    [session],
  );

  const decide = useCallback(
    (type: 'preview' | 'accept' | 'reject' | 'discard') => {
      if (session.phase !== 'proposed') return;
      const requestId = newRequestId();
      dispatch({ type, requestId });
      const frame =
        type === 'preview'
          ? { id: requestId, t: 'turn.preview', sessionId: session.sessionId, turnId: session.turnId }
          : type === 'accept'
            ? { id: requestId, t: 'turn.accept', sessionId: session.sessionId, turnId: session.turnId }
            : { id: requestId, t: 'turn.reject', sessionId: session.sessionId, turnId: type === 'discard' ? '*' : session.turnId };
      void sendFrame(frame).then((ok) => {
        if (!ok) dispatch({ type: 'transport-lost' });
      });
    },
    [session],
  );

  const onDismiss = useCallback(() => {
    if (session.phase === 'generating') {
      void sendFrame({ id: newRequestId(), t: 'turn.abort', sessionId: session.sessionId, turnId: '' });
    }
    if (session.phase === 'error' && session.stack > 0 && session.sessionId) {
      void sendFrame({ id: newRequestId(), t: 'turn.reject', sessionId: session.sessionId, turnId: '*' });
    }
    if (session.phase === 'proposed' && session.decisionError) {
      dispatch({ type: 'dismiss' });
      return;
    }
    if (session.phase === 'proposed' && hasPendingPreview(session) && session.decision !== 'accepted') {
      closeAfterDiscard.current = true;
      decide('discard');
      return;
    }
    dispatch({ type: 'dismiss' });
  }, [session, decide]);

  const rect = pick.target && pick.target.isConnected ? pick.target.getBoundingClientRect() : null;

  return (
    <>
      {pick.armed && <Overlay rect={rect} anchor={pick.anchor} level={pick.level} />}

      {pick.armed && (
        <div style={hintStyle}>
          <strong style={{ color: '#f8fafc' }}>FREX</strong>
          <span
            title={conn.detail ?? conn.status}
            style={{ width: 7, height: 7, borderRadius: '50%', background: DOT[conn.status] ?? '#64748b' }}
          />
          <span style={{ opacity: 0.8 }}>
            {pick.anchor
              ? `${pick.anchor.tag} · ${pick.anchor.file ? `${pick.anchor.file}:${pick.anchor.line}` : '(unannotated)'}`
              : 'hover an element'}
          </span>
          <kbd style={kbd}>click</kbd>
          <span style={{ opacity: 0.55 }}>select</span>
          <kbd style={kbd}>↑ ↓</kbd>
          <span style={{ opacity: 0.55 }}>parent</span>
          <kbd style={kbd}>esc</kbd>
        </div>
      )}

      {!pick.armed && (
        <CommandBar
          state={session}
          onSubmit={onSubmit}
          onScopeChange={(scope) => dispatch({ type: 'set-scope', scope })}
          onRefine={() => dispatch({ type: 'refine' })}
          onDismiss={onDismiss}
          onPreview={() => decide('preview')}
          onAccept={() => decide('accept')}
          onReject={() => decide('reject')}
          onDiscard={() => decide('discard')}
        />
      )}
    </>
  );
}

const DOT: Record<string, string> = {
  open: '#4ade80',
  connecting: '#fbbf24',
  closed: '#ef4444',
  idle: '#64748b',
};

const hintStyle: CSSProperties = {
  position: 'fixed',
  bottom: 20,
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 14px',
  borderRadius: 8,
  background: 'rgba(15,23,42,0.95)',
  color: '#e2e8f0',
  font: '500 12px/1 ui-sans-serif, system-ui, sans-serif',
  boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
  zIndex: 2147483647,
  pointerEvents: 'auto',
};

const kbd: CSSProperties = {
  padding: '2px 5px',
  borderRadius: 3,
  background: 'rgba(255,255,255,0.12)',
  font: '600 10px/1.4 ui-monospace, monospace',
};
