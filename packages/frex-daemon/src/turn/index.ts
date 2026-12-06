/**
 * Turn lifecycle coordinator.
 *
 * docs/01-HLD.md §7, docs/02-LLD.md §7.
 * Coordinates prompt assembly, provider calls, patch validation, and route classification.
 * Does not write to disk (file writes are owned strictly by the journal).
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { MatchTier, Patch } from 'frex-shared';
import { compose } from '../composer/index.js';
import { classify, diffFacts } from '../classifier/index.js';
import { jail } from '../fsjail.js';
import { resolve as resolveAnchor } from '../resolver.js';
import { siblingStyles } from '../sniffer/index.js';
import { hashSource, type Session } from '../sessions.js';
import { applyEdits, describeUnmatched } from '../patcher/index.js';
import { defaultHistoryStore } from './history-store.js';
import { callWithRetry } from './retry.js';
import {
  TurnError,
  type TurnDeps,
  type TurnHandlers,
  type TurnOutcome,
} from './types.js';

export * from './types.js';
export * from './history-store.js';
export * from './retry.js';

export function noteForNextTurn(sessionId: string, note: string): void {
  defaultHistoryStore.noteForNextTurn(sessionId, note);
}

export function clearHistory(sessionId: string): void {
  defaultHistoryStore.clearHistory(sessionId);
}

export function historySize(): number {
  return defaultHistoryStore.size();
}

function jailSafe(root: string, rel: string): string | null {
  try {
    return jail(root, rel);
  } catch {
    return null;
  }
}

function readOrEmpty(abs: string | null): string {
  if (!abs) return '';
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return '';
  }
}

export async function runTurn(
  session: Session,
  prompt: string,
  deps: TurnDeps,
  handlers: TurnHandlers = {},
  signal?: AbortSignal,
): Promise<TurnOutcome> {
  const abs = jail(deps.root, session.anchor.file);

  let source: string;
  try {
    source = fs.readFileSync(abs, 'utf8');
  } catch {
    throw new TurnError(`cannot read ${session.anchor.file}`, 'ANCHOR_NOT_FOUND');
  }

  // External-edit guard: re-resolve if the file moved under us
  const currentHash = hashSource(source);
  if (currentHash !== session.sourceHash) {
    const re = resolveAnchor(source, session.anchor.file, session.anchor);
    if (!re) {
      throw new TurnError(`${session.anchor.file} changed and the element could not be found`, 'FILE_CHANGED');
    }
    deps.sessions.update(session.id, { range: re.range, sourceHash: currentHash });
    session = deps.sessions.get(session.id) ?? session;
  }

  const siblings = siblingStyles(deps.root, session.anchor.file).map((p) => ({
    path: p,
    content: readOrEmpty(jailSafe(deps.root, p)),
  }));

  const mem = defaultHistoryStore.getMemory(session.id);
  const pendingNotes = defaultHistoryStore.getNotes(session.id);

  const blocks = compose({
    profile: session.profile,
    range: session.range,
    selection: session.selection,
    source,
    siblings,
    prompt,
    fileChangedSinceHistory: !!mem && mem.listedHash !== currentHash,
    notes: pendingNotes,
  });

  const applied: { output: string; tiers: MatchTier[] } = { output: source, tiers: [] };
  const check = (patch: Patch): string | null => {
    const r = applyEdits(source, patch.edits);
    if (r.ok) {
      applied.output = r.output;
      applied.tiers = r.applied.map((a) => a.tier);
      return null;
    }
    return (
      'Some search blocks were not found exactly once in the current file. ' +
      'Copy search text byte-for-byte from the listing, without the line-number prefix.\n\n' +
      describeUnmatched(r.unmatched)
    );
  };

  const result = await callWithRetry(deps, blocks, mem?.history ?? [], check, handlers, signal);
  defaultHistoryStore.clearNotes(session.id);

  defaultHistoryStore.setMemory(session.id, {
    history: result.history,
    listedHash: currentHash,
  });

  return {
    turnId: crypto.randomUUID(),
    patch: result.patch,
    route: classify(diffFacts(source, applied.output, result.patch.kind)),
    usage: result.usage,
    output: applied.output,
    tiers: applied.tiers,
    baseHash: currentHash,
  };
}
