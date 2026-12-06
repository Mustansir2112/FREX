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
  const cssSessionId = session.phase === 'proposed' ? session.sessionId : null;

  useEffect(() => {
    if (!css || !anchorId || !cssTurnId || !cssSessionId) return;
    const undoStyle = applyPreview(anchorId, css);
    const unwatch = watchTarget(anchorId, () => {
      void sendFrame({
        id: newRequestId(),
        t: 'preview.lost',
        sessionId: cssSessionId,
        turnId: cssTurnId,
      });
    });
    return () => {
      undoStyle();
      unwatch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [css, anchorId, cssTurnId, cssSessionId]);
}
