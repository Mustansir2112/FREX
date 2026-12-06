/**
 * AST extraction and structural comparison between pre- and post-patch files.
 *
 * Traverses Babel ASTs to detect changes in imports, hooks, element trees,
 * identifiers, attributes, and text nodes.
 */
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import type { DiffFacts } from './types.js';

// CJS-under-ESM interop helper for @babel/traverse
const traverse: typeof _traverse =
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse;

/**
 * One file's structure, reduced to comparable values.
 *
 * Everything except attrs and idents collapses to a single joined string:
 * the only question asked of them is "identical or not", and a string compare
 * answers it without a per-element walk.
 */
type AstSummary = {
  imports: string;
  hooks: string;
  tags: string;
  texts: string;
  /** `<element index>:<attribute name>` -> the value's source text. */
  attrs: Map<string, string>;
  idents: Set<string>;
};

/**
 * Summarizes the structural elements of a JavaScript/TypeScript/JSX file.
 */
function summarize(code: string): AstSummary | null {
  let ast;
  try {
    ast = parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'], errorRecovery: true });
  } catch {
    return null;
  }

  const imports: string[] = [];
  const hooks: string[] = [];
  const tags: string[] = [];
  const texts: string[] = [];
  const attrs = new Map<string, string>();
  const idents = new Set<string>();
  let index = 0;

  traverse(ast, {
    ImportDeclaration(path) {
      const names = path.node.specifiers.map((s) => s.local.name).sort().join(',');
      imports.push(`${path.node.source.value}:${names}`);
    },
    CallExpression(path) {
      const callee = path.node.callee;
      const name =
        callee.type === 'Identifier'
          ? callee.name
          : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
            ? callee.property.name
            : null;
      // The React convention IS the detection: anything use-prefixed is a hook,
      // including custom ones the daemon has never heard of.
      if (name && /^use[A-Z]/.test(name)) hooks.push(name);
    },
    Identifier(path) {
      idents.add(path.node.name);
    },
    JSXText(path) {
      const t = path.node.value.trim();
      if (t) texts.push(t);
    },
    JSXOpeningElement(path) {
      const nameNode = path.node.name;
      if (nameNode.type !== 'JSXIdentifier') return;
      const i = index++;
      tags.push(nameNode.name);
      for (const attr of path.node.attributes) {
        if (attr.type !== 'JSXAttribute' || attr.name.type !== 'JSXIdentifier') continue;
        const v = attr.value;
        attrs.set(
          `${i}:${attr.name.name}`,
          v && v.start != null && v.end != null ? code.slice(v.start, v.end) : '',
        );
      }
    },
  });

  return {
    // Sorted: reordering imports or hoisting a hook is not a behaviour change,
    // and flagging it would push a pure restyle onto the slow route.
    imports: imports.sort().join('|'),
    hooks: hooks.sort().join('|'),
    tags: tags.join('|'),
    texts: texts.join('|'),
    attrs,
    idents,
  };
}

/**
 * Extracts facts about what changed between the file before a patch and after it.
 *
 * Deliberately biased toward reporting change: every fact here can only push
 * toward Route B, and Route B is always correct — just slower.
 */
export function diffFacts(
  before: string,
  after: string,
  modelSaid: 'cosmetic' | 'structural',
): DiffFacts {
  const a = summarize(before);
  const b = summarize(after);

  // Unparseable on either side means no facts at all, not "no changes".
  if (!a || !b) {
    return {
      importsChanged: true,
      hooksChanged: true,
      treeShapeChanged: true,
      newIdentifiers: [],
      attrsChanged: [],
      textChanged: true,
      modelSaid,
    };
  }

  const treeShapeChanged = a.tags !== b.tags;
  const attrsChanged = new Set<string>();

  // Element indices only line up while the tree is identical; comparing
  // `3:className` across a tree that gained an element compares two unrelated
  // elements. treeShapeChanged already forces Route B, so skip the work.
  if (!treeShapeChanged) {
    for (const key of new Set([...a.attrs.keys(), ...b.attrs.keys()])) {
      if (a.attrs.get(key) !== b.attrs.get(key)) {
        attrsChanged.add(key.slice(key.indexOf(':') + 1));
      }
    }
  }

  return {
    importsChanged: a.imports !== b.imports,
    hooksChanged: a.hooks !== b.hooks,
    treeShapeChanged,
    newIdentifiers: [...b.idents].filter((n) => !a.idents.has(n)),
    attrsChanged: [...attrsChanged],
    textChanged: a.texts !== b.texts,
    modelSaid,
  };
}
