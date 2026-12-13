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
   * Atomically back up and write a multi-file batch for one turn.
   * Pre-validates ALL file hashes before writing ANY file, and rolls back
   * written files in this batch if an I/O write fails mid-batch.
   */
  writeBatch(
    turnId: string,
    sessionId: string,
    items: Array<{ rel: string; abs: string; content: string; expectedSha1: string }>,
  ): JournalEntry[] {
    if (items.length === 0) return [];
    const staged: Array<{ rel: string; abs: string; content: string; before: Buffer; sha1Before: string }> = [];

    // Pre-flight check on every file before modifying disk
    for (const item of items) {
      let before: Buffer;
      try {
        before = fs.readFileSync(item.abs);
      } catch (err) {
        throw new JournalError(`cannot read ${item.rel}: ${(err as Error).message}`, 'IO');
      }
      const sha1Before = sha1(before);
      if (sha1Before !== item.expectedSha1) {
        throw new JournalError(`${item.rel} changed on disk since the model read it; not overwriting`, 'FILE_CHANGED');
      }
      staged.push({ ...item, before, sha1Before });
    }

    const writtenEntries: JournalEntry[] = [];
    for (const s of staged) {
      const backupRel = createBackup(this.root, turnId, s.rel, s.before);
      const base: JournalEntry = {
        turnId,
        sessionId,
        file: s.rel,
        state: 'staged',
        sha1Before: s.sha1Before,
        sha1After: null,
        backup: backupRel,
        ts: Date.now(),
      };
      appendJournalEntry(this.file, base);

      try {
        atomicWrite(this.dir, s.abs, s.content);
      } catch (err) {
        appendJournalEntry(this.file, { ...base, state: 'abandoned', ts: Date.now() });
        // Roll back any earlier files written in this batch
        for (const prev of writtenEntries) {
          try {
            const orig = fs.readFileSync(path.join(this.root, prev.backup));
            atomicWrite(this.dir, path.join(this.root, prev.file), orig);
            appendJournalEntry(this.file, { ...prev, state: 'reverted', ts: Date.now() });
          } catch {
            // best effort cleanup
          }
        }
        throw new JournalError(`write to ${s.rel} failed: ${(err as Error).message}`, 'IO');
      }

      const written: JournalEntry = {
        ...base,
        state: 'written',
        sha1After: sha1(s.content),
        ts: Date.now(),
      };
      appendJournalEntry(this.file, written);
      writtenEntries.push(written);
    }

    return writtenEntries;
  }

  /**
   * Restore the file(s) written by `turnId` back to their pre-turn bytes.
   * Pre-validates every file in the turn before restoring any of them.
   */
  rollbackTurn(turnId: string): JournalEntry[] {
    const entries = this.entries();
    const matches = entries.filter((e) => e.turnId === turnId);
    if (matches.length === 0) throw new JournalError(`no journal entry for turn ${turnId}`, 'NOT_FOUND');

    const written = matches.filter((e) => e.state === 'written');
    if (written.length === 0) {
      throw new JournalError(`turn ${turnId} is ${matches[0]!.state}, not written`, 'BAD_STATE');
    }

    const restorations: Array<{ entry: JournalEntry; abs: string; original: Buffer }> = [];
    for (const entry of written) {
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
      restorations.push({ entry, abs, original });
    }

    const revertedEntries: JournalEntry[] = [];
    for (const r of restorations) {
      atomicWrite(this.dir, r.abs, r.original);
      const reverted: JournalEntry = { ...r.entry, state: 'reverted', ts: Date.now() };
      appendJournalEntry(this.file, reverted);
      revertedEntries.push(reverted);
    }
    return revertedEntries;
  }

  /**
   * Restore the single file written by `turnId` (first file if multi-file).
   */
  rollback(turnId: string): JournalEntry {
    return this.rollbackTurn(turnId)[0]!;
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
    const seenTurns = new Set<string>();
    for (const e of written) {
      if (seenTurns.has(e.turnId)) continue;
      seenTurns.add(e.turnId);
      try {
        reverted.push(...this.rollbackTurn(e.turnId));
      } catch (err) {
        return { reverted, refused: { entry: e, reason: (err as Error).message } };
      }
    }
    return { reverted, refused: null };
  }

  get(turnId: string): JournalEntry | null {
    return this.entries().find((e) => e.turnId === turnId) ?? null;
  }

  getAll(turnId: string): JournalEntry[] {
    return this.entries().filter((e) => e.turnId === turnId);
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
    const seenTurns = new Set<string>();
    for (const e of this.pending().sort((a, b) => b.ts - a.ts)) {
      if (e.state === 'staged') {
        appendJournalEntry(this.file, { ...e, state: 'abandoned', ts: Date.now() });
        continue;
      }
      if (seenTurns.has(e.turnId)) continue;
      seenTurns.add(e.turnId);
      try {
        reverted.push(...this.rollbackTurn(e.turnId));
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
