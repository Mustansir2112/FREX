/**
 * React Fiber owner & call-site inspector.
 *
 * Recovers the component call-site chain even when a shared UI component (like
 * <Button>) does not forward `...props` or `data-frex-*` attributes onto its
 * inner host DOM element. Reads React dev Fiber properties without modifying
 * the DOM tree.
 */
import { ATTR_ID, ATTR_LOC, ATTR_TAG, parseLoc, type Anchor, type CallSiteFrame } from 'frex-shared';

type FiberLike = {
  type?: unknown;
  elementType?: unknown;
  return?: FiberLike | null;
  _debugOwner?: FiberLike | null;
  _debugSource?: { fileName?: string; lineNumber?: number; columnNumber?: number } | null;
  memoizedProps?: Record<string, unknown> | null;
  pendingProps?: Record<string, unknown> | null;
};

/** Locate the React Fiber attached to a DOM node, if any. */
export function getReactFiber(el: Element | null | undefined): FiberLike | null {
  if (!el) return null;
  const keys = Object.keys(el);
  const fiberKey = keys.find(
    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
  );
  if (!fiberKey) return null;
  const fiber = (el as unknown as Record<string, unknown>)[fiberKey];
  return typeof fiber === 'object' && fiber !== null ? (fiber as FiberLike) : null;
}

function componentNameOf(fiber: FiberLike): string | null {
  const t = fiber.type ?? fiber.elementType;
  if (typeof t === 'function') {
    const fn = t as { displayName?: string; name?: string };
    return fn.displayName || fn.name || 'Anonymous';
  }
  if (typeof t === 'object' && t !== null) {
    const obj = t as {
      displayName?: string;
      render?: { displayName?: string; name?: string };
      type?: { displayName?: string; name?: string };
    };
    return (
      obj.displayName ||
      obj.render?.displayName ||
      obj.render?.name ||
      obj.type?.displayName ||
      obj.type?.name ||
      null
    );
  }
  return null;
}

function anchorFromProps(props: Record<string, unknown> | null | undefined): Anchor | null {
  if (!props) return null;
  const id = props[ATTR_ID];
  const loc = props[ATTR_LOC];
  if (typeof id !== 'string' || typeof loc !== 'string') return null;
  const parsed = parseLoc(loc);
  if (!parsed) return null;
  const tag = typeof props[ATTR_TAG] === 'string' && props[ATTR_TAG] ? (props[ATTR_TAG] as string) : 'unknown';
  return {
    id,
    file: parsed.file,
    line: parsed.line,
    col: parsed.col,
    tag,
  };
}

/**
 * Walk upward from the clicked DOM node through React Fiber parents to recover
 * composite component call sites (nearest component first, bounded).
 */
export function readCallSiteChain(el: Element | null | undefined, max = 10): CallSiteFrame[] {
  const start = getReactFiber(el);
  if (!start) return [];

  const out: CallSiteFrame[] = [];
  const seen = new Set<string>();
  let cur: FiberLike | null | undefined = start.return;
  let steps = 0;

  while (cur && out.length < max && steps < 60) {
    steps++;
    const name = componentNameOf(cur);
    if (name) {
      const props = cur.memoizedProps ?? cur.pendingProps;
      const anchor = anchorFromProps(props);
      const dbg = cur._debugSource;
      const file = anchor?.file || (dbg?.fileName ? normalizeDebugFile(dbg.fileName) : undefined);
      const line = anchor?.line || dbg?.lineNumber;
      const col = anchor?.col || dbg?.columnNumber;
      const dedupeKey = `${name}:${file ?? ''}:${line ?? ''}:${col ?? ''}`;

      if (!seen.has(dedupeKey) && (anchor || file || name !== 'Anonymous')) {
        seen.add(dedupeKey);
        out.push({
          anchor,
          componentName: name,
          ...(file ? { file } : {}),
          ...(typeof line === 'number' ? { line } : {}),
          ...(typeof col === 'number' ? { col } : {}),
        });
      }
    }
    cur = cur.return;
  }

  return out;
}

function normalizeDebugFile(raw: string): string {
  return raw.replace(/\\/g, '/');
}
