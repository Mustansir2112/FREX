/**
 * "Browser reality" capture — what the element actually looks like as rendered,
 * as opposed to what the source claims.
 *
 * This is the leg of the sniffer that most reduces hallucination: source says
 * className="flex", computed says display:block, and that discrepancy is
 * something the model cannot deduce from source alone. See docs/02-LLD.md §5.3.
 */
import type { Rect } from 'frex-shared';

/**
 * Layout-relevant properties only. getComputedStyle exposes ~340; sending all
 * of them is 8-12KB of noise per turn and buries the signal.
 */
export const PROBE_PROPS = [
  'display', 'position', 'flexDirection', 'justifyContent', 'alignItems', 'gap',
  'gridTemplateColumns', 'width', 'height', 'maxWidth', 'minWidth',
  'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor',
  'borderRadius', 'overflow', 'zIndex', 'transform', 'opacity', 'textAlign',
] as const;

export function probeComputed(el: Element, win: Window = window): Record<string, string> {
  const cs = win.getComputedStyle(el);
  const out: Record<string, string> = {};
  for (const prop of PROBE_PROPS) {
    const v = cs.getPropertyValue(toKebab(prop)) || (cs as unknown as Record<string, string>)[prop];
    if (v) out[prop] = String(v);
  }
  return out;
}

function toKebab(s: string): string {
  return s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

export function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/**
 * A shallow structural sketch of the element: tags and classes, no data
 * attributes, truncated. Gives the model the shape of the subtree without
 * pasting the whole rendered DOM into the prompt.
 */
export function domSketch(el: Element, maxDepth = 2, maxLen = 400): string {
  let clone: Element;
  try {
    clone = el.cloneNode(true) as Element;
  } catch {
    return `<${el.tagName.toLowerCase()} />`;
  }
  stripNode(clone, 0, maxDepth);
  const html = clone.outerHTML ?? '';
  return html.length > maxLen ? `${html.slice(0, maxLen)}…` : html;
}

function stripNode(node: Element, depth: number, maxDepth: number): void {
  // Keep class (it is the styling signal the model needs); drop everything
  // else, including our own data-frex-* noise.
  for (const attr of Array.from(node.attributes ?? [])) {
    if (attr.name !== 'class') node.removeAttribute(attr.name);
  }
  if (depth >= maxDepth) {
    node.innerHTML = node.children.length > 0 ? '…' : (node.textContent ?? '').slice(0, 40);
    return;
  }
  for (const child of Array.from(node.children)) {
    stripNode(child, depth + 1, maxDepth);
  }
}
