/**
 * Tier 2 normalized matcher.
 *
 * Tier 2a: CRLF/LF and trailing whitespace ignored.
 * Tier 2b: Leading whitespace ignored as well; replacement is re-indented.
 */
import { occurrences } from './exact.js';
import { minIndent, rebase, splitLines } from './text-utils.js';
import type { NormMatch } from './types.js';

/**
 * Normalizes text while recording, for every kept character, its offset in the
 * original. This allows matches found in normalized space to be spliced
 * back into the untouched original bytes.
 */
export function normalizeWithMap(
  text: string,
  stripLeading: boolean,
): { norm: string; map: number[] } {
  const out: string[] = [];
  const map: number[] = [];
  let i = 0;
  for (;;) {
    const nl = text.indexOf('\n', i);
    const lineEnd = nl === -1 ? text.length : nl;
    let contentEnd = lineEnd;
    if (contentEnd > i && text[contentEnd - 1] === '\r') contentEnd--;

    let e = contentEnd;
    while (e > i && (text[e - 1] === ' ' || text[e - 1] === '\t')) e--;
    let s = i;
    if (stripLeading) while (s < e && (text[s] === ' ' || text[s] === '\t')) s++;

    for (let k = s; k < e; k++) {
      out.push(text[k]!);
      map.push(k);
    }
    if (nl === -1) break;
    out.push('\n');
    map.push(nl);
    i = nl + 1;
  }
  return { norm: out.join(''), map };
}

export function normalizedMatch(
  source: string,
  search: string,
  stripLeading: boolean,
): NormMatch {
  const src = normalizeWithMap(source, stripLeading);
  const needle = normalizeWithMap(search, stripLeading).norm;
  if (needle.length === 0) return { kind: 'none' };

  const hits = occurrences(src.norm, needle);
  if (hits.length === 0) return { kind: 'none' };
  if (hits.length > 1) return { kind: 'ambiguous', count: hits.length };

  const normStart = hits[0]!;
  const normEnd = normStart + needle.length;
  return { kind: 'match', start: src.map[normStart]!, end: src.map[normEnd - 1]! + 1 };
}

/**
 * Re-indents replacement lines when Tier 2b matched while ignoring indentation.
 */
export function reindentForTier2b(
  source: string,
  start: number,
  end: number,
  search: string,
  replacement: string,
  eol: string,
): string {
  const replLines = splitLines(replacement);
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  const atIndent = /^[ \t]*$/.test(source.slice(lineStart, start));

  const matchedLines = splitLines(source.slice(start, end));
  const searchLines = splitLines(search);
  const fileBase = minIndent(matchedLines.slice(1));
  const searchBase = minIndent(searchLines.slice(1));

  const out = replLines.map((line, idx) => {
    if (idx === 0) return atIndent ? line.trimStart() : line;
    return rebase(line, searchBase, fileBase);
  });
  return out.join(eol);
}
