/**
 * Turn lifecycle coordinator.
 *
 * docs/01-HLD.md §7, docs/02-LLD.md §7.
 * Coordinates multi-file context loading, prompt assembly, provider calls,
 * multi-file patch validation, and route classification.
 * Does not write to disk (file writes are owned strictly by the journal).
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { EditScope, MatchTier, Patch } from 'frex-shared';
import { classifyMultiFile } from '../classifier/index.js';
import { buildComponentContext, buildScopePlan, enforceScopePolicy } from '../context/index.js';
import { compose } from '../composer/index.js';
import { jail } from '../fsjail.js';
import { applyMultiFileEdits, describeUnmatched, validatePatchedSyntax } from '../patcher/index.js';
import { resolve as resolveAnchor } from '../resolver.js';
import { hashSource, type Session } from '../sessions.js';
import { siblingStyles } from '../sniffer/index.js';
import { defaultHistoryStore } from './history-store.js';
import { callWithRetry } from './retry.js';
import {
  TurnError,
  type FileTurnOutput,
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
  scope: EditScope = 'auto',
): Promise<TurnOutcome> {
  const abs = jail(deps.root, session.anchor.file);

  let source: string;
  try {
    source = fs.readFileSync(abs, 'utf8');
  } catch {
    throw new TurnError(`cannot read ${session.anchor.file}`, 'ANCHOR_NOT_FOUND');
  }

  // External-edit guard: re-resolve if the primary file moved under us
  const currentHash = hashSource(source);
  if (currentHash !== session.sourceHash) {
    const re = resolveAnchor(source, session.anchor.file, session.anchor);
    if (!re) {
      throw new TurnError(`${session.anchor.file} changed and the element could not be found`, 'FILE_CHANGED');
    }
    deps.sessions.update(session.id, { range: re.range, sourceHash: currentHash });
    session = deps.sessions.get(session.id) ?? session;
  }

  // Build fresh multi-file component context (call site, definition, styles, dependencies)
  const ctx = buildComponentContext(deps.root, session.selection, session.range);
  const sources = new Map<string, string>();
  const currentHashes: Record<string, string> = {};

  sources.set(session.anchor.file, source);
  currentHashes[session.anchor.file] = currentHash;

  for (const rel of ctx.relatedFiles) {
    sources.set(rel.path, rel.content);
    currentHashes[rel.path] = hashSource(rel.content);
  }

  const siblings = siblingStyles(deps.root, session.anchor.file).map((p) => {
    const content = readOrEmpty(jailSafe(deps.root, p));
    if (!sources.has(p) && content) {
      sources.set(p, content);
      currentHashes[p] = hashSource(content);
    }
    return { path: p, content };
  });

  const mem = defaultHistoryStore.getMemory(session.id);
  const pendingNotes = defaultHistoryStore.getNotes(session.id);

  // Determine every file whose bytes changed since history was listed
  const changedFiles: Array<{ path: string; source: string }> = [];
  if (mem) {
    const prevHashes = mem.listedHashes ?? { [session.anchor.file]: mem.listedHash };
    for (const [filePath, fileSrc] of sources) {
      if (prevHashes[filePath] !== currentHashes[filePath]) {
        changedFiles.push({ path: filePath, source: fileSrc });
      }
    }
  }

  const scopeInfo = session.scopeInfo ?? ctx.scopeInfo;
  const globalTargetSource = scopeInfo.globalTargetFile
    ? sources.get(scopeInfo.globalTargetFile)
    : undefined;
  const scopePlan = buildScopePlan(scope, scopeInfo, [...sources.keys()], globalTargetSource);

  const blocks = compose({
    profile: session.profile,
    range: session.range,
    selection: session.selection,
    source,
    siblings,
    relatedFiles: ctx.relatedFiles,
    prompt,
    scope,
    scopeInfo,
    fileChangedSinceHistory: !!mem && mem.listedHash !== currentHash,
    changedFiles: changedFiles.length > 0 ? changedFiles : undefined,
    notes: pendingNotes,
  });

  // Only writable files per ScopePlan are authorized for mutations; read-only context
  // files (such as other consumers or a className-forwarding shared component in instance scope)
  // are rejected programmatically at both schema validation and patch check boundaries.
  const allowedFiles = [...scopePlan.writableFiles];

  const applied: {
    outputs: Map<string, { before: string; after: string; tiers: MatchTier[] }>;
    tiers: MatchTier[];
  } = { outputs: new Map(), tiers: [] };

  const check = (patch: Patch): string | null => {
    const r = applyMultiFileEdits(sources, patch.edits);
    if (!r.ok) {
      return (
        `Some search blocks failed to match uniquely near ${session.range.file}:${session.range.startLine}. ` +
        'Include the full target element (with its unique inner text or surrounding lines around that line number) so each `search` block appears EXACTLY ONCE, and copy text byte-for-byte without line-number prefixes.\n\n' +
        describeUnmatched(r.unmatched)
      );
    }
    const candidateDiffs = [...r.outputs].map(([file, out]) => ({
      file,
      before: out.before,
      after: out.after,
    }));
    const scopeCheck = enforceScopePolicy(scopePlan, scopeInfo, patch.edits, candidateDiffs);
    if (!scopeCheck.ok) {
      return scopeCheck.reason;
    }
    for (const [file, out] of r.outputs) {
      const syntaxErr = validatePatchedSyntax(file, out.after);
      if (syntaxErr) return syntaxErr;
    }
    applied.outputs = r.outputs;
    applied.tiers = r.tiers;
    return null;
  };

  const result = await callWithRetry(
    deps,
    blocks,
    mem?.history ?? [],
    check,
    handlers,
    signal,
    allowedFiles,
    mem?.canonical,
  );
  if (signal?.aborted) {
    throw new TurnError('turn aborted by newer request', 'LLM_FAILED');
  }
  defaultHistoryStore.clearNotes(session.id);

  const nextCanonical = [
    ...(mem?.canonical ?? []),
    {
      prompt,
      rationale: result.patch.rationale,
      files: result.patch.edits.map((e) => e.file),
      kind: result.patch.kind,
    },
  ].slice(-12);

  defaultHistoryStore.setMemory(session.id, {
    history: result.history,
    canonical: nextCanonical,
    listedHash: currentHash,
    listedHashes: currentHashes,
  });

  const fileOutputs: FileTurnOutput[] = [];
  const diffs: Array<{ file: string; before: string; after: string }> = [];
  for (const [filePath, out] of applied.outputs) {
    fileOutputs.push({
      file: filePath,
      before: out.before,
      after: out.after,
      baseHash: currentHashes[filePath] ?? hashSource(out.before),
    });
    diffs.push({ file: filePath, before: out.before, after: out.after });
  }

  const route = classifyMultiFile(diffs, session.anchor.file, result.patch.kind);
  const instanceScoped =
    scope === 'instance' || (scope !== 'global' && scopeInfo.usageCount > 1);

  const primaryOut = applied.outputs.get(session.anchor.file)?.after ?? fileOutputs[0]?.after ?? source;

  return {
    turnId: crypto.randomUUID(),
    patch: result.patch,
    route,
    usage: result.usage,
    output: primaryOut,
    fileOutputs,
    instanceScoped,
    tiers: applied.tiers,
    baseHash: currentHash,
  };
}
