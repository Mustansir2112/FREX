/**
 * Bounded filesystem walker and text/JSON readers for project inspection.
 */
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.output', '.frex']);

/**
 * Bounded walk finding CSS/styling files.
 * Max depth and count prevent stalls on massive monorepos.
 */
export function findCssFiles(root: string, maxDepth = 3, limit = 40): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1);
      } else if (/\.(css|scss|sass|less)$/.test(e.name)) {
        out.push(path.join(dir, e.name));
      }
    }
  };
  walk(root, 0);
  return out.sort(); // deterministic order for fingerprinting
}

export function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function readJson<T>(file: string): T | null {
  const text = readText(file);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n/* …truncated */` : s;
}
