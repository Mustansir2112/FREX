/**
 * The write journal. docs/01-HLD.md §9, docs/02-LLD.md §10.
 *
 * Coordinates transaction safety, backups, and rollbacks for file writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { jail } from '../fsjail.js';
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
   * Two-phase preparation:
   *   1. Validate paths, canonical uniqueness, and pre-image hashes for ALL files.
   *   2. Materialize ALL backups and durable 'staged' (PREPARED) records BEFORE writing ANY file.
   *   3. Apply sequential atomic per-file replacements (APPLYING -> APPLIED).
   * If any write fails mid-batch, roll back earlier writes without clobbering external
   * edits and record 'recovery_required' if any rollback fails.
   */
  writeBatch(
    turnId: string,
    sessionId: string,
    items: Array<{ rel: string; abs: string; content: string; expectedSha1: string }>,
    options: { writer?: (frexDir: string, abs: string, content: string | Buffer) => void } = {},
  ): JournalEntry[] {
    if (items.length === 0) return [];
    const txId = crypto.randomUUID();
    const writer = options.writer ?? atomicWrite;
    const staged: Array<{
      rel: string;
      abs: string;
      content: string;
      before: Buffer;
      sha1Before: string;
      sha1After: string;
      backup: string;
    }> = [];
    const seenCanonical = new Set<string>();

    // Phase 1: PREPARING — jail check, deduplication, and hash verification on ALL files
    for (const item of items) {
      const confinedAbs = jail(this.root, item.rel);
      const key = process.platform === 'win32' ? confinedAbs.toLowerCase() : confinedAbs;
      if (seenCanonical.has(key)) {
        throw new JournalError(`duplicate canonical target in batch: ${item.rel}`, 'BAD_STATE');
      }
      seenCanonical.add(key);

      let before: Buffer;
      try {
        before = fs.readFileSync(confinedAbs);
      } catch (err) {
        throw new JournalError(`cannot read ${item.rel}: ${(err as Error).message}`, 'IO');
      }
      const sha1Before = sha1(before);
      if (sha1Before !== item.expectedSha1) {
        throw new JournalError(`${item.rel} changed on disk since the model read it; not overwriting`, 'FILE_CHANGED');
      }
      staged.push({
        rel: item.rel,
        abs: confinedAbs,
        content: item.content,
        before,
        sha1Before,
        sha1After: sha1(item.content),
        backup: '',
      });
    }

    // Phase 2: PREPARED — write ALL backups + durable staged records before touching any source file
    const stagedEntries: JournalEntry[] = [];
    for (const s of staged) {
      s.backup = createBackup(this.root, turnId, s.rel, s.before);
      const base: JournalEntry = {
        turnId,
        sessionId,
        txId,
        txPhase: 'PREPARED',
        file: s.rel,
        state: 'staged',
        sha1Before: s.sha1Before,
        sha1After: s.sha1After,
        backup: s.backup,
        ts: Date.now(),
      };
      appendJournalEntry(this.file, base);
      stagedEntries.push(base);
    }

    // Phase 3: APPLYING -> APPLIED — sequential per-file atomic swap
    const writtenEntries: JournalEntry[] = [];
    for (let i = 0; i < staged.length; i++) {
      const s = staged[i]!;
      const base = stagedEntries[i]!;
      try {
        // Re-verify expected pre-image right before swapping this file
        const latestDisk = fs.readFileSync(s.abs);
        if (sha1(latestDisk) !== s.sha1Before) {
          throw new JournalError(`${s.rel} changed externally just before write`, 'FILE_CHANGED');
        }
        writer(this.dir, s.abs, s.content);
      } catch (err) {
        const reason = (err as Error).message;
        appendJournalEntry(this.file, { ...base, txPhase: 'ROLLING_BACK', state: 'abandoned', ts: Date.now() });
        const rollbackFailures: string[] = [];
        for (let j = writtenEntries.length - 1; j >= 0; j--) {
          const prev = writtenEntries[j]!;
          try {
            const targetAbs = jail(this.root, prev.file);
            const onDisk = fs.readFileSync(targetAbs);
            if (sha1(onDisk) !== prev.sha1After) {
              throw new Error(`${prev.file} modified externally before rollback`);
            }
            const orig = fs.readFileSync(path.join(this.root, prev.backup));
            if (sha1(orig) !== prev.sha1Before) {
              throw new Error(`backup hash mismatch for ${prev.file}`);
            }
            writer(this.dir, targetAbs, orig);
            appendJournalEntry(this.file, { ...prev, txPhase: 'ROLLED_BACK', state: 'reverted', ts: Date.now() });
          } catch (rbErr) {
            rollbackFailures.push(`${prev.file}: ${(rbErr as Error).message}`);
            appendJournalEntry(this.file, {
              ...prev,
              txPhase: 'RECOVERY_REQUIRED',
              state: 'recovery_required',
              ts: Date.now(),
            });
          }
        }
        // Abandon any remaining staged items that were never applied
        for (let k = i + 1; k < stagedEntries.length; k++) {
          appendJournalEntry(this.file, { ...stagedEntries[k]!, txPhase: 'ROLLED_BACK', state: 'abandoned', ts: Date.now() });
        }
        const suffix = rollbackFailures.length > 0 ? ` (partial rollback failures: ${rollbackFailures.join('; ')})` : '';
        throw new JournalError(
          `write to ${s.rel} failed: ${reason}${suffix}`,
          err instanceof JournalError ? err.code : 'IO',
        );
      }

      const written: JournalEntry = {
        ...base,
        txPhase: 'APPLIED',
        state: 'written',
        sha1After: s.sha1After,
        ts: Date.now(),
      };
      appendJournalEntry(this.file, written);
      writtenEntries.push(written);
    }

    return writtenEntries;
  }

  /**
   * Restore the file(s) written by `turnId` back to their pre-turn bytes.
   * Re-validates jail confinement, post-write hashes, and backup hashes before restoring.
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
      const abs = jail(this.root, entry.file);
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
      if (sha1(original) !== entry.sha1Before) {
        throw new JournalError(`backup integrity check failed for ${entry.file}`, 'IO');
      }
      restorations.push({ entry, abs, original });
    }

    const revertedEntries: JournalEntry[] = [];
    for (let i = 0; i < restorations.length; i++) {
      const r = restorations[i]!;
      try {
        atomicWrite(this.dir, r.abs, r.original);
        const reverted: JournalEntry = { ...r.entry, txPhase: 'ROLLED_BACK', state: 'reverted', ts: Date.now() };
        appendJournalEntry(this.file, reverted);
        revertedEntries.push(reverted);
      } catch (err) {
        for (let k = i; k < restorations.length; k++) {
          appendJournalEntry(this.file, {
            ...restorations[k]!.entry,
            txPhase: 'RECOVERY_REQUIRED',
            state: 'recovery_required',
            ts: Date.now(),
          });
        }
        throw new JournalError(`rollback failed on ${r.entry.file}: ${(err as Error).message}`, 'IO');
      }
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
    return this.entries().filter(
      (e) => e.state === 'written' || e.state === 'staged' || e.state === 'recovery_required',
    );
  }

  recoveryRequired(): JournalEntry[] {
    return this.entries().filter((e) => e.state === 'recovery_required');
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
