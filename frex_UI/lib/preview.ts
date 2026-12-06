/**
 * Route A: approximate a cosmetic patch by injecting scoped CSS into the page.
 *
 * Scoping by data-frex-id rather than by class is what makes this survive a
 * React re-render: the attribute is baked into the source by the Vite plugin,
 * so a re-rendered element still carries it and the rule still matches. The
 * original design swapped className, which the next render silently undid.
 *
 * This is explicitly an approximation. Accepting it writes the model's real
 * edit; see docs/01-HLD.md §7.
 */
import { ATTR_ID } from 'frex-shared';

const STYLE_ID = 'frex-preview-style';

/**
 * Anchor ids are 8 hex characters (sha1 of file:tag:ordinal, truncated). This
 * value is interpolated into a CSS selector, so anything else is rejected
 * outright rather than escaped — no legitimate id ever needs escaping.
 */
const ANCHOR_ID_RE = /^[0-9a-f]{8}$/;

/**
 * Wrap raw declarations in a rule targeting one anchored element.
 *
 * Every declaration is forced with !important because the rule competes with
 * the utility class it is meant to override, and a preview that loses the
 * cascade looks exactly like a model that produced a no-op.
 *
 * ponytail: splits declarations on ';', so a ';' inside url() or a quoted
 * value would split wrongly. Parse properly if real cases show up.
 */
export function scopedCss(anchorId: string, declarations: string): string {
  const decls = declarations
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => (/!\s*important$/i.test(d) ? d : `${d} !important`))
    .join('; ');
  if (!decls || !ANCHOR_ID_RE.test(anchorId)) return '';
  return `[${ATTR_ID}="${anchorId}"] { ${decls}; }`;
}

/** Inject the rule. Returns a cleanup that removes it. */
export function applyPreview(anchorId: string, declarations: string, doc: Document = document): () => void {
  const css = scopedCss(anchorId, declarations);
  if (!css) return () => {};

  const el = doc.getElementById(STYLE_ID) ?? doc.createElement('style');
  el.id = STYLE_ID;
  el.textContent = css;
  // Appended last so that, at equal specificity, document order favours us —
  // belt and braces alongside !important, since Vite injects styles at runtime too.
  doc.head.append(el);

  return () => el.remove();
}

/**
 * Call `onLost` when the previewed element leaves the DOM.
 *
 * That is the case the CSS cannot survive: the rule still exists but matches
 * nothing, so the developer sees an unchanged page with a "preview" pill. The
 * daemon's answer is to escalate to a real write.
 *
 * ponytail: one querySelector per mutation batch. Fine for a dev-server page;
 * add a debounce if a busy app makes it show up in a profile.
 */
export function watchTarget(
  anchorId: string,
  onLost: () => void,
  doc: Document = document,
): () => void {
  if (!ANCHOR_ID_RE.test(anchorId)) return () => {};
  const selector = `[${ATTR_ID}="${anchorId}"]`;
  const present = () => !!doc.querySelector(selector);
  if (!present()) {
    onLost();
    return () => {};
  }

  const observer = new MutationObserver(() => {
    if (present()) return;
    observer.disconnect();
    onLost();
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  return () => observer.disconnect();
}
