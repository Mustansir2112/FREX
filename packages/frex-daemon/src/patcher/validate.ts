/**
 * Post-patch syntax validation for patched outputs.
 *
 * Ensures proposed source edits remain parseable before entering the review/apply lifecycle.
 */
import { parse } from '@babel/parser';

const JS_TS_RE = /\.(?:tsx|ts|jsx|js|mjs|cjs)$/i;
const CSS_RE = /\.(?:css|scss|sass|less)$/i;

export function validatePatchedSyntax(file: string, content: string): string | null {
  if (JS_TS_RE.test(file)) {
    try {
      parse(content, {
        sourceType: 'module',
        plugins: ['jsx', 'typescript'],
        errorRecovery: false,
      });
      return null;
    } catch (err) {
      return `syntax error in ${file} after applying edit: ${(err as Error).message}`;
    }
  }

  if (CSS_RE.test(file)) {
    let depth = 0;
    let inComment = false;
    let quote: string | null = null;
    for (let i = 0; i < content.length; i++) {
      const ch = content[i]!;
      const next = content[i + 1];
      if (inComment) {
        if (ch === '*' && next === '/') {
          inComment = false;
          i++;
        }
        continue;
      }
      if (quote) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && next === '*') {
        inComment = true;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth < 0) {
          return `CSS syntax error in ${file}: unexpected closing '}'`;
        }
      }
    }
    if (inComment) return `CSS syntax error in ${file}: unclosed comment`;
    if (quote) return `CSS syntax error in ${file}: unclosed string literal`;
    if (depth !== 0) return `CSS syntax error in ${file}: unbalanced '{' braces`;
  }

  return null;
}
