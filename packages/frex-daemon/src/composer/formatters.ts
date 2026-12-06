/**
 * Deterministic prompt block formatters.
 *
 * Prompt caching relies on strict prefix matching: any byte variance
 * invalidates subsequent cached turns. Blocks are formatted most-stable-first
 * and with sorted collections.
 */
import type { ProjectProfile, Selection, SourceRange } from 'frex-shared';
import { MAX_SIBLING_CHARS, type SiblingStyle, type TurnExtras } from './contracts.js';
import { numberLines } from './line-numbers.js';

/**
 * Builds the project context block.
 * Must be byte-identical across turns: collections are sorted, no wall-clock time.
 */
export function buildProfileBlock(profile: ProjectProfile): string {
  const lines = [
    '<project>',
    `styling_engine: ${profile.stylingEngine}`,
    `framework: ${profile.framework}`,
    `typescript: ${profile.typescript}`,
    `ui_libraries: ${profile.uiLibraries.length > 0 ? [...profile.uiLibraries].sort().join(', ') : '(none)'}`,
  ];

  if (profile.tailwindTheme) {
    lines.push('', '<tailwind_theme>', profile.tailwindTheme.trimEnd(), '</tailwind_theme>');
  }
  lines.push('</project>');
  return lines.join('\n');
}

/**
 * Builds the target file block, plus any co-located sibling stylesheets.
 */
export function buildFileBlock(file: string, source: string, siblings: SiblingStyle[]): string {
  const lines = [`<file path="${file}">`, numberLines(source), '</file>'];

  // Sorted by path: an unsorted list would reorder between runs and invalidate the cache.
  for (const s of [...siblings].sort((a, b) => a.path.localeCompare(b.path))) {
    lines.push(
      '',
      `<stylesheet path="${s.path}">`,
      s.content.length > MAX_SIBLING_CHARS
        ? `${s.content.slice(0, MAX_SIBLING_CHARS)}\n/* …truncated */`
        : s.content,
      '</stylesheet>',
    );
  }
  return lines.join('\n');
}

/**
 * Builds the volatile turn block (target element, rendered styles, developer request).
 */
export function buildTurnBlock(
  range: SourceRange,
  selection: Selection,
  prompt: string,
  extras: TurnExtras = {},
): string {
  const computed = Object.entries(selection.computed)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `  ${k}: ${v}`)
    .join('\n');

  const head: string[] = [];
  if (extras.notes && extras.notes.length > 0) {
    head.push('<notes>', ...extras.notes, '</notes>', '');
  }
  if (extras.currentFile) {
    head.push(
      `<current_file path="${extras.currentFile.path}">`,
      'The file has changed since the listing earlier in this conversation. Quote search text from THIS version.',
      numberLines(extras.currentFile.source),
      '</current_file>',
      '',
    );
  }

  return [
    ...head,
    '<target>',
    `jsx_tag: ${selection.anchor.tag}`,
    `dom_tag: ${selection.domTag}`,
    `location: ${range.file}:${range.startLine}:${range.startCol}`,
    '',
    '<source_range>',
    range.text,
    '</source_range>',
    '',
    '<rendered_styles>',
    computed,
    '</rendered_styles>',
    '</target>',
    '',
    '<request>',
    prompt.trim(),
    '</request>',
  ].join('\n');
}
