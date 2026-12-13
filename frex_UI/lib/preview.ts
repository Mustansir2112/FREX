/**
 * Route A: approximate a cosmetic patch by injecting scoped CSS into the page.
 *
 * Fail-closed instance scoping:
 * When `instanceScoped === true`, FREX MUST target ONLY the selected DOM node
 * via `data-frex-preview-target`. If `instanceKey` is missing or no longer
 * matches a live DOM element, applyPreview refuses to apply CSS rather than
 * silently broadening the style change to every matching `[data-frex-id]` node.
 */
import { ATTR_ID } from 'frex-shared';

const STYLE_ID = 'frex-preview-style';
const PREVIEW_TARGET_ATTR = 'data-frex-preview-target';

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
  /** Called immediately if instanceScoped was requested but target element could not be located. */
  onInstanceMissing?: () => void;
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
  const wantsInstanceScope = Boolean(opts?.instanceScoped);
  const instanceKey = opts?.instanceKey ?? null;

  let markedEl: Element | null = null;

  if (wantsInstanceScope) {
    if (instanceKey) {
      try {
        markedEl = doc.querySelector(instanceKey);
      } catch {
        markedEl = null;
      }
    }
    // Fail-closed: NEVER fall back to global [data-frex-id] when instance isolation was requested.
    if (!markedEl) {
      const existing = doc.getElementById(STYLE_ID);
      if (existing) existing.remove();
      opts?.onInstanceMissing?.();
      return () => {};
    }
    markedEl.setAttribute(PREVIEW_TARGET_ATTR, anchorId);
  }

  const css = scopedCss(anchorId, declarations, wantsInstanceScope);
  if (!css) {
    if (markedEl) markedEl.removeAttribute(PREVIEW_TARGET_ATTR);
    return () => {};
  }

  const el = doc.getElementById(STYLE_ID) ?? doc.createElement('style');
  el.id = STYLE_ID;
  el.textContent = css;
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
  instanceScoped = false,
): () => void {
  if (!ANCHOR_ID_RE.test(anchorId)) return () => {};
  const selector = `[${ATTR_ID}="${anchorId}"]`;
  const present = () => {
    if (instanceScoped) {
      if (!instanceKey) return false;
      try {
        return !!doc.querySelector(instanceKey);
      } catch {
        return false;
      }
    }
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
