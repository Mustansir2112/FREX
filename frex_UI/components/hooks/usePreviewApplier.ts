/**
 * Hook managing Route A scoped CSS preview injection and element mutation watching.
 */
import { useEffect } from 'react';
import type { SessionState } from '@/lib/session';
import { applyPreview, watchTarget } from '@/lib/preview';

export function usePreviewApplier(
  session: SessionState,
  sendFrame: (frame: Record<string, unknown>) => Promise<boolean>,
  newRequestId: () => string,
) {
  const css = session.phase === 'proposed' ? session.css : null;
  const cssTurnId = session.phase === 'proposed' ? session.turnId : null;
  const anchorId = 'selection' in session && session.selection ? session.selection.anchor.id : null;
  const instanceKey =
    'selection' in session && session.selection ? (session.selection.instanceKey ?? null) : null;
  const instanceScoped = session.phase === 'proposed' ? Boolean(session.instanceScoped) : false;
  const cssSessionId = session.phase === 'proposed' ? session.sessionId : null;

  useEffect(() => {
    if (!css || !anchorId || !cssTurnId || !cssSessionId) return;
    const notifyLost = () => {
      void sendFrame({
        id: newRequestId(),
        t: 'preview.lost',
        sessionId: cssSessionId,
        turnId: cssTurnId,
      });
    };
    const undoStyle = applyPreview(anchorId, css, {
      instanceScoped,
      instanceKey,
      onInstanceMissing: notifyLost,
    });
    const unwatch = watchTarget(
      anchorId,
      notifyLost,
      document,
      instanceScoped ? instanceKey : null,
    );
    return () => {
      undoStyle();
      unwatch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [css, anchorId, instanceKey, instanceScoped, cssTurnId, cssSessionId]);
}
