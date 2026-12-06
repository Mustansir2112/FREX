/**
 * State predicates and analytics utilities for session states.
 */
import type { Usage } from 'frex-shared';
import { IN_FLIGHT, type SessionState } from './types.js';

export function hasSession(
  state: SessionState,
): state is Extract<SessionState, { sessionId: string | null }> & { sessionId: string } {
  if (state.phase === 'ready' || state.phase === 'proposed' || state.phase === 'generating') return true;
  return state.phase === 'error' && !!state.sessionId && !!state.range && !!state.selection;
}

export function canSubmit(state: SessionState): boolean {
  if (state.phase === 'proposed') return !IN_FLIGHT.includes(state.decision);
  if (state.phase === 'ready') return true;
  return state.phase === 'error' && !!state.sessionId;
}

/**
 * True while a preview is awaiting a decision — closing now must discard it.
 * Covers both routes: B has bytes on disk, A has CSS in the page and a patch
 * parked on the daemon.
 */
export function hasPendingPreview(state: SessionState): boolean {
  if (state.phase === 'proposed' && state.css) return true;
  return 'stack' in state && state.stack > 0;
}

/**
 * Worth persisting across a page reload? Route B writes can trigger a full
 * reload, destroying the content script and its decision UI.
 */
export function isRestorable(state: SessionState): boolean {
  return state.phase === 'proposed' && state.stack > 0 && !IN_FLIGHT.includes(state.decision);
}

export function cacheHitRate(usage: Usage | null): number | null {
  if (!usage) return null;
  const total = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return total === 0 ? null : usage.cacheReadTokens / total;
}
