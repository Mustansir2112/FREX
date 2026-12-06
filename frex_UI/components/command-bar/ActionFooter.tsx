/**
 * Footer action buttons for the proposed patch phase.
 */
import type { SessionState } from '@/lib/session';
import { S } from './styles';

type Proposed = Extract<SessionState, { phase: 'proposed' }>;

const busy = (s: Proposed) =>
  s.decision === 'accepting' || s.decision === 'rejecting' || s.decision === 'discarding';

type ActionFooterProps = {
  state: Proposed;
  onRefine: () => void;
  onAccept: () => void;
  onReject: () => void;
  onDiscard: () => void;
};

export function ActionFooter({
  state,
  onRefine,
  onAccept,
  onReject,
  onDiscard,
}: ActionFooterProps) {
  const isBusy = busy(state);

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
