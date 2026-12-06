/**
 * Tier 1 exact substring matcher.
 *
 * Scans for exact occurrences of the search block in the source text.
 * Rule: Ambiguity is failure — multiple occurrences must never pick the first match.
 */

export function occurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return out;
    out.push(at);
    from = at + 1; // overlapping occurrences still count as ambiguity
  }
}
