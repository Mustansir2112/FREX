/**
 * Utilities for formatting and stripping line-numbered listings.
 */

/**
 * Formats source code with line numbers to help the model quote search strings accurately.
 *
 * Line numbers must NOT be included in search strings; the format uses `NNN| `
 * so it is clearly distinguishable.
 */
export function numberLines(source: string): string {
  const lines = source.split('\n');
  const width = String(lines.length).length;
  return lines.map((l, i) => `${String(i + 1).padStart(width, ' ')}| ${l}`).join('\n');
}

/**
 * Strips the `NNN| ` prefix if the model accidentally copied it out of a numbered listing.
 */
export function stripLineNumbers(text: string): string {
  const lines = text.split('\n');
  if (!lines.every((l) => l === '' || /^\s*\d+\| /.test(l))) return text;
  return lines.map((l) => l.replace(/^\s*\d+\| /, '')).join('\n');
}
