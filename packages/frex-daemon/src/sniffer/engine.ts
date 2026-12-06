/**
 * Styling engine detection and sibling stylesheet resolution.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { StylingEngine } from 'frex-shared';
import { findCssFiles, readText } from './fs-walker.js';

export function importsCssModule(root: string, targetFile: string): boolean {
  const text = readText(path.join(root, targetFile));
  return !!text && /from\s+['"][^'"]+\.module\.(css|scss|sass|less)['"]/.test(text);
}

/**
 * Classifies the active styling engine for a project or specific file.
 */
export function detectEngine(
  root: string,
  has: (n: string) => boolean,
  tailwindPresent: boolean,
  targetFile?: string,
): StylingEngine {
  if (tailwindPresent) return 'tailwind';
  if (targetFile && importsCssModule(root, targetFile)) return 'css-modules';
  if (has('styled-components') || has('@emotion/styled')) return 'styled-components';
  if (findCssFiles(root).length > 0) return 'vanilla';
  return 'unknown';
}

/**
 * Resolves sibling stylesheets for a target file to supply extra context.
 */
export function siblingStyles(root: string, targetFile: string): string[] {
  const dir = path.dirname(path.join(root, targetFile));
  const base = path.basename(targetFile).replace(/\.[jt]sx?$/, '');
  const out: string[] = [];
  for (const ext of ['.module.css', '.module.scss', '.css', '.scss']) {
    const candidate = path.join(dir, base + ext);
    if (fs.existsSync(candidate)) {
      out.push(path.relative(root, candidate).split(path.sep).join('/'));
    }
  }
  return out;
}
