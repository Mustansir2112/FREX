/**
 * AST extraction and structural comparison between pre- and post-patch files.
 *
 * Traverses Babel ASTs and token streams to detect changes in imports, hooks,
 * element trees, spreads, expressions, attributes, and text nodes.
 */
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import { COSMETIC_ATTRS, type DiffFacts } from './types.js';

const traverse: typeof _traverse =
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse;

type AstSummary = {
  imports: string;
  hooks: string;
  tags: string;
  texts: string;
  /** `<element index>:<attribute name>` -> source text (plus spread presence). */
  attrs: Map<string, string>;
  idents: Set<string>;
  /** Normalized stream of non-cosmetic tokens (ignoring static cosmetic attr spans & comments). */
  nonCosmeticTokens: string;
};

type Span = { start: number; end: number };

function jsxNameToString(node: any): string {
  if (!node) return '?';
  if (node.type === 'JSXIdentifier') return node.name;
  if (node.type === 'JSXMemberExpression') {
    return `${jsxNameToString(node.object)}.${jsxNameToString(node.property)}`;
  }
  if (node.type === 'JSXNamespacedName') {
    return `${jsxNameToString(node.namespace)}:${jsxNameToString(node.name)}`;
  }
  return '?';
}

function isStaticStyleObject(expr: any): boolean {
  if (!expr || expr.type !== 'ObjectExpression') return false;
  return expr.properties.every((prop: any) => {
    if (prop.type !== 'ObjectProperty' || prop.computed) return false;
    const v = prop.value;
    return (
      v.type === 'StringLiteral' ||
      v.type === 'NumericLiteral' ||
      v.type === 'BooleanLiteral'
    );
  });
}

function isStaticCosmeticValue(name: string, valueNode: any): boolean {
  if (!valueNode) return false;
  if (name === 'className' || name === 'class') {
    return valueNode.type === 'StringLiteral';
  }
  if (name === 'style') {
    return (
      valueNode.type === 'JSXExpressionContainer' &&
      isStaticStyleObject(valueNode.expression)
    );
  }
  return false;
}

function insideSpans(pos: number, spans: Span[]): boolean {
  for (const s of spans) {
    if (pos >= s.start && pos < s.end) return true;
  }
  return false;
}

/**
 * Summarizes the structural elements and non-cosmetic tokens of a JS/TS/JSX file.
 */
function summarize(code: string): AstSummary | null {
  let ast;
  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      tokens: true,
      errorRecovery: false,
    });
  } catch {
    return null;
  }

  const imports: string[] = [];
  const hooks: string[] = [];
  const tags: string[] = [];
  const texts: string[] = [];
  const attrs = new Map<string, string>();
  const idents = new Set<string>();
  const maskedCosmeticSpans: Span[] = [];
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
      if (name && /^use[A-Z]/.test(name) && path.node.start != null && path.node.end != null) {
        hooks.push(`${name}:${code.slice(path.node.start, path.node.end).replace(/\s+/g, ' ')}`);
      }
    },
    Identifier(path) {
      idents.add(path.node.name);
    },
    JSXText(path) {
      const t = path.node.value.trim();
      if (t) texts.push(t);
    },
    JSXOpeningFragment() {
      index++;
      tags.push('<>');
    },
    JSXOpeningElement(path) {
      const i = index++;
      tags.push(jsxNameToString(path.node.name));
      for (const attr of path.node.attributes) {
        if (attr.type === 'JSXSpreadAttribute') {
          const expr = attr.argument.start != null && attr.argument.end != null
            ? code.slice(attr.argument.start, attr.argument.end)
            : '...';
          attrs.set(`${i}:...spread`, expr);
          continue;
        }
        if (attr.type !== 'JSXAttribute' || attr.name.type !== 'JSXIdentifier') continue;
        const attrName = attr.name.name;
        const v = attr.value;
        attrs.set(
          `${i}:${attrName}`,
          v && v.start != null && v.end != null ? code.slice(v.start, v.end) : '',
        );

        // Only static className="..." / style={{ literal }} attributes are masked
        // out of the non-cosmetic token stream. Dynamic expressions like
        // className={flag ? 'a' : 'b'} remain in the token stream so logic edits trigger Route B.
        if (
          COSMETIC_ATTRS.has(attrName) &&
          isStaticCosmeticValue(attrName, v) &&
          attr.start != null &&
          attr.end != null
        ) {
          maskedCosmeticSpans.push({ start: attr.start, end: attr.end });
        }
      }
    },
  });

  const tokenParts: string[] = [];
  const rawTokens = Array.isArray((ast as any).tokens) ? ((ast as any).tokens as any[]) : [];
  for (const tok of rawTokens) {
    if (!tok || tok.type?.label === 'eof') continue;
    if (tok.type === 'CommentBlock' || tok.type === 'CommentLine') continue;
    if (typeof tok.start === 'number' && insideSpans(tok.start, maskedCosmeticSpans)) continue;
    const label = tok.type?.label ?? String(tok.type ?? '');
    const val = tok.value !== undefined ? String(tok.value) : '';
    tokenParts.push(`${label}:${val}`);
  }

  return {
    imports: imports.sort().join('|'),
    hooks: hooks.sort().join('|'),
    tags: tags.join('|'),
    texts: texts.join('|'),
    attrs,
    idents,
    nonCosmeticTokens: tokenParts.join('\u0001'),
  };
}

/**
 * Extracts facts about what changed between the file before a patch and after it.
 */
export function diffFacts(
  before: string,
  after: string,
  modelSaid: 'cosmetic' | 'structural',
): DiffFacts {
  const a = summarize(before);
  const b = summarize(after);

  if (!a || !b) {
    return {
      importsChanged: true,
      hooksChanged: true,
      treeShapeChanged: true,
      newIdentifiers: [],
      attrsChanged: [],
      textChanged: true,
      logicOrStructureChanged: true,
      modelSaid,
    };
  }

  const treeShapeChanged = a.tags !== b.tags;
  const attrsChanged = new Set<string>();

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
    logicOrStructureChanged: a.nonCosmeticTokens !== b.nonCosmeticTokens,
    modelSaid,
  };
}
