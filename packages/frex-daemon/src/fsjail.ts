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

  // Resolve the deepest EXISTING ancestor: the target file may not exist yet
  // (a new file is legitimate), but a symlinked parent directory is still an
  // escape and resolve() would not catch it.
  let probe = abs;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) throw new JailViolation('no existing ancestor', requested);
    probe = parent;
  }
  const realProbe = fs.realpathSync(probe);

  // The separator matters: without it, root "/home/user" would accept
  // "/home/user2/x" on a plain prefix comparison.
  const inside = realProbe === realRoot || realProbe.startsWith(realRoot + path.sep);
  if (!inside) {
    throw new JailViolation('path escapes the project root', requested);
  }

  // Re-derive the relative path from the REAL location, so a symlink that stays
  // inside the root cannot smuggle a denied segment past this check.
  const relFromRoot = path.relative(realRoot, abs);
  for (const segment of relFromRoot.split(path.sep)) {
    if (DENIED_SEGMENTS.has(segment)) {
      throw new JailViolation(`path enters a denied directory: ${segment}`, requested);
    }
  }

  if (!opts.allowAnyExtension && !ALLOWED_EXTENSIONS.has(path.extname(abs).toLowerCase())) {
    throw new JailViolation(`extension not allowed: ${path.extname(abs) || '(none)'}`, requested);
  }

  return abs;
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
