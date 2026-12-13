/**
 * L4 — the path jail. docs/01-HLD.md §2, docs/03-TECH-PRIMER.md §8.
 *
 * Every write path in FREX goes through jail(). Nothing else is allowed to
 * build an absolute path from client input.
 */
import fs from 'node:fs';
import path from 'node:path';

export class JailViolation extends Error {
  readonly code = 'JAIL_VIOLATION';
  constructor(
    message: string,
    readonly requested: string,
  ) {
    super(message);
    this.name = 'JailViolation';
  }
}

/**
 * Extensions FREX may touch.
 *
 * Confining writes to the project is necessary but NOT sufficient: inside the
 * repo, `.git/hooks/pre-commit` and `vite.config.ts` are both code that runs on
 * the developer's machine. This list is the second half of the lock.
 */
export const ALLOWED_EXTENSIONS = new Set([
  '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs',
  '.css', '.scss', '.sass', '.less',
]);

/** Directories that are never writable even with an allowed extension. */
const DENIED_SEGMENTS = new Set(['.git', 'node_modules', '.frex']);

/**
 * Executable tooling configs inside the project root that must never be
 * modified by LLM-driven patches unless explicitly opened via allowAnyExtension reads.
 */
const DENIED_WRITE_CONFIGS = new Set([
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
  'vitest.config.ts',
  'vitest.config.js',
  'webpack.config.js',
  'webpack.config.cjs',
  'next.config.js',
  'next.config.mjs',
  'tailwind.config.js',
  'tailwind.config.ts',
  'tailwind.config.cjs',
  'eslint.config.js',
  'eslint.config.mjs',
]);

export type JailOptions = {
  /** Skip the extension allowlist. Only for reads of config files by the sniffer. */
  allowAnyExtension?: boolean;
};

/**
 * Resolve a client-supplied relative path to an absolute path inside `root`,
 * or throw JailViolation.
 */
export function jail(root: string, requested: unknown, opts: JailOptions = {}): string {
  if (typeof requested !== 'string' || requested.length === 0) {
    throw new JailViolation('path must be a non-empty string', String(requested));
  }
  // An absolute path from the client is always a bug or an attack; there is no
  // legitimate case, since every path FREX handles originates as repo-relative.
  if (path.isAbsolute(requested)) {
    throw new JailViolation('absolute paths are not accepted', requested);
  }
  if (requested.includes('\0')) {
    throw new JailViolation('null byte in path', requested);
  }

  const realRoot = fs.realpathSync(root);
  // resolve() collapses ../ segments. This is string math only — it does not
  // know about symlinks, which is what the realpath step below is for.
  const abs = path.resolve(realRoot, requested);

  // Resolve the deepest existing entry (using lstat so dangling symlinks are caught
  // rather than silently skipped to their parent directory).
  let probe = abs;
  while (true) {
    try {
      fs.lstatSync(probe);
      break;
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) throw new JailViolation('no existing ancestor', requested);
      probe = parent;
    }
  }

  let realProbe: string;
  try {
    realProbe = fs.realpathSync(probe);
  } catch {
    throw new JailViolation('unresolvable symlink target', requested);
  }

  // The separator matters: without it, root "/home/user" would accept
  // "/home/user2/x" on a plain prefix comparison.
  const inside = realProbe === realRoot || realProbe.startsWith(realRoot + path.sep);
  if (!inside) {
    throw new JailViolation('path escapes the project root', requested);
  }

  // Re-derive the canonical path using realProbe + trailing uncreated suffix,
  // so an intra-root symlink pointing into .git/node_modules/.frex is caught.
  const tail = path.relative(probe, abs);
  const canonical = tail ? path.join(realProbe, tail) : realProbe;
  const relFromRoot = path.relative(realRoot, canonical);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new JailViolation('path escapes the project root', requested);
  }
  for (const segment of relFromRoot.split(path.sep)) {
    if (DENIED_SEGMENTS.has(segment)) {
      throw new JailViolation(`path enters a denied directory: ${segment}`, requested);
    }
  }

  if (!opts.allowAnyExtension && !ALLOWED_EXTENSIONS.has(path.extname(canonical).toLowerCase())) {
    throw new JailViolation(`extension not allowed: ${path.extname(canonical) || '(none)'}`, requested);
  }
  if (!opts.allowAnyExtension && DENIED_WRITE_CONFIGS.has(path.basename(canonical).toLowerCase())) {
    throw new JailViolation(`build/tooling configuration is read-only: ${path.basename(canonical)}`, requested);
  }

  return canonical;
}

/** True when `requested` is safely inside `root`. Never throws. */
export function isInsideJail(root: string, requested: unknown, opts?: JailOptions): boolean {
  try {
    jail(root, requested, opts);
    return true;
  } catch {
    return false;
  }
}
