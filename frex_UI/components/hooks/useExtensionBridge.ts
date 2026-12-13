/**
 * Hook bridging window custom events and Chrome extension runtime messages.
 */
import { useEffect, useRef } from 'react';
import type { Selection, ServerFrame } from 'frex-shared';
import { isRestorable, type SessionEvent, type SessionState } from '@/lib/session';

export async function sendFrame(frame: Record<string, unknown>): Promise<boolean> {
  try {
    const res = (await browser.runtime.sendMessage({ t: 'frex:send', frame })) as { ok?: boolean } | undefined;
    return res?.ok === true;
  } catch {
    return false;
  }
}

export function useExtensionBridge(
  session: SessionState,
  dispatch: (action: SessionEvent) => void,
  setConn: (status: { status: string; detail?: string }) => void,
  newRequestId: () => string,
) {
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // Rehydrate a proposal after a page reload
  useEffect(() => {
    void browser.runtime
      .sendMessage({ t: 'frex:restore' })
      .then((res: { state?: SessionState | null } | undefined) => {
        if (res?.state) dispatch({ type: 'restore', state: res.state });
      })
      .catch(() => {});
  }, [dispatch]);

  // Park the proposal whenever something is on disk awaiting a decision
  useEffect(() => {
    void browser.runtime
      .sendMessage({ t: 'frex:persist', state: isRestorable(session) ? session : null })
      .catch(() => {});
  }, [session]);

  useEffect(() => {
    const onPicked = (e: Event) => {
      const selection = (e as CustomEvent<Selection>).detail;
      const requestId = newRequestId();
      dispatch({ type: 'picked', selection, requestId });
      void sendFrame({ id: requestId, t: 'session.open', selection }).then((ok) => {
        if (!ok) dispatch({ type: 'transport-lost' });
      });
    };

    const onFrame = (e: Event) => {
      dispatch({ type: 'frame', frame: (e as CustomEvent<ServerFrame>).detail });
    };

    const onStatus = (e: Event) => {
      const detail = (e as CustomEvent<{ status: string; detail?: string }>).detail;
      setConn(detail);
      if (detail.status === 'closed') {
        dispatch({ type: 'transport-lost' });
      } else if (
        detail.status === 'open' &&
        sessionRef.current.phase === 'error' &&
        sessionRef.current.code === 'TRANSPORT'
      ) {
        const cur = sessionRef.current;
        if (cur.sessionId && cur.selection) {
          const requestId = newRequestId();
          dispatch({ type: 'picked', selection: cur.selection, requestId });
          void sendFrame({ id: requestId, t: 'session.resume', sessionId: cur.sessionId }).then((ok) => {
            if (!ok) dispatch({ type: 'transport-lost' });
          });
        } else if (cur.selection) {
          const selection = cur.selection;
          const requestId = newRequestId();
          dispatch({ type: 'picked', selection, requestId });
          void sendFrame({ id: requestId, t: 'session.open', selection }).then((ok) => {
            if (!ok) dispatch({ type: 'transport-lost' });
          });
        }
      }
    };

    const onManualPair = (e: Event) => {
      const detail = (e as CustomEvent<string | { token: string; port?: number }>).detail;
      const payload = typeof detail === 'string' ? { token: detail } : detail;
      void browser.runtime.sendMessage({ t: 'frex:pair', ...payload }).then(() => {
        const cur = sessionRef.current;
        const selection = 'selection' in cur ? cur.selection : null;
        if (selection) {
          const requestId = newRequestId();
          dispatch({ type: 'picked', selection, requestId });
          void sendFrame({ id: requestId, t: 'session.open', selection }).then((ok) => {
            if (!ok) dispatch({ type: 'transport-lost' });
          });
        }
      });
    };

    window.addEventListener('frex:picked', onPicked);
    window.addEventListener('frex:frame', onFrame);
    window.addEventListener('frex:status', onStatus);
    window.addEventListener('frex:manual-pair', onManualPair);

    return () => {
      window.removeEventListener('frex:picked', onPicked);
      window.removeEventListener('frex:frame', onFrame);
      window.removeEventListener('frex:status', onStatus);
      window.removeEventListener('frex:manual-pair', onManualPair);
    };
  }, [dispatch, newRequestId, setConn]);
}
