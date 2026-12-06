/**
 * Tailwind CSS v3 and v4 detection and theme extraction.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findCssFiles, readText, truncate } from './fs-walker.js';
import { MAX_THEME_CHARS, TAILWIND_V3_CONFIGS, type TailwindInfo } from './types.js';

export function majorOf(spec: string): number | null {
  const m = /(\d+)/.exec(spec);
  return m ? Number(m[1]) : null;
}

/** Pulls `@theme { ... }` blocks out of CSS by brace matching. */
export function extractThemeBlocks(css: string): string[] {
  const out: string[] = [];
  const re = /@theme[^{]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    out.push(css.slice(m.index, i));
  }
  return out;
}

/** Reads a v3 config as text, strips comments, collapses blank lines. Never evaluated. */
export function compressV3Config(file: string): string | null {
  const text = readText(file);
  if (!text) return null;
  const stripped = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return truncate(stripped, MAX_THEME_CHARS);
}

/**
 * Detects Tailwind v3 (config file at root) or v4 (@theme blocks in CSS).
 */
export function detectTailwind(root: string, deps: Record<string, string>): TailwindInfo {
  const spec = deps['tailwindcss'];
  if (spec === undefined) return { present: false, major: null, theme: null, sources: [] };

  const major = majorOf(spec);

  // v3 path: a config file at the root.
  const v3 = TAILWIND_V3_CONFIGS.map((f) => path.join(root, f)).find((p) => fs.existsSync(p));
  if (v3) {
    return { present: true, major, theme: compressV3Config(v3), sources: [v3] };
  }

  // v4 path: @theme blocks in CSS.
  const cssFiles = findCssFiles(root);
  const blocks: string[] = [];
  const sources: string[] = [];
  for (const file of cssFiles) {
    const text = readText(file);
    if (!text) continue;
    const found = extractThemeBlocks(text);
    if (found.length > 0) {
      blocks.push(...found);
      sources.push(file);
    }
  }

  return {
    present: true,
    major,
    theme: blocks.length > 0 ? truncate(blocks.join('\n\n'), MAX_THEME_CHARS) : null,
    sources,
  };
}
