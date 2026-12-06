/**
 * Pure source transform: add data-frex-* attributes to every JSX element.
 *
 * Kept free of any Vite dependency so it can be unit-tested directly.
 * See docs/03-TECH-PRIMER.md §3 for why this splices text instead of
 * printing the AST back out.
 */
import MagicString from 'magic-string';
import { collectJsxElements } from './collect.js';

export type AnnotateResult = { code: string; map: ReturnType<MagicString['generateMap']> };

export function annotate(code: string, rel: string): AnnotateResult | null {
  const elements = collectJsxElements(code, rel);
  if (!elements || elements.length === 0) return null;

  const s = new MagicString(code);

  for (const el of elements) {
    // appendLeft at nameEnd puts our attributes immediately after the tag name,
    // ahead of any author attributes and ahead of a self-closing slash.
    // Splicing the ORIGINAL text this way means everything we do not touch —
    // formatting, comments, quote style — survives byte for byte.
    //
    // data-frex-tag carries the JSX name, which the DOM cannot supply: <Button>
    // renders as <button>, so tagName would give the wrong name for both the
    // resolver's Tier-3 match and the picker's hover label.
    s.appendLeft(
      el.nameEnd,
      ` data-frex-id="${el.id}" data-frex-loc="${rel}:${el.line}:${el.col}" data-frex-tag="${el.tag}"`,
    );
  }

  return {
    code: s.toString(),
    // hires keeps the sourcemap accurate at column granularity, so the dev
    // tools and any stack trace still point at the developer's real source.
    map: s.generateMap({ hires: true }),
  };
}
