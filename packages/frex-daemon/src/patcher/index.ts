/**
 * 3-tier patch engine entry point.
 *
 * docs/02-LLD.md §8.
 * Applies exact, normalized, or fuzzy edits to source text while preserving
 * byte-for-byte formatting, BOM, line breaks, and indentation.
 */
import type { Edit, MatchTier } from 'frex-shared';
import { occurrences } from './exact.js';
import { bestWindow } from './fuzzy.js';
import { normalizedMatch, reindentForTier2b } from './normalized.js';
import { shouldAcceptFuzzy } from './policy.js';
import {
  detectEol,
  lineSpans,
  minIndent,
  rebase,
  splitLines,
  toEol,
} from './text-utils.js';
import {
  FUZZY_MAX_CHARS,
  FUZZY_MIN_LINES,
  type AppliedEdit,
  type OneResult,
  type PatchResult,
  type UnmatchedEdit,
} from './types.js';

export * from './types.js';
export * from './text-utils.js';
export * from './exact.js';
export * from './normalized.js';
export * from './fuzzy.js';
export * from './policy.js';
export * from './validate.js';

/**
 * Applies a list of search/replace edits sequentially.
 *
 * All or nothing: if any edit fails, returns original source untouched.
 */
export function applyEdits(source: string, edits: Edit[]): PatchResult {
  let current = source;
  const applied: AppliedEdit[] = [];
  const unmatched: UnmatchedEdit[] = [];

  for (const [index, edit] of edits.entries()) {
    const r = applyOne(current, edit);
    if (r.ok) {
      current = r.output;
      applied.push({ edit, tier: r.tier, similarity: r.similarity });
    } else {
      unmatched.push({ edit, index, reason: r.reason, best: r.best, runnerUp: r.runnerUp });
    }
  }

  if (unmatched.length > 0) {
    return { ok: false, output: source, applied, unmatched };
  }
  return { ok: true, output: current, applied };
}

export type MultiFilePatchResult =
  | {
      ok: true;
      outputs: Map<string, { before: string; after: string; tiers: MatchTier[] }>;
      tiers: MatchTier[];
    }
  | { ok: false; outputs: Map<string, { before: string; after: string; tiers: MatchTier[] }>; unmatched: UnmatchedEdit[] };

/**
 * Applies edits grouped across multiple files atomically.
 * If any edit in any file fails, returns `{ ok: false, unmatched }`.
 */
export function applyMultiFileEdits(
  sources: ReadonlyMap<string, string>,
  edits: Edit[],
): MultiFilePatchResult {
  const byFile = new Map<string, Edit[]>();
  for (const edit of edits) {
    const list = byFile.get(edit.file) ?? [];
    list.push(edit);
    byFile.set(edit.file, list);
  }

  const outputs = new Map<string, { before: string; after: string; tiers: MatchTier[] }>();
  const allUnmatched: UnmatchedEdit[] = [];
  const allTiers: MatchTier[] = [];

  for (const [file, fileEdits] of byFile) {
    const src = sources.get(file);
    if (src === undefined) {
      for (const [index, edit] of fileEdits.entries()) {
        allUnmatched.push({
          edit,
          index,
          reason: `file "${file}" is not loaded in context`,
          best: null,
          runnerUp: null,
        });
      }
      continue;
    }

    const r = applyEdits(src, fileEdits);
    if (!r.ok) {
      allUnmatched.push(...r.unmatched);
    } else {
      const tiers = r.applied.map((a) => a.tier);
      allTiers.push(...tiers);
      outputs.set(file, { before: src, after: r.output, tiers });
    }
  }

  if (allUnmatched.length > 0) {
    return { ok: false, outputs: new Map(), unmatched: allUnmatched };
  }
  return { ok: true, outputs, tiers: allTiers };
}

