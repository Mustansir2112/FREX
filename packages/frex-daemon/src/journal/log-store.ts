/**
 * Append-only JSONL log store for journal transactions.
 */
import fs from 'node:fs';
import type { JournalEntry } from './types.js';

export function appendJournalEntry(logFile: string, entry: JournalEntry): void {
  const line = `${JSON.stringify(entry)}\n`;
  const fd = fs.openSync(logFile, 'a');
  try {
    fs.writeSync(fd, line);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Reads all entries from journal.jsonl and returns current state per turn (last line per turn wins).
 */
export function readJournalEntries(logFile: string): JournalEntry[] {
  let text: string;
  try {
    text = fs.readFileSync(logFile, 'utf8');
  } catch {
    return [];
  }
  const latest = new Map<string, JournalEntry>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as JournalEntry;
      if (typeof e.turnId === 'string') {
        const key = typeof e.file === 'string' ? `${e.turnId}\0${e.file}` : e.turnId;
        latest.set(key, e);
      }
    } catch {
      // A torn final line from a crash mid-append. Every earlier line is intact.
    }
  }
  return [...latest.values()];
}
