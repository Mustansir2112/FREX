/**
 * Single source of truth for "which JSX elements are in this file, and what is
 * each one's stable anchor id".
 *
 * Both sides of FREX must agree on this exactly:
 *   - the Vite plugin uses it to inject data-frex-id into the DOM
 *   - the daemon's resolver (Phase 4) uses it to map an id back to source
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

/** Normalize an absolute path to a repo-relative posix path. */
export function toRelPosix(root: string, abs: string): string {
  const resRoot = path.resolve(root);
  const resAbs = path.resolve(abs);
  const rel = path.relative(resRoot, resAbs);
  return rel.replace(/^[\\/]+/, '').split('\\').join('/');
}

/**
 * Returns elements in document order, or null if the file could not be parsed.
 *
 * We visit JSXOpeningElement rather than JSXElement because the opening element
 * is what carries the name and the attribute splice point, and because every
 * JSXElement has exactly one — so the two orderings are identical and there is
 * no reason to risk them drifting.
 */
export function collectJsxElements(code: string, rel: string): JsxElementInfo[] | null {
  let ast;
  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: true,
    });
  } catch {
    // A syntax error mid-keystroke is normal during dev. Bail quietly and let
    // Vite surface the real error; annotating a broken file helps nobody.
    return null;
  }

  const out: JsxElementInfo[] = [];
  const ordinals = new Map<string, number>();

  traverse(ast, {
    JSXOpeningElement(path) {
      const nameNode = path.node.name;
      // Member expressions (<Foo.Bar/>) and namespaced names (<svg:a/>) are
      // skipped in v1 — their ordinal keying needs a naming decision we have
      // not made. They are rare in app code and always have an annotated
      // ancestor, so the picker still finds the right file.
      if (nameNode.type !== 'JSXIdentifier') return;
      if (nameNode.end == null || path.node.loc == null) return;

      const element = path.parent;
      if (element.type !== 'JSXElement') return;
      if (element.start == null || element.end == null || element.loc == null) return;

      const tag = nameNode.name;
      const ordinal = (ordinals.get(tag) ?? 0) + 1;
      ordinals.set(tag, ordinal);

      out.push({
        tag,
        ordinal,
        id: anchorId(rel, tag, ordinal),
        nameEnd: nameNode.end,
        line: path.node.loc.start.line,
        col: path.node.loc.start.column + 1, // babel columns are 0-based
        // The ELEMENT's end, not the opening tag's: the resolver sends the whole
        // element (opening tag through closing tag) to the model as the target.
        endLine: element.loc.end.line,
        endCol: element.loc.end.column + 1,
        start: element.start,
        end: element.end,
        selfClosing: path.node.selfClosing,
      });
    },
  });

  return out;
}
