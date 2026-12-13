/**
 * Single source of truth for "which JSX elements are in this file, and what is
 * each one's stable anchor id".
 *
 * Both sides of FREX must agree on this exactly:
 *   - the Vite plugin uses it to inject data-frex-id into the DOM
 *   - the daemon's resolver uses it to map an id back to source
 *
 * If those two ever compute ordinals differently, every anchor silently points
 * at the wrong element. One function, imported by both, makes that impossible.
 *
 * See docs/02-LLD.md §3 and §4.
 */
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import crypto from 'node:crypto';
import path from 'node:path';

// @babel/traverse is CJS; under ESM the callable lands on `.default`.
// Bundlers differ on whether they unwrap it, so handle both.
const traverse: typeof _traverse =
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse;

export type JsxElementInfo = {
  /** JSX name as written: 'div', 'Button'. */
  tag: string;
  /** 1-based index of this element among same-tag elements in this file, document order. */
  ordinal: number;
  /** Stable anchor id — survives line drift. */
  id: string;
  /** Structural fingerprint (parent tag + normalized element signature) for ambiguity detection. */
  fp: string;
  /** Enclosing JSX parent tag name, if any. */
  parentTag: string | null;
  /** Byte offset just past the tag name; where the plugin splices attributes. */
  nameEnd: number;
  /** 1-based line of the opening element. */
  line: number;
  /** 1-based column of the opening element. */
  col: number;
  /** 1-based line where the whole element ends (after its closing tag). */
  endLine: number;
  /** 1-based column where the whole element ends. */
  endCol: number;
  /** Byte offset of the whole element, opening tag through closing tag. */
  start: number;
  /** Byte offset of the end of the whole element. */
  end: number;
  /** True when the element is self-closing (<br />). */
  selfClosing: boolean;
};

export function anchorId(rel: string, tag: string, ordinal: number): string {
  return crypto
    .createHash('sha1')
    .update(`${rel}:${tag}:${ordinal}`)
    .digest('hex')
    .slice(0, 8);
}

function elementFingerprint(parentTag: string | null, openingSlice: string, bodyPreview: string): string {
  const normOpen = openingSlice.replace(/\s+/g, ' ').trim();
  const normBody = bodyPreview.replace(/\s+/g, ' ').trim().slice(0, 120);
  return crypto
    .createHash('sha1')
    .update(`${parentTag ?? '#root'}|${normOpen}|${normBody}`)
    .digest('hex')
    .slice(0, 12);
}

/** Normalize an absolute path to a repo-relative posix path. */
export function toRelPosix(root: string, abs: string): string {
  const resRoot = path.resolve(root);
  const resAbs = path.resolve(abs);
  const rel = path.relative(resRoot, resAbs);
  return rel.replace(/^[\\/]+/, '').split('\\').join('/');
}

/**
 * Returns elements in document order, or null if the file could not be parsed cleanly.
 */
export function collectJsxElements(code: string, rel: string): JsxElementInfo[] | null {
  let ast;
  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: false,
    });
  } catch {
    // A syntax error mid-keystroke is normal during dev. Bail quietly and let
    // Vite surface the real error; annotating a broken file helps nobody.
    return null;
  }

  const out: JsxElementInfo[] = [];
  const ordinals = new Map<string, number>();

  traverse(ast, {
    JSXOpeningElement(jsxPath) {
      const nameNode = jsxPath.node.name;
      // Member expressions (<Foo.Bar/>) and namespaced names (<svg:a/>) are
      // skipped — their ordinal keying needs a naming decision we have not made.
      if (nameNode.type !== 'JSXIdentifier') return;
      if (nameNode.end == null || jsxPath.node.loc == null) return;

      const element = jsxPath.parent;
      if (element.type !== 'JSXElement') return;
      if (element.start == null || element.end == null || element.loc == null) return;

      const tag = nameNode.name;
      const ordinal = (ordinals.get(tag) ?? 0) + 1;
      ordinals.set(tag, ordinal);

      // Find nearest enclosing JSXElement tag for structural context
      let parentTag: string | null = null;
      const parentJsx = jsxPath.findParent((p) => p.node !== element && p.isJSXElement());
      if (parentJsx && parentJsx.isJSXElement()) {
        const pn = parentJsx.node.openingElement.name;
        if (pn.type === 'JSXIdentifier') parentTag = pn.name;
      }

      const openStart = jsxPath.node.start ?? element.start;
      const openEnd = jsxPath.node.end ?? element.end;
      const openingSlice = code.slice(openStart, openEnd);
      const bodyPreview = code.slice(openEnd, Math.min(element.end, openEnd + 160));

      out.push({
        tag,
        ordinal,
        id: anchorId(rel, tag, ordinal),
        fp: elementFingerprint(parentTag, openingSlice, bodyPreview),
        parentTag,
        nameEnd: nameNode.end,
        line: jsxPath.node.loc.start.line,
        col: jsxPath.node.loc.start.column + 1, // babel columns are 0-based
        endLine: element.loc.end.line,
        endCol: element.loc.end.column + 1,
        start: element.start,
        end: element.end,
        selfClosing: jsxPath.node.selfClosing,
      });
    },
  });

  return out;
}
