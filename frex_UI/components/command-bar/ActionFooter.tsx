/**
 * Footer action buttons for the proposed patch phase.
 */
import type { SessionState } from '@/lib/session';
import { S } from './styles';

type Proposed = Extract<SessionState, { phase: 'proposed' }>;

const busy = (s: Proposed) =>
  s.decision === 'previewing' ||
  s.decision === 'accepting' ||
  s.decision === 'rejecting' ||
  s.decision === 'discarding';

type ActionFooterProps = {
  state: Proposed;
  onRefine: () => void;
  onPreview: () => void;
  onAccept: () => void;
  onReject: () => void;
  onDiscard: () => void;
};

export function ActionFooter({
  state,
  onRefine,
  onPreview,
  onAccept,
  onReject,
  onDiscard,
}: ActionFooterProps) {
  const isBusy = busy(state);
  const awaitingRouteBApproval =
    state.route === 'B' &&
    !state.applied &&
    state.decision !== 'accepted' &&
    state.decision !== 'rejected' &&
    state.decision !== 'discarded';

  return (
    <div style={S.footer}>
      <button style={S.ghost} onClick={onRefine} disabled={isBusy}>
        Edit prompt
      </button>
      <span style={{ flex: 1 }} />
      {state.stack > 1 && (
        <button
          style={S.ghost}
          onClick={onDiscard}
          disabled={isBusy}
          title="Revert every preview in this session"
        >
          Discard all ({state.stack})
        </button>
      )}
      {awaitingRouteBApproval && (
        <button
          style={S.primary}
          onClick={onPreview}
          disabled={isBusy}
          title="Write this structural patch temporarily to disk so Vite can preview it"
        >
          {state.decision === 'previewing' ? 'Applying preview…' : 'Preview on disk'}
        </button>
      )}
      {(state.applied || !!state.css) && (
        <button style={S.danger} onClick={onReject} disabled={isBusy} title="Revert this preview">
          {state.decision === 'rejecting' ? 'Reverting…' : state.stack > 1 ? 'Undo step' : 'Reject'}
        </button>
      )}
      {(state.stack > 0 || !!state.css) && (
        <button style={S.primary} onClick={onAccept} disabled={isBusy} title="Keep the change">
          {state.decision === 'accepting' ? 'Keeping…' : 'Accept'}
        </button>
      )}
    </div>
  );
}
