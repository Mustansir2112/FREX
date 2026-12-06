/**
 * Anchor -> exact source range. docs/02-LLD.md §4.
 *
 * Imports collectJsxElements from frex-plugin deliberately. That function is
 * the single source of truth for ordinals and anchor ids; if the daemon
 * reimplemented the traversal, the plugin could call a node `div#3` while the
 * daemon called it `div#4` and every anchor would silently target the wrong
 * element. One function, two consumers.
 */
import { collectJsxElements, type JsxElementInfo } from 'frex-plugin';
import type { Anchor, SourceRange } from 'frex-shared';

export type ResolveTier = 1 | 2 | 3;

export type ResolveResult = {
  range: SourceRange;
  /** Which tier matched. Log this — a rising tier-3 rate means anchors are drifting. */
  tier: ResolveTier;
  /** True when the resolved element is not at the anchor's recorded position. */
  drifted: boolean;
};

export function resolve(code: string, rel: string, anchor: Anchor): ResolveResult | null {
  const elements = collectJsxElements(code, rel);
  if (!elements || elements.length === 0) return null;

  // TIER 1 — exact position. Correct whenever the file has not changed since
  // the DOM was rendered, which is the common case for a first turn.
  let hit = elements.find(
    (e) => e.line === anchor.line && e.col === anchor.col && e.tag === anchor.tag,
  );
  let tier: ResolveTier = 1;

  // TIER 2 — the stable id. Survives line drift from an earlier accepted patch,
  // which is the common case for every turn after the first.
  if (!hit) {
    hit = elements.find((e) => e.id === anchor.id);
    tier = 2;
  }

  // TIER 3 — nearest element of the same tag by line distance. Last resort when
  // the file was edited externally between render and prompt.
  if (!hit) {
    const sameTag = elements.filter((e) => e.tag === anchor.tag);
    if (sameTag.length > 0) {
      hit = sameTag.reduce((best, e) =>
        Math.abs(e.line - anchor.line) < Math.abs(best.line - anchor.line) ? e : best,
      );
      tier = 3;
    }
  }

  if (!hit) return null;

  return {
    range: toRange(code, rel, hit),
    tier,
    drifted: hit.line !== anchor.line || hit.col !== anchor.col,
  };
}

function toRange(code: string, rel: string, el: JsxElementInfo): SourceRange {
  return {
    file: rel,
    startLine: el.line,
    startCol: el.col,
    endLine: el.endLine,
    endCol: el.endCol,
    text: code.slice(el.start, el.end),
  };
}

/**
 * Re-derive an anchor from the resolved element.
 *
 * After a patch shifts lines, the browser still holds the stale line/col. This
 * hands back a corrected anchor so the next turn starts at tier 1 instead of
 * degrading to tier 2 or 3 forever.
 */
export function reanchor(code: string, rel: string, anchor: Anchor): Anchor | null {
  const elements = collectJsxElements(code, rel);
  if (!elements) return null;
  const hit = elements.find((e) => e.id === anchor.id);
  if (!hit) return null;
  return { id: hit.id, file: rel, line: hit.line, col: hit.col, tag: hit.tag };
}
