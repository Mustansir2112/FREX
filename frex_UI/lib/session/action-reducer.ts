/**
 * Reducer logic for client-initiated UI action events.
 */
import { hasSession, isRestorable } from './predicates.js';
import {
  initialState,
  IN_FLIGHT,
  type SessionEvent,
  type SessionState,
} from './types.js';

export function reduceAction(
  state: SessionState,
  event: Exclude<SessionEvent, { type: 'frame' }>,
): SessionState {
  switch (event.type) {
    case 'picked':
      return { phase: 'opening', selection: event.selection, requestId: event.requestId };

    case 'set-scope':
      if (state.phase === 'ready' || state.phase === 'proposed' || state.phase === 'error') {
        return { ...state, scope: event.scope };
      }
      return state;

    case 'dismiss':
      return initialState;

    case 'restore':
      if (state.phase !== 'idle') return state;
      return isRestorable(event.state) ? event.state : state;

    case 'submit': {
      if (!hasSession(state)) return state;
      if (state.phase === 'proposed' && IN_FLIGHT.includes(state.decision)) return state;
      const prompt = event.prompt.trim();
      if (!prompt) return state;
      return {
        phase: 'generating',
        selection: state.selection!,
        sessionId: state.sessionId!,
        range: state.range!,
        stack: state.stack,
        ...(state.scope ? { scope: state.scope } : {}),
        ...(state.scopeInfo ? { scopeInfo: state.scopeInfo } : {}),
        ...(state.contextFiles ? { contextFiles: state.contextFiles } : {}),
        prompt,
        requestId: event.requestId,
        progress: '',
      };
    }

    case 'preview':
      if (
        state.phase !== 'proposed' ||
        state.route !== 'B' ||
        state.applied ||
        IN_FLIGHT.includes(state.decision)
      ) {
        return state;
      }
      return { ...state, decision: 'previewing', decisionRequestId: event.requestId, decisionError: null };

    case 'accept':
      if (state.phase !== 'proposed' || (state.stack === 0 && !state.css) || IN_FLIGHT.includes(state.decision)) {
        return state;
      }
      return { ...state, decision: 'accepting', decisionRequestId: event.requestId, decisionError: null };

    case 'reject':
      if (state.phase !== 'proposed' || (!state.applied && !state.css) || IN_FLIGHT.includes(state.decision)) {
        return state;
      }
      return { ...state, decision: 'rejecting', decisionRequestId: event.requestId, decisionError: null };

    case 'discard':
      if (state.phase !== 'proposed' || (state.stack === 0 && !state.css) || IN_FLIGHT.includes(state.decision)) {
        return state;
      }
      return { ...state, decision: 'discarding', decisionRequestId: event.requestId, decisionError: null };

    case 'refine':
      if (state.phase !== 'proposed') return state;
      return {
        phase: 'ready',
        selection: state.selection,
        sessionId: state.sessionId,
        range: state.range,
        stack: state.stack,
        ...(state.scope ? { scope: state.scope } : {}),
        ...(state.scopeInfo ? { scopeInfo: state.scopeInfo } : {}),
        ...(state.contextFiles ? { contextFiles: state.contextFiles } : {}),
      };

    case 'transport-lost':
      if (state.phase === 'generating' || state.phase === 'opening') {
        return {
          phase: 'error',
          selection: state.selection,
          sessionId: state.phase === 'generating' ? state.sessionId : null,
          range: state.phase === 'generating' ? state.range : null,
          stack: state.phase === 'generating' ? state.stack : 0,
          ...(state.phase === 'generating' && state.scope ? { scope: state.scope } : {}),
          ...(state.phase === 'generating' && state.scopeInfo ? { scopeInfo: state.scopeInfo } : {}),
          ...(state.phase === 'generating' && state.contextFiles ? { contextFiles: state.contextFiles } : {}),
          code: 'TRANSPORT',
          message: 'Lost connection to the FREX daemon.',
        };
      }
      if (state.phase === 'proposed' && IN_FLIGHT.includes(state.decision)) {
        return {
          ...state,
          decision: null,
          decisionRequestId: null,
          decisionError: 'Lost connection to the FREX daemon. Your file was not changed by this action.',
        };
      }
      return state;
  }
}
