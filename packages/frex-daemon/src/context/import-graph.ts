/**
 * Safe AST-based relative import tracer and component definition locator.
 * Operates strictly within the project root via jail().
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import { isInsideJail, jail } from '../fsjail.js';
import type { RelatedFileRole } from 'frex-shared';
import {
  MAX_CONTEXT_CHARS,
  MAX_CONTEXT_FILES,
  MAX_IMPORT_DEPTH,
  type ContextFile,
} from './types.js';

const traverse: typeof _traverse =
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse;

const PROBE_EXTENSIONS = [
  '',
  '.tsx',
  '.ts',
  '.jsx',
  '.js',
  '/index.tsx',
  '/index.ts',
  '/index.jsx',
  '/index.js',
  '.css',
  '.module.css',
  '.scss',
  '.module.scss',
];

export type ImportBinding = {
  specifier: string;
  importedNames: string[];
  isReExport?: boolean;
};

/** Extract static import/re-export specifiers and local/imported names using Babel. */
export function extractImports(source: string): ImportBinding[] {
  let ast;
  try {
    ast = parse(source, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: true,
    });
  } catch {
    return [];
  }

  const out: ImportBinding[] = [];
  traverse(ast, {
    ImportDeclaration(p) {
      const spec = p.node.source.value;
      const names: string[] = [];
      for (const s of p.node.specifiers) {
        if (s.type === 'ImportDefaultSpecifier' || s.type === 'ImportNamespaceSpecifier') {
          names.push(s.local.name);
        } else if (s.type === 'ImportSpecifier') {
          const impName = s.imported.type === 'Identifier' ? s.imported.name : s.imported.value;
          names.push(impName, s.local.name);
        }
      }
      out.push({ specifier: spec, importedNames: names });
    },
    ExportNamedDeclaration(p) {
      if (!p.node.source) return;
      const names = p.node.specifiers.map((s) =>
        s.exported.type === 'Identifier' ? s.exported.name : s.exported.value,
      );
      out.push({ specifier: p.node.source.value, importedNames: names, isReExport: true });
    },
    ExportAllDeclaration(p) {
      out.push({ specifier: p.node.source.value, importedNames: ['*'], isReExport: true });
    },
  });

  return out;
}

/**
 * Resolve a relative or `@/` alias module specifier from `fromRel` into a
 * repo-relative posix path inside `root`, or null if unresolved / outside jail.
 */
export function resolveModulePath(root: string, fromRel: string, spec: string): string | null {
  let baseRelDir: string;
  let targetSpec = spec;

  if (spec.startsWith('./') || spec.startsWith('../')) {
    baseRelDir = path.posix.dirname(fromRel);
  } else if (spec.startsWith('@/')) {
    baseRelDir = 'src';
    targetSpec = './' + spec.slice(2);
  } else {
    return null;
  }

  const joined = path.posix.normalize(
    baseRelDir === '.' ? targetSpec : path.posix.join(baseRelDir, targetSpec),
  );

  // Build candidate list; also handle TypeScript `.js` import pointing to `.ts`/`.tsx`
  const candidates = new Set<string>();
  for (const ext of PROBE_EXTENSIONS) {
    candidates.add(`${joined}${ext}`);
  }
  if (/\.(m?jsx?)$/.test(joined)) {
    const stem = joined.replace(/\.(m?jsx?)$/, '');
    for (const ext of ['.tsx', '.ts', '.jsx', '.js']) {
      candidates.add(`${stem}${ext}`);
    }
  }

  for (const cand of candidates) {
    if (!isInsideJail(root, cand)) continue;
    try {
      const abs = jail(root, cand);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        return cand.replace(/^\.\//, '');
      }
    } catch {
      // continue probing
    }
  }
  return null;
}

