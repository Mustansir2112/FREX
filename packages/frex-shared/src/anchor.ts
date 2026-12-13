/**
 * Anchor: a durable pointer to a JSX element in source.
 * See docs/01-HLD.md §4 for why this is not just `file:line`.
 *
 * Deliberately DOM-free so the daemon (node, no DOM lib) can import it.
 * DOM reading lives in the extension's lib/anchor.ts.
 */

export const ATTR_ID = 'data-frex-id';
export const ATTR_LOC = 'data-frex-loc';
export const ATTR_TAG = 'data-frex-tag';

export type Anchor = {
  /** Stable hash of file+tag+ordinal. Survives line drift. */
  id: string;
  /** Repo-relative posix path. */
  file: string;
  /** 1-based line of the opening element. A hint, not the identity. */
  line: number;
  /** 1-based column. */
  col: number;
  /** JSX name as written ('div', 'Button') — not the DOM tagName. */
  tag: string;
  /** Structural fingerprint of parent tag + normalized opening element for fail-closed verification. */
  fp?: string;
};

export type Loc = { file: string; line: number; col: number };

/**
 * Parse "src/Modal.tsx:48:13" → { file, line, col }.
 *
 * Anchored from the RIGHT, because a path may legitimately contain a colon
 * (rare on posix, but a drive letter would if we ever relaxed the posix rule).
 * Returns null on anything malformed rather than throwing — this parses
 * attribute text from a page we do not fully control.
 */
export function parseLoc(loc: string): Loc | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(loc);
  if (!m) return null;
  const file = m[1];
  const line = Number(m[2]);
  const col = Number(m[3]);
  if (!file || !Number.isInteger(line) || !Number.isInteger(col)) return null;
  if (line < 1 || col < 1) return null;
  return { file, line, col };
}

export function formatLoc(loc: Loc): string {
  return `${loc.file}:${loc.line}:${loc.col}`;
}

/** Human label for the hover badge: 'Button' or 'div'. */
export function anchorLabel(a: Anchor): string {
  return a.tag;
}

/** Short location for the hover badge: 'Modal.tsx:48' or '(unannotated)'. */
export function anchorHint(a: Anchor): string {
  if (!a.file) return '(unannotated)';
  const base = a.file.split('/').pop() ?? a.file;
  return a.line > 0 ? `${base}:${a.line}` : base;
}
