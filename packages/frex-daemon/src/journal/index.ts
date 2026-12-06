/**
 * The write journal. docs/01-HLD.md §9, docs/02-LLD.md §10.
 *
 * Coordinates transaction safety, backups, and rollbacks for file writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './atomic-write.js';
import { appendJournalEntry, readJournalEntries } from './log-store.js';
import { cleanOldBackups, createBackup } from './backups.js';
import {
  JournalError,
  KEEP_BACKUPS,
  sha1,
  type JournalEntry,
  type JournalState,
} from './types.js';

export * from './types.js';
export * from './atomic-write.js';
export * from './log-store.js';
export * from './backups.js';

export class Journal {
  readonly dir: string;
  private readonly file: string;

  constructor(readonly root: string) {
    this.dir = path.join(root, '.frex');
    this.file = path.join(this.dir, 'journal.jsonl');
    fs.mkdirSync(path.join(this.dir, 'tmp'), { recursive: true });
    const ignore = path.join(this.dir, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  }

  /**
   * Back up `abs`, then atomically replace it with `content`.
   * Refuses on hash mismatch (developer edited the file while the model was thinking).
   */
  write(
    turnId: string,
    sessionId: string,
    rel: string,
    abs: string,
    content: string,
    expectedSha1: string,
  ): JournalEntry {
    let before: Buffer;
    try {
      before = fs.readFileSync(abs);
    } catch (err) {
      throw new JournalError(`cannot read ${rel}: ${(err as Error).message}`, 'IO');
    }

    const sha1Before = sha1(before);
    if (sha1Before !== expectedSha1) {
      throw new JournalError(`${rel} changed on disk since the model read it; not overwriting`, 'FILE_CHANGED');
    }

    const backupRel = createBackup(this.root, turnId, rel, before);

    const base: JournalEntry = {
      turnId,
      sessionId,
      file: rel,
      state: 'staged',
      sha1Before,
      sha1After: null,
      backup: backupRel,
      ts: Date.now(),
    };
    appendJournalEntry(this.file, base);

    try {
      atomicWrite(this.dir, abs, content);
    } catch (err) {
      appendJournalEntry(this.file, { ...base, state: 'abandoned', ts: Date.now() });
      throw new JournalError(`write to ${rel} failed: ${(err as Error).message}`, 'IO');
    }

    const written: JournalEntry = {
      ...base,
      state: 'written',
      sha1After: sha1(content),
      ts: Date.now(),
    };
    appendJournalEntry(this.file, written);
    return written;
  }

  /**
   * Restore the file to its bytes before `turnId` was written.
   */
  rollback(turnId: string): JournalEntry {
    const entry = this.get(turnId);
    if (!entry) throw new JournalError(`no journal entry for turn ${turnId}`, 'NOT_FOUND');
    if (entry.state !== 'written') {
      throw new JournalError(`turn ${turnId} is ${entry.state}, not written`, 'BAD_STATE');
    }

    const abs = path.join(this.root, entry.file);
    let current: Buffer;
    try {
      current = fs.readFileSync(abs);
    } catch (err) {
      throw new JournalError(`cannot read ${entry.file}: ${(err as Error).message}`, 'IO');
    }
    if (sha1(current) !== entry.sha1After) {
      throw new JournalError(
        `${entry.file} was modified after FREX wrote it; not reverting over those changes`,
        'FILE_CHANGED',
      );
    }

    let original: Buffer;
    try {
      original = fs.readFileSync(path.join(this.root, entry.backup));
    } catch (err) {
      throw new JournalError(`backup for turn ${turnId} is missing: ${(err as Error).message}`, 'IO');
    }

    atomicWrite(this.dir, abs, original);
    const reverted: JournalEntry = { ...entry, state: 'reverted', ts: Date.now() };
    appendJournalEntry(this.file, reverted);
    return reverted;
  }

  /**
   * Accept every written preview in a session.
   */
  commitSession(sessionId: string): JournalEntry[] {
    const committed: JournalEntry[] = [];
    for (const e of this.entries()) {
      if (e.sessionId === sessionId && e.state === 'written') {
        const c: JournalEntry = { ...e, state: 'committed', ts: Date.now() };
        appendJournalEntry(this.file, c);
        committed.push(c);
      }
    }
    this.gc();
    return committed;
  }

  /**
   * Revert every written preview in a session, newest first.
   */
  revertSession(
    sessionId: string,
  ): { reverted: JournalEntry[]; refused: { entry: JournalEntry; reason: string } | null } {
    const written = this.entries()
      .filter((e) => e.sessionId === sessionId && e.state === 'written')
      .sort((a, b) => b.ts - a.ts);
    const reverted: JournalEntry[] = [];
    for (const e of written) {
      try {
        reverted.push(this.rollback(e.turnId));
      } catch (err) {
        return { reverted, refused: { entry: e, reason: (err as Error).message } };
      }
    }
    return { reverted, refused: null };
  }

  get(turnId: string): JournalEntry | null {
    return this.entries().find((e) => e.turnId === turnId) ?? null;
  }

  entries(): JournalEntry[] {
    return readJournalEntries(this.file);
  }

  pending(): JournalEntry[] {
    return this.entries().filter((e) => e.state === 'written' || e.state === 'staged');
  }

  revertPending(): { reverted: JournalEntry[]; refused: Array<{ entry: JournalEntry; reason: string }> } {
    const reverted: JournalEntry[] = [];
    const refused: Array<{ entry: JournalEntry; reason: string }> = [];
    for (const e of this.pending().sort((a, b) => b.ts - a.ts)) {
      if (e.state === 'staged') {
        appendJournalEntry(this.file, { ...e, state: 'abandoned', ts: Date.now() });
        continue;
      }
      try {
        reverted.push(this.rollback(e.turnId));
      } catch (err) {
        refused.push({ entry: e, reason: (err as Error).message });
      }
    }
    return { reverted, refused };
  }

  keepPending(): JournalEntry[] {
    const kept: JournalEntry[] = [];
    for (const e of this.pending()) {
      const state: JournalState = e.state === 'written' ? 'committed' : 'abandoned';
      const next: JournalEntry = { ...e, state, ts: Date.now() };
      appendJournalEntry(this.file, next);
      kept.push(next);
    }
    return kept;
  }

  gc(keep = KEEP_BACKUPS): number {
    return cleanOldBackups(this.dir, this.entries(), keep);
  }
}