/** Normalize a possibly-absolute path into a jailed repo-relative posix path, or null. */
export function normalizeToRel(root: string, rawPath: string | undefined): string | null {
  if (!rawPath) return null;
  const realRoot = fs.realpathSync(root).replace(/\\/g, '/');
  const normRaw = rawPath.replace(/\\/g, '/');
  let rel = normRaw;
  if (normRaw.toLowerCase().startsWith(realRoot.toLowerCase() + '/')) {
    rel = normRaw.slice(realRoot.length + 1);
  }
  if (!isInsideJail(root, rel)) return null;
  try {
    const abs = jail(root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    return rel;
  } catch {
    return null;
  }
}

/**
 * Find the module file that defines an uppercase JSX tag (e.g. `<Button>`),
 * following single-hop barrel `index.ts` re-exports if necessary.
 */
export function resolveComponentDefinition(
  root: string,
  fromRel: string,
  componentTag: string,
): string | null {
  if (!componentTag || !/^[A-Z]/.test(componentTag)) return null;
  if (!isInsideJail(root, fromRel)) return null;

  let source: string;
  try {
    source = fs.readFileSync(jail(root, fromRel), 'utf8');
  } catch {
    return null;
  }

  const imports = extractImports(source);
  for (const imp of imports) {
    if (!imp.importedNames.includes(componentTag)) continue;
    const resolved = resolveModulePath(root, fromRel, imp.specifier);
    if (!resolved) continue;

    // Follow 1-hop barrel re-export (`export { Button } from './Button'`)
    if (/\/index\.[jt]sx?$/.test(resolved)) {
      try {
        const barrelSrc = fs.readFileSync(jail(root, resolved), 'utf8');
        const barrelExports = extractImports(barrelSrc);
        for (const exp of barrelExports) {
          if (exp.importedNames.includes(componentTag) || exp.importedNames.includes('*')) {
            const inner = resolveModulePath(root, resolved, exp.specifier);
            if (inner) return inner;
          }
        }
      } catch {
        // return barrel itself
      }
    }
    return resolved;
  }

  return null;
}

/**
 * Breadth-first traversal gathering segregated component dependencies (styles,
 * types, hooks, subcomponents) up to MAX_CONTEXT_FILES and MAX_CONTEXT_CHARS.
 */
export function gatherRelatedFiles(
  root: string,
  seeds: Array<{ path: string; role: RelatedFileRole }>,
  excludeFiles: Set<string>,
): ContextFile[] {
  const visited = new Set<string>(excludeFiles);
  const queue: Array<{ path: string; role: RelatedFileRole; depth: number }> = [];

  for (const seed of seeds) {
    if (!visited.has(seed.path)) {
      queue.push({ path: seed.path, role: seed.role, depth: 0 });
    }
  }

  const collected: ContextFile[] = [];
  let totalChars = 0;

  while (queue.length > 0 && collected.length < MAX_CONTEXT_FILES && totalChars < MAX_CONTEXT_CHARS) {
    const item = queue.shift()!;
    if (visited.has(item.path)) continue;
    visited.add(item.path);

    if (!isInsideJail(root, item.path)) continue;
    let content: string;
    try {
      content = fs.readFileSync(jail(root, item.path), 'utf8');
    } catch {
      continue;
    }

    const remaining = MAX_CONTEXT_CHARS - totalChars;
    const trimmed =
      content.length > remaining ? `${content.slice(0, Math.max(0, remaining))}\n/* …truncated */` : content;
    totalChars += trimmed.length;

    collected.push({
      path: item.path,
      role: item.role,
      content: trimmed,
    });

    if (item.depth < MAX_IMPORT_DEPTH && /\.[jt]sx?$/.test(item.path)) {
      const imports = extractImports(content);
      for (const imp of imports) {
        const resolved = resolveModulePath(root, item.path, imp.specifier);
        if (!resolved || visited.has(resolved)) continue;
        const role: RelatedFileRole = /\.(css|scss|sass|less)$/.test(resolved) ? 'style' : 'dependency';
        queue.push({ path: resolved, role, depth: item.depth + 1 });
      }
    }
  }

  return collected.sort((a, b) => a.path.localeCompare(b.path));
}
