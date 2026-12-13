/**
 * Route A: approximate a cosmetic patch by injecting scoped CSS into the page.
 *
 * Scoping by data-frex-id rather than by class is what makes this survive a
 * React re-render: the attribute is baked into the source by the Vite plugin,
 * so a re-rendered element still carries it and the rule still matches. The
 * original design swapped className, which the next render silently undid.
 *
 * When editing in instance-scoped mode (e.g. changing one button's color on a
 * single page while <Button> is a global component), a temporary
 * `data-frex-preview-target` attribute is applied ONLY to the target instance so
 * sibling instances on the same page are not visually altered during preview.
 */
import { ATTR_ID } from 'frex-shared';

const STYLE_ID = 'frex-preview-style';
const PREVIEW_TARGET_ATTR = 'data-frex-preview-target';

/**
 * Anchor ids are 8 hex characters (sha1 of file:tag:ordinal, truncated). This
 * value is interpolated into a CSS selector, so anything else is rejected
 * outright rather than escaped — no legitimate id ever needs escaping.
 */
const ANCHOR_ID_RE = /^[0-9a-f]{8}$/;

const UNSAFE_CSS_RE = /[{}@]|\/\*|url\s*\(/i;

function normalizeDeclarations(declarations: string): string {
  if (UNSAFE_CSS_RE.test(declarations)) return '';
  return declarations
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => (/!\s*important$/i.test(d) ? d : `${d} !important`))
    .join('; ');
}

/**
 * Wrap raw declarations in a rule targeting one anchored element (global mode)
 * or one marked instance (instance mode).
 */
export function scopedCss(anchorId: string, declarations: string, instanceScoped = false): string {
  const decls = normalizeDeclarations(declarations);
  if (!decls || !ANCHOR_ID_RE.test(anchorId)) return '';
  if (instanceScoped) {
    return `[${PREVIEW_TARGET_ATTR}="${anchorId}"] { ${decls}; }`;
  }
  return `[${ATTR_ID}="${anchorId}"] { ${decls}; }`;
}

export type PreviewOptions = {
  instanceScoped?: boolean;
  instanceKey?: string | null;
  doc?: Document;
};

/** Inject the rule. Returns a cleanup that removes it (and any instance marker). */
export function applyPreview(
  anchorId: string,
  declarations: string,
  docOrOpts: Document | PreviewOptions = document,
): () => void {
  const isDoc = typeof (docOrOpts as Document).createElement === 'function';
  const opts = isDoc ? null : (docOrOpts as PreviewOptions);
  const doc = isDoc ? (docOrOpts as Document) : (opts?.doc ?? document);
  const instanceScoped = Boolean(opts?.instanceScoped && opts?.instanceKey);
  const instanceKey = opts?.instanceKey ?? null;

  let markedEl: Element | null = null;
  let effectiveInstanceScoped = false;

  if (instanceScoped && instanceKey) {
    try {
      markedEl = doc.querySelector(instanceKey);
      if (markedEl) {
        markedEl.setAttribute(PREVIEW_TARGET_ATTR, anchorId);
        effectiveInstanceScoped = true;
      }
    } catch {
      markedEl = null;
    }
  }

  const css = scopedCss(anchorId, declarations, effectiveInstanceScoped);
  if (!css) {
    if (markedEl) markedEl.removeAttribute(PREVIEW_TARGET_ATTR);
    return () => {};
  }

  const el = doc.getElementById(STYLE_ID) ?? doc.createElement('style');
  el.id = STYLE_ID;
  el.textContent = css;
  // Appended last so that, at equal specificity, document order favours us —
  // belt and braces alongside !important, since Vite injects styles at runtime too.
  doc.head.append(el);

  return () => {
    el.remove();
    if (markedEl) markedEl.removeAttribute(PREVIEW_TARGET_ATTR);
  };
}

/**
 * Call `onLost` when the previewed element leaves the DOM.
 */
export function watchTarget(
  anchorId: string,
  onLost: () => void,
  doc: Document = document,
  instanceKey?: string | null,
): () => void {
  if (!ANCHOR_ID_RE.test(anchorId)) return () => {};
  const selector = `[${ATTR_ID}="${anchorId}"]`;
  const present = () => {
    if (instanceKey) {
      try {
        if (doc.querySelector(instanceKey)) return true;
      } catch {
        // fall through to anchor selector
      }
    }
    return !!doc.querySelector(selector);
  };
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
