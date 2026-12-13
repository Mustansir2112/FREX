/**
 * Type definitions and errors for the turn execution pipeline.
 */
import type { MatchTier, Patch, Usage } from 'frex-shared';
import type { Route } from '../classifier/index.js';
import type { CanonicalTurn, History, Provider } from '../providers/types.js';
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

export type FileTurnOutput = {
  file: string;
  before: string;
  after: string;
  baseHash: string;
};

export type TurnOutcome = {
  turnId: string;
  patch: Patch;
  route: Route;
  usage: Usage;
  /** Primary (or first modified) file output for backward compatibility. */
  output: string;
  /** Every modified file's before/after content and expected base SHA-1 hash. */
  fileOutputs: FileTurnOutput[];
  /** Whether Route A CSS preview should target only the clicked instance. */
  instanceScoped: boolean;
  /** Match tier per edit, in order. */
  tiers: MatchTier[];
  /** Hash of the primary file the patch was applied to — legacy write guard. */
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
  /** Provider-independent turn summary preserved across provider failover. */
  canonical?: CanonicalTurn[];
  /** Hash of the primary file as listed in the cached history's first message. */
  listedHash: string;
  /** Hashes per context file as listed in history. */
  listedHashes?: Record<string, string>;
};
