/**
 * DOM-side anchor reading. The pure data types live in frex-shared; this is the
 * half that needs a DOM, so it stays in the extension.
 *
 * See docs/02-LLD.md §5.2.
 */
import { ATTR_ID, ATTR_LOC, ATTR_TAG, parseLoc, type Anchor } from 'frex-shared';

/** The custom element WXT's createShadowRootUi mounts our UI into. */
export const SHADOW_HOST_TAG = 'frex-agent-root';

const ANCHORED = `[${ATTR_ID}]`;

/**
 * Read an anchor off a single element. Returns null when the element is not
 * annotated or the attributes are malformed.
 *
 * Falls back to the DOM tagName when data-frex-tag is missing, which happens
 * if the page was served by an older plugin build. A slightly wrong tag only
 * degrades the resolver's Tier-3 match; a thrown error would break the picker.
 */
export function readAnchor(el: Element | null | undefined): Anchor | null {
  if (!el) return null;
  const id = el.getAttribute(ATTR_ID);
  const loc = el.getAttribute(ATTR_LOC);
  if (!id || !loc) return null;

  const parsed = parseLoc(loc);
  if (!parsed) return null;

  return {
    id,
    file: parsed.file,
    line: parsed.line,
    col: parsed.col,
    tag: el.getAttribute(ATTR_TAG) || el.tagName.toLowerCase(),
  };
}

/** True when the element belongs to FREX's own UI, which must never be selectable. */
export function isOwnUi(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (el.tagName?.toLowerCase() === SHADOW_HOST_TAG) return true;
  return !!el.closest?.(SHADOW_HOST_TAG);
}

/**
 * The element the picker should actually target for a given hit.
 *
 * Walks UP to the nearest annotated ancestor. This is what makes third-party
 * components work: clicking deep inside a MUI <Button> lands on un-annotated
 * DOM from node_modules, and the nearest annotated ancestor is your own usage
 * site — which is the code you wanted to edit anyway. LLD §3.2.
 */
export function nearestAnchored(el: Element | null | undefined): HTMLElement | null {
  if (!el || isOwnUi(el)) return null;
  return (el as HTMLElement).closest?.<HTMLElement>(ANCHORED) ?? null;
}

/** The next annotated element above this one — powers ArrowUp disambiguation. */
export function parentAnchored(el: Element): HTMLElement | null {
  return el.parentElement?.closest<HTMLElement>(ANCHORED) ?? null;
}

/**
 * Create a synthetic anchor for elements lacking data-frex-* annotations
 * (e.g., when frex-plugin is not yet installed in the target project).
 */
export function syntheticAnchor(el: Element): Anchor {
  const tag = el.tagName.toLowerCase();
  const idAttr = el.id ? `#${el.id}` : '';
  const classAttr =
    typeof el.className === 'string' && el.className.trim()
      ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
      : '';
  return {
    id: `synthetic:${tag}${idAttr}${classAttr}`,
    file: '',
    line: 0,
    col: 0,
    tag,
  };
}

/** Annotated ancestors, nearest first. Bounded so a deep tree cannot stall the UI. */
export function ancestorChain(el: Element, max = 12): Anchor[] {
  const out: Anchor[] = [];
  let cur: HTMLElement | null = parentAnchored(el);
  if (!cur && !readAnchor(el) && el.parentElement && !isOwnUi(el.parentElement)) {
    let p: HTMLElement | null = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement && out.length < max) {
      if (isOwnUi(p)) break;
      out.push(readAnchor(p) ?? syntheticAnchor(p));
      p = p.parentElement;
    }
    return out;
  }
  while (cur && out.length < max) {
    const a = readAnchor(cur);
    if (a) out.push(a);
    cur = parentAnchored(cur);
  }
  return out;
}
