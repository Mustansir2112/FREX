/**
 * Client-side session state pure reducer.
 *
 * docs/01-HLD.md §7.
 */
import { reduceAction } from './action-reducer.js';
import { reduceFrame } from './frame-reducer.js';
import type { SessionEvent, SessionState } from './types.js';

export * from './types.js';
export * from './predicates.js';
export * from './frame-reducer.js';
export * from './action-reducer.js';

/**
 * Pure reducer handling both UI actions and server frames.
 */
export function reduce(state: SessionState, event: SessionEvent): SessionState {
  if (event.type === 'frame') {
    return reduceFrame(state, event.frame);
  }
  return reduceAction(state, event);
}
