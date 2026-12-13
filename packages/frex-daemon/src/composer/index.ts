/**
 * Prompt assembly engine.
 *
 * docs/02-LLD.md §7.3, docs/03-TECH-PRIMER.md §7.
 */
import type { ComposeInput, ComposedBlocks } from './contracts.js';
import { buildProfileBlock, buildFileBlock, buildTurnBlock } from './formatters.js';

export * from './contracts.js';
export * from './line-numbers.js';
export * from './formatters.js';

/**
 * Assembles all prompt blocks in order of stability for optimal prefix cache hits.
 */
export function compose(input: ComposeInput): ComposedBlocks {
  const changedFiles =
    input.changedFiles && input.changedFiles.length > 0
      ? input.changedFiles
      : input.fileChangedSinceHistory
        ? [{ path: input.range.file, source: input.source }]
        : undefined;

  return {
    profileBlock: buildProfileBlock(input.profile),
    fileBlock: buildFileBlock(input.range.file, input.source, input.siblings, input.relatedFiles),
    turnBlock: buildTurnBlock(input.range, input.selection, input.prompt, {
      notes: input.notes,
      currentFiles: changedFiles,
      scope: input.scope,
      scopeInfo: input.scopeInfo,
    }),
  };
}
