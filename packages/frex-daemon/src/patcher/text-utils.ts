/**
 * Text, line endings, and indentation utilities for AST-preserving patch application.
 */
import type { Span } from './types.js';

export function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function toEol(text: string, eol: string): string {
  const lf = text.replace(/\r\n/g, '\n');
  return eol === '\n' ? lf : lf.replace(/\n/g, eol);
}

export function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

/** Line spans excluding their line terminators. */
export function lineSpans(text: string): Span[] {
  const out: Span[] = [];
  let i = 0;
  for (;;) {
    const nl = text.indexOf('\n', i);
    let end = nl === -1 ? text.length : nl;
    if (end > i && text[end - 1] === '\r') end--;
    out.push({ start: i, end, text: text.slice(i, end) });
    if (nl === -1) return out;
    i = nl + 1;
  }
}

export function leadingWs(line: string): string {
  return /^[ \t]*/.exec(line)![0];
}

/** The shortest leading whitespace among non-blank lines. */
export function minIndent(lines: string[]): string {
  let min: string | null = null;
  for (const l of lines) {
    if (l.trim() === '') continue;
    const ws = leadingWs(l);
    if (min === null || ws.length < min.length) min = ws;
  }
  return min ?? '';
}

export function rebase(line: string, fromBase: string, toBase: string): string {
  if (line.trim() === '') return '';
  if (line.startsWith(fromBase)) return toBase + line.slice(fromBase.length);
  return toBase + line.trimStart();
}
