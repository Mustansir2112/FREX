/**
 * Deterministic prompt block formatters.
 *
 * Prompt caching relies on strict prefix matching: any byte variance
 * invalidates subsequent cached turns. Blocks are formatted most-stable-first
 * and with sorted collections.
 */
import type { ProjectProfile, Selection, SourceRange } from 'frex-shared';
import type { ContextFile } from '../context/types.js';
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
 * Builds the target file block, plus co-located sibling stylesheets and
 * segregated component context files (call sites, definitions, styles, hooks).
 */
export function buildFileBlock(
  file: string,
  source: string,
  siblings: SiblingStyle[],
  relatedFiles: ContextFile[] = [],
): string {
  const lines = [`<file path="${file}">`, numberLines(source), '</file>'];

  const siblingPaths = new Set(siblings.map((s) => s.path));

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

  for (const rel of [...relatedFiles].sort((a, b) => a.path.localeCompare(b.path))) {
    // Avoid duplicating CSS files already included via siblingStyles
    if (siblingPaths.has(rel.path)) continue;
    lines.push(
      '',
      `<related_file path="${rel.path}" role="${rel.role}">`,
      numberLines(rel.content),
      '</related_file>',
    );
  }

  return lines.join('\n');
}

/**
 * Builds the volatile turn block (target element, call-site chain, scope,
 * rendered styles, developer request).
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

  const changedList =
    extras.currentFiles && extras.currentFiles.length > 0
      ? [...extras.currentFiles].sort((a, b) => a.path.localeCompare(b.path))
      : extras.currentFile
        ? [extras.currentFile]
        : [];

  for (const cf of changedList) {
    head.push(
      `<current_file path="${cf.path}">`,
      'The file has changed since the listing earlier in this conversation. Quote search text from THIS version.',
      numberLines(cf.source),
      '</current_file>',
      '',
    );
  }

  const targetLines = [
    '<target>',
    `jsx_tag: ${selection.anchor.tag}`,
    `dom_tag: ${selection.domTag}`,
    `location: ${range.file}:${range.startLine}:${range.startCol}`,
  ];

  if (selection.callSiteChain && selection.callSiteChain.length > 0) {
    const chainStr = selection.callSiteChain
      .map((c) => `${c.componentName}${c.file ? ` (${c.file}${c.line ? `:${c.line}` : ''})` : ''}`)
      .join(' <- ');
    targetLines.push(`call_site_chain: ${chainStr}`);
  }

  targetLines.push('', '<source_range>', range.text, '</source_range>', '', '<rendered_styles>', computed, '</rendered_styles>', '</target>');

  const scopeLines: string[] = [];
  if (extras.scope || extras.scopeInfo) {
    const mode = extras.scope ?? 'auto';
    scopeLines.push('', `<scope mode="${mode}">`);
    if (extras.scopeInfo) {
      scopeLines.push(
        `global_component_file: ${extras.scopeInfo.globalTargetFile}`,
        `shared_usage_count: ${extras.scopeInfo.usageCount}`,
      );
      if (extras.scopeInfo.instanceTargetFile) {
        scopeLines.push(`instance_call_site_file: ${extras.scopeInfo.instanceTargetFile}`);
      }
      if (extras.scopeInfo.sampleUsageFiles.length > 0) {
        scopeLines.push(`used_in: ${extras.scopeInfo.sampleUsageFiles.join(', ')}`);
      }
    }
    scopeLines.push('</scope>');
  }

  return [
    ...head,
    ...targetLines,
    ...scopeLines,
    '',
    '<request>',
    prompt.trim(),
    '</request>',
  ].join('\n');
}
