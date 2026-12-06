/**
 * Tier-3 acceptance policy: decides whether the best fuzzy window is safe to overwrite.
 */

/**
 * Given the best window's similarity and the second-best window's similarity
 * (null when there was only one candidate window), decides whether to accept.
 */
export function shouldAcceptFuzzy(best: number, runnerUp: number | null): boolean {
  // TODO(human): decide when a fuzzy match is trustworthy enough to apply.
  void best;
  void runnerUp;
  throw new Error('shouldAcceptFuzzy is not implemented yet');
}
