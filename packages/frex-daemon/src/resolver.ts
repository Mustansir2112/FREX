/**
 * Anchor -> exact source range. docs/02-LLD.md §4.
 *
 * Fail-closed anchor resolution:
 *  - Tier 1: exact line + col + tag + id (or synthetic/initial position when unshifted)
 *  - Tier 2: exact stable id + tag after line drift (verified against fp if provided)
 *  - Tier 3: unique structural fingerprint (`fp`) match when ordinal shifted due to
 *            an insertion/deletion above. NEVER guesses nearest line-distance when
 *            identity is missing or ambiguous (returns null so caller requests reselection).
 */
import { collectJsxElements, type JsxElementInfo } from 'frex-plugin';
import type { Anchor, SourceRange } from 'frex-shared';

export type ResolveTier = 1 | 2 | 3;
export type ResolveMethod = 'position-id' | 'id' | 'fingerprint';
export type ResolveConfidence = 'exact' | 'high' | 'medium';

export type ResolveResult = {
  range: SourceRange;
  /** Which tier matched. */
  tier: ResolveTier;
  method: ResolveMethod;
  confidence: ResolveConfidence;
  /** Fingerprint of the resolved JSX element for downstream verification. */
  fp: string;
  /** True when the resolved element is not at the anchor's recorded position. */
  drifted: boolean;
};

export function resolve(code: string, rel: string, anchor: Anchor): ResolveResult | null {
  const elements = collectJsxElements(code, rel);
  if (!elements || elements.length === 0) return null;

  // TIER 1 — exact position AND matching id + tag.
  // Checking id alongside position prevents matching a different same-tag element
  // that took over the old line/col after an insertion or replacement.
  const exactHit = elements.find(
    (e) =>
      e.line === anchor.line &&
      e.col === anchor.col &&
      e.tag === anchor.tag &&
      (e.id === anchor.id || (!anchor.fp && anchor.id === 'ignored')),
  );
  if (exactHit && (!anchor.fp || exactHit.fp === anchor.fp)) {
    return {
      range: toRange(code, rel, exactHit),
      tier: 1,
      method: 'position-id',
      confidence: 'exact',
      fp: exactHit.fp,
      drifted: false,
    };
  }

  // TIER 2 — stable id + tag (survives line drift above the target without ordinal changes).
  const idHits = elements.filter((e) => e.id === anchor.id && e.tag === anchor.tag);
  if (idHits.length === 1) {
    const hit = idHits[0]!;
    // If we captured a structural fingerprint when the session opened, reject
    // when an external edit altered that element's shape at the same ordinal.
    if (anchor.fp && hit.fp !== anchor.fp) {
      // Fall through to Tier 3 structural fingerprint search in case an external edit
      // shifted ordinals and left our real element intact under a new ordinal.
    } else {
      return {
        range: toRange(code, rel, hit),
        tier: 2,
        method: 'id',
        confidence: 'high',
        fp: hit.fp,
        drifted: hit.line !== anchor.line || hit.col !== anchor.col,
      };
    }
  }

  // TIER 3 — unique structural fingerprint match (fail-closed: 0 or >=2 matches returns null).
  if (anchor.fp) {
    const fpHits = elements.filter((e) => e.tag === anchor.tag && e.fp === anchor.fp);
    if (fpHits.length === 1) {
      const hit = fpHits[0]!;
      return {
        range: toRange(code, rel, hit),
        tier: 3,
        method: 'fingerprint',
        confidence: 'medium',
        fp: hit.fp,
        drifted: hit.line !== anchor.line || hit.col !== anchor.col,
      };
    }
  }

  // Never guess by line proximity when identity is gone or ambiguous.
  return null;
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
 */
export function reanchor(code: string, rel: string, anchor: Anchor): Anchor | null {
  const res = resolve(code, rel, anchor);
  if (!res) {
    // Fallback check when an earlier FREX patch legitimately altered the element's
    // own attributes (changing fp) without changing its stable id:
    if (anchor.fp) {
      const elements = collectJsxElements(code, rel);
      const byId = elements?.find((e) => e.id === anchor.id && e.tag === anchor.tag);
      if (byId) {
        return { id: byId.id, file: rel, line: byId.line, col: byId.col, tag: byId.tag, fp: byId.fp };
      }
    }
    return null;
  }
  const elements = collectJsxElements(code, rel);
  const hit = elements?.find(
    (e) => e.line === res.range.startLine && e.col === res.range.startCol && e.tag === anchor.tag,
  );
  if (!hit) return null;
  return { id: hit.id, file: rel, line: hit.line, col: hit.col, tag: hit.tag, fp: hit.fp };
}
