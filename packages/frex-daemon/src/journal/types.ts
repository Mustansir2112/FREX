/**
 * Types, error classes, and constants for the write journal.
 *
 * docs/01-HLD.md §9, docs/02-LLD.md §10.
 */
import crypto from 'node:crypto';

export type JournalState =
  | 'staged'
  | 'written'
  | 'committed'
  | 'reverted'
  | 'abandoned'
  | 'recovery_required';

export type TransactionPhase =
  | 'PREPARING'
  | 'PREPARED'
  | 'APPLYING'
  | 'APPLIED'
  | 'COMMITTED'
  | 'ROLLING_BACK'
  | 'ROLLED_BACK'
  | 'CONFLICTED'
  | 'RECOVERY_REQUIRED';

export type JournalEntry = {
  turnId: string;
  sessionId: string;
  txId?: string;
  txPhase?: TransactionPhase;
  /** Repo-relative, posix separators. */
  file: string;
  state: JournalState;
  sha1Before: string;
  sha1After: string | null;
  /** Relative to the project root. */
  backup: string;
  ts: number;
};

export class JournalError extends Error {
  constructor(
    message: string,
    readonly code: 'FILE_CHANGED' | 'NOT_FOUND' | 'BAD_STATE' | 'IO',
  ) {
    super(message);
    this.name = 'JournalError';
  }
}

export const KEEP_BACKUPS = 20;

export function sha1(data: Buffer | string): string {
  return crypto.createHash('sha1').update(data).digest('hex');
}
