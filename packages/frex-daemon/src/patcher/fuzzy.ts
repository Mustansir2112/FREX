/**
 * Tier 3 fuzzy matcher using sliding-window line similarity and Levenshtein distance.
 */
import { lineSpans, splitLines } from './text-utils.js';
import { FUZZY_PREFILTER, type Window } from './types.js';

/**
 * Computes Levenshtein distance between two strings using dynamic programming.
 */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length]!;
}

/** 1 - (Σ per-line edit distance / Σ per-line max length). Indentation-insensitive. */
function windowSimilarity(src: string[], start: number, needle: string[]): number {
  let dist = 0;
  let maxSum = 0;
  for (let k = 0; k < needle.length; k++) {
    const a = src[start + k]!;
    const b = needle[k]!;
    dist += levenshtein(a, b);
    maxSum += Math.max(a.length, b.length);
  }
  return maxSum === 0 ? 1 : 1 - dist / maxSum;
}

export function bestWindow(source: string, searchLines: string[]): Window | null {
  const src = lineSpans(source).map((l) => l.text.trim());
  const needle = searchLines.map((l) => l.trim());
  const n = needle.length;
  if (src.length < n) return null;

  const needleLens = needle.map((l) => l.length);
  let bestIdx = -1;
  let best = -1;
  let runnerUp: number | null = null;
  let windows = 0;

  for (let i = 0; i + n <= src.length; i++) {
    windows++;
    let diffLower = 0;
    let maxSum = 0;
    for (let k = 0; k < n; k++) {
      const a = src[i + k]!.length;
      const b = needleLens[k]!;
      diffLower += Math.abs(a - b);
      maxSum += Math.max(a, b);
    }
    // Levenshtein distance is at least the length difference (free upper bound)
    const upper = maxSum === 0 ? 1 : 1 - diffLower / maxSum;
    const score = upper < FUZZY_PREFILTER ? 0 : windowSimilarity(src, i, needle);

    if (score > best) {
      if (bestIdx !== -1) runnerUp = Math.max(runnerUp ?? 0, best);
      best = score;
      bestIdx = i;
    } else {
      runnerUp = Math.max(runnerUp ?? 0, score);
    }
  }

  return { index: bestIdx, best, runnerUp: windows > 1 ? runnerUp : null };
}

/**
 * The tier-3 scores for a search block, WITHOUT the acceptance decision.
 * Exported so similarity machinery can be tested independently of policy.
 */
export function fuzzyScores(source: string, search: string): Window | null {
  const lines = splitLines(search);
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
  return bestWindow(source, lines);
}
