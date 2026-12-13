/**
 * Tier-3 acceptance policy: decides whether the best fuzzy window is safe to overwrite.
 */

export const FUZZY_MIN_SIMILARITY = 0.85;
export const FUZZY_MIN_MARGIN = 0.08;

/**
 * Given the best window's similarity and the second-best window's similarity
 * (null when there was only one candidate window), decides whether to accept.
 *
 * Requires both a high absolute score and a clear margin over any runner-up so
 * near-identical repeated blocks are never guessed between.
 */
export function shouldAcceptFuzzy(best: number, runnerUp: number | null): boolean {
  if (best < FUZZY_MIN_SIMILARITY) return false;
  if (runnerUp !== null && best - runnerUp < FUZZY_MIN_MARGIN) return false;
  return true;
}
