/**
 * Client-side session state types and event definitions.
 *
 * docs/01-HLD.md §7.
 */
import type {
  EditScope,
  ErrorCode,
  MatchTier,
  Patch,
  ScopeAvailability,
  Selection,
  ServerFrame,
  SourceRange,
  Usage,
} from 'frex-shared';

/** What the developer has decided about the previews currently on disk. */
export type Decision =
  | null
  | 'previewing'
  | 'accepting'
  | 'rejecting'
  | 'discarding'
  | 'accepted'
  | 'rejected'
  | 'discarded';

export type WithSession = {
  selection: Selection;
  sessionId: string;
  range: SourceRange;
  /**
   * Previews written to disk in this session and not yet accepted or
   * reverted. Refinements stack, so this can exceed 1 — and anything above 0
   * means the developer's file currently differs from what they wrote.
   */
  stack: number;
  /** Target edit scope (instance-only vs global component vs auto). */
  scope?: EditScope;
  /** Server-reported blast radius & call-site scoping capability. */
  scopeInfo?: ScopeAvailability;
  /** All related files loaded in daemon context. */
  contextFiles?: string[];
};

export type SessionState =
  | { phase: 'idle' }
  | { phase: 'opening'; selection: Selection; requestId: string }
  | ({ phase: 'ready' } & WithSession)
  | ({ phase: 'generating'; prompt: string; requestId: string; progress: string } & WithSession)
  | ({
      phase: 'proposed';
      prompt: string;
      turnId: string;
      patch: Patch;
      route: 'A' | 'B';
      usage: Usage | null;
      applied: boolean;
      css: string | null;
      instanceScoped?: boolean;
      tiers: MatchTier[] | null;
      decision: Decision;
      decisionRequestId: string | null;
      decisionError: string | null;
    } & WithSession)
  | {
      phase: 'error';
      selection: Selection | null;
      sessionId: string | null;
      range: SourceRange | null;
      stack: number;
      scope?: EditScope;
      scopeInfo?: ScopeAvailability;
      contextFiles?: string[];
      code: ErrorCode | 'TRANSPORT';
      message: string;
    };

export type SessionEvent =
  | { type: 'picked'; selection: Selection; requestId: string }
  | { type: 'set-scope'; scope: EditScope }
  | { type: 'submit'; prompt: string; requestId: string }
  | { type: 'frame'; frame: ServerFrame }
  | { type: 'preview'; requestId: string }
  | { type: 'accept'; requestId: string }
  | { type: 'reject'; requestId: string }
  | { type: 'discard'; requestId: string }
  | { type: 'transport-lost' }
  | { type: 'refine' }
  | { type: 'dismiss' }
  | { type: 'restore'; state: SessionState };

export const initialState: SessionState = { phase: 'idle' };

export const PROGRESS_TAIL = 160;
export const IN_FLIGHT: Decision[] = ['previewing', 'accepting', 'rejecting', 'discarding'];
