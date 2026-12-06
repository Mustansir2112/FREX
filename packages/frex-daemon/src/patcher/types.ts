/**
 * Types and constants for the 3-tier patcher.
 *
 * docs/02-LLD.md §8.
 */
import type { Edit, MatchTier } from 'frex-shared';

export type AppliedEdit = { edit: Edit; tier: MatchTier; similarity: number };

export type UnmatchedEdit = {
  edit: Edit;
  index: number;
  reason: string;
  /** Tier-3 best window score, when tier 3 ran. */
  best: number | null;
  /** Tier-3 second-best window score, when tier 3 ran. */
  runnerUp: number | null;
};

export type PatchResult =
  | { ok: true; output: string; applied: AppliedEdit[] }
  | { ok: false; output: string; applied: AppliedEdit[]; unmatched: UnmatchedEdit[] };

export type OneResult =
  | { ok: true; output: string; tier: MatchTier; similarity: number }
  | { ok: false; reason: string; best: number | null; runnerUp: number | null };

export type NormMatch =
  | { kind: 'none' }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'match'; start: number; end: number };

export type Window = { index: number; best: number; runnerUp: number | null };

export type Span = { start: number; end: number; text: string };

/** Tier 3 only considers searches of at least this many non-blank lines. */
export const FUZZY_MIN_LINES = 2;
/** Tier 3 is skipped for very large search blocks — cost grows with size². */
export const FUZZY_MAX_CHARS = 8000;
/**
 * Windows whose similarity cannot reach this are not scored precisely (they count as 0).
 */
export const FUZZY_PREFILTER = 0.5;
