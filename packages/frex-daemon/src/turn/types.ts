/**
 * Type definitions and errors for the turn execution pipeline.
 */
import type { MatchTier, Patch, Usage } from 'frex-shared';
import type { Route } from '../classifier/index.js';
import type { History, Provider } from '../providers/types.js';
import type { SessionStore } from '../sessions.js';

export type TurnDeps = {
  root: string;
  provider: Provider;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  sessions: SessionStore;
};

export type TurnHandlers = {
  onDelta?: (text: string) => void;
};

export type TurnOutcome = {
  turnId: string;
  patch: Patch;
  route: Route;
  usage: Usage;
  /** The full file with every edit applied. Not yet written anywhere. */
  output: string;
  /** Match tier per edit, in order. */
  tiers: MatchTier[];
  /** Hash of the source the patch was applied to — the journal's write guard. */
  baseHash: string;
};

export type TurnErrorCode =
  | 'FILE_CHANGED'
  | 'ANCHOR_NOT_FOUND'
  | 'LLM_FAILED'
  | 'JAIL_VIOLATION'
  | 'PATCH_UNMATCHED';

export class TurnError extends Error {
  constructor(
    message: string,
    readonly code: TurnErrorCode,
  ) {
    super(message);
    this.name = 'TurnError';
  }
}

export type SessionMemory = {
  history: History;
  /** Hash of the file as listed in the cached history's first message. */
  listedHash: string;
};