export function applyOne(source: string, edit: Edit): OneResult {
  const fail = (reason: string, best: number | null = null, runnerUp: number | null = null): OneResult => ({
    ok: false,
    reason,
    best,
    runnerUp,
  });

  if (edit.search.length === 0 || edit.search.trim().length === 0) {
    return fail('search block is empty');
  }

  const eol = detectEol(source);
  const replacement = toEol(edit.replace, eol);

  // --- Tier 1: exact ---------------------------------------------------------
  const exact = occurrences(source, edit.search);
  if (exact.length === 1) {
    const at = exact[0]!;
    return {
      ok: true,
      output: source.slice(0, at) + replacement + source.slice(at + edit.search.length),
      tier: 1,
      similarity: 1,
    };
  }
  if (exact.length > 1) {
    return fail(`ambiguous: the search text appears ${exact.length} times`);
  }

  // --- Tier 2a: line endings + trailing whitespace ----------------------------
  const t2a = normalizedMatch(source, edit.search, false);
  if (t2a.kind === 'ambiguous') return fail(`ambiguous after normalization: appears ${t2a.count} times`);
  if (t2a.kind === 'match') {
    return {
      ok: true,
      output: source.slice(0, t2a.start) + replacement + source.slice(t2a.end),
      tier: 2,
      similarity: 1,
    };
  }

  // --- Tier 2b: + leading indentation ----------------------------------------
  const t2b = normalizedMatch(source, edit.search, true);
  if (t2b.kind === 'ambiguous') return fail(`ambiguous ignoring indentation: appears ${t2b.count} times`);
  if (t2b.kind === 'match') {
    const reindented = reindentForTier2b(source, t2b.start, t2b.end, edit.search, replacement, eol);
    return {
      ok: true,
      output: source.slice(0, t2b.start) + reindented + source.slice(t2b.end),
      tier: 2,
      similarity: 1,
    };
  }

  // --- Tier 3: fuzzy -----------------------------------------------------------
  const searchLines = splitLines(edit.search);
  while (searchLines.length > 0 && searchLines[searchLines.length - 1]!.trim() === '') searchLines.pop();
  const nonBlank = searchLines.filter((l) => l.trim() !== '').length;

  if (nonBlank < FUZZY_MIN_LINES) {
    return fail('not found (single-line search blocks must match exactly)');
  }
  if (edit.search.length > FUZZY_MAX_CHARS) {
    return fail('not found (search block too large for fuzzy matching)');
  }

  const fuzzy = bestWindow(source, searchLines);
  if (!fuzzy) return fail('not found (file is shorter than the search block)');

  if (!shouldAcceptFuzzy(fuzzy.best, fuzzy.runnerUp)) {
    return fail(
      `not found (closest region ${fuzzy.best.toFixed(2)} similar` +
        `${fuzzy.runnerUp !== null ? `, next closest ${fuzzy.runnerUp.toFixed(2)}` : ''})`,
      fuzzy.best,
      fuzzy.runnerUp,
    );
  }

  const lines = lineSpans(source);
  const first = lines[fuzzy.index]!;
  const last = lines[fuzzy.index + searchLines.length - 1]!;
  const windowLines = lines.slice(fuzzy.index, fuzzy.index + searchLines.length).map((l) => l.text);

  const fileBase = minIndent(windowLines);
  const searchBase = minIndent(searchLines);
  const replLines = splitLines(replacement);
  if (replLines.length > 1 && replLines[replLines.length - 1] === '') replLines.pop();
  const rebased = replLines.map((l) => rebase(l, searchBase, fileBase));

  return {
    ok: true,
    output: source.slice(0, first.start) + rebased.join(eol) + source.slice(last.end),
    tier: 3,
    similarity: fuzzy.best,
  };
}

/** Human-readable failure summary used as retry feedback to the model. */
export function describeUnmatched(unmatched: UnmatchedEdit[]): string {
  return unmatched
    .map(
      (u) =>
        `edit ${u.index + 1}: ${u.reason}\n<search>\n${u.edit.search}\n</search>`,
    )
    .join('\n\n');
}
