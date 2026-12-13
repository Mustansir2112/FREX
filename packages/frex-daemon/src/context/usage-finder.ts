/**
 * Bounded blast-radius scanner counting how many files import or use a target component.
 */
import fs from 'node:fs';
import path from 'node:path';
import { toRelPosix } from 'frex-plugin';
import { extractImports, resolveModulePath } from './import-graph.js';
import { SCAN_DEPTH, SCAN_FILE_LIMIT, type UsageScanResult } from './types.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.output', '.frex']);
const SOURCE_RE = /\.[jt]sx?$/;

function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > SCAN_DEPTH || out.length >= SCAN_FILE_LIMIT) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= SCAN_FILE_LIMIT) return;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) {
          walk(path.join(dir, e.name), depth + 1);
        }
      } else if (SOURCE_RE.test(e.name)) {
        out.push(toRelPosix(root, path.join(dir, e.name)));
      }
    }
  };
  walk(root, 0);
  return out.sort();
}

function stemOf(rel: string): string {
  const base = path.posix.basename(rel).replace(/\.[jt]sx?$/, '');
  if (base === 'index') {
    return path.posix.basename(path.posix.dirname(rel));
  }
  return base;
}

/**
 * Scan project source files to find how many files import `targetRel`
 * (or import a barrel folder pointing to it).
 */
export function findComponentUsages(root: string, targetRel: string): UsageScanResult {
  const files = listSourceFiles(root);
  const stem = stemOf(targetRel);
  const parentDir = path.posix.dirname(targetRel);
  const barrelIndex = path.posix.join(parentDir, 'index');

  const importers: string[] = [];

  for (const rel of files) {
    if (rel === targetRel) continue;
    let source: string;
    try {
      source = fs.readFileSync(path.join(root, rel), 'utf8');
    } catch {
      continue;
    }

    // Fast prefilter before invoking Babel parser
    if (!source.includes(stem)) continue;

    const imports = extractImports(source);
    let matches = false;
    for (const imp of imports) {
      if (imp.isReExport) continue;
      const resolved = resolveModulePath(root, rel, imp.specifier);
      if (resolved === targetRel) {
        matches = true;
        break;
      }
      // Also match barrel re-export file
      if (resolved && resolved.startsWith(barrelIndex) && source.includes(stem)) {
        matches = true;
        break;
      }
    }

    if (matches) {
      importers.push(rel);
    }
  }

  return {
    usageCount: importers.length,
    sampleUsageFiles: importers.slice(0, 5),
  };
}
