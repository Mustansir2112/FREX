/**
 * Reducer logic for daemon server frames.
 */
import type { ServerFrame } from 'frex-shared';
import { PROGRESS_TAIL, type SessionState } from './types.js';

export function reduceFrame(state: SessionState, frame: ServerFrame): SessionState {
  switch (frame.t) {
    case 'session.ok':
      if (state.phase !== 'opening' || frame.id !== state.requestId) return state;
      return { phase: 'ready', selection: state.selection, sessionId: frame.sessionId, range: frame.range, stack: 0 };

    case 'turn.delta':
      if (state.phase !== 'generating' || frame.id !== state.requestId) return state;
      return { ...state, progress: (state.progress + frame.text).slice(-PROGRESS_TAIL) };

    case 'turn.patch':
      if (state.phase !== 'generating' || frame.id !== state.requestId) return state;
      return {
        phase: 'proposed',
        selection: state.selection,
        sessionId: state.sessionId,
        range: state.range,
        stack: state.stack,
        prompt: state.prompt,
        turnId: frame.turnId,
        patch: frame.patch,
        route: frame.route,
        usage: null,
        applied: false,
        css: null,
        tiers: null,
        decision: null,
        decisionRequestId: null,
        decisionError: null,
      };

    case 'preview.css':
      if (state.phase !== 'proposed' || frame.turnId !== state.turnId) return state;
      return { ...state, css: frame.css };

    case 'preview.disk':
      if (state.phase !== 'proposed' || frame.turnId !== state.turnId || state.applied) return state;
      return { ...state, applied: true, css: null, tiers: frame.tiers, stack: state.stack + 1 };

    case 'turn.done':
      if (state.phase !== 'proposed' || frame.turnId !== state.turnId) return state;
      return { ...state, usage: frame.usage };

    case 'turn.committed':
      if (state.phase !== 'proposed' || frame.id !== state.decisionRequestId) return state;
      return { ...state, decision: 'accepted', decisionRequestId: null, css: null, stack: 0 };

    case 'turn.reverted':
      if (state.phase !== 'proposed' || frame.id !== state.decisionRequestId) return state;
      if (state.decision === 'discarding') {
        return { ...state, decision: 'discarded', decisionRequestId: null, applied: false, css: null, stack: 0 };
      }
      return {
        ...state,
        decision: 'rejected',
        decisionRequestId: null,
        applied: false,
        css: null,
        stack: Math.max(0, state.stack - 1),
      };

    case 'error': {
      if (state.phase === 'proposed' && frame.id === state.decisionRequestId) {
        return { ...state, decision: null, decisionRequestId: null, decisionError: frame.message };
      }
      const waiting = (state.phase === 'opening' || state.phase === 'generating') && frame.id === state.requestId;
      if (!waiting) return state;
      return {
        phase: 'error',
        selection: state.selection,
        sessionId: state.phase === 'generating' ? state.sessionId : null,
        range: state.phase === 'generating' ? state.range : null,
        stack: state.phase === 'generating' ? state.stack : 0,
        code: frame.code,
        message: frame.message,
      };
    }

    default:
      return state;
  }
}
