/**
 * Backup file management and backup directory garbage collection.
 */
import fs from 'node:fs';
import path from 'node:path';
import { KEEP_BACKUPS, type JournalEntry } from './types.js';

/**
 * Backs up original file bytes before a turn is written to disk.
 */
export function createBackup(
  root: string,
  turnId: string,
  rel: string,
  before: Buffer,
): string {
  const backupRel = path.join('.frex', 'backups', turnId, rel).split(path.sep).join('/');
  const backupAbs = path.join(root, backupRel);
  fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
  fs.writeFileSync(backupAbs, before);
  return backupRel;
}

/**
 * Deletes backups of finished turns beyond the newest `keep`.
 */
export function cleanOldBackups(
  frexDir: string,
  entries: JournalEntry[],
  keep = KEEP_BACKUPS,
): number {
  const activeTurnIds = new Set(
    entries
      .filter((e) => e.state === 'written' || e.state === 'staged' || e.state === 'recovery_required')
      .map((e) => e.turnId),
  );
  const finishedTurnIds: string[] = [];
  const seen = new Set<string>();
  for (const e of [...entries].sort((a, b) => b.ts - a.ts)) {
    if (activeTurnIds.has(e.turnId) || seen.has(e.turnId)) continue;
    if (e.state === 'committed' || e.state === 'reverted' || e.state === 'abandoned') {
      seen.add(e.turnId);
      finishedTurnIds.push(e.turnId);
    }
  }
  let removed = 0;
  for (const turnId of finishedTurnIds.slice(keep)) {
    const dir = path.join(frexDir, 'backups', turnId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}
