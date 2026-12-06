/** Provider abstraction. docs/02-LLD.md §7. */
import type { Patch, Usage } from 'frex-shared';
import type { ComposedBlocks } from '../composer.js';

/** Opaque to the daemon; each provider stores its own conversation shape here. */
export type History = unknown[];

export type PatchRequest = {
  blocks: ComposedBlocks;
  /** Prior turns in this session. Empty on the first turn. */
  history: History;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  signal?: AbortSignal;
};

export type StreamHandlers = {
  /** Progress text for the command bar. */
  onDelta?: (text: string) => void;
};

export type ProviderResult = {
  patch: Patch;
  usage: Usage;
  /** History to carry into the next turn of this session. */
  history: History;
};

export interface Provider {
  readonly name: string;
  proposePatch(req: PatchRequest, handlers?: StreamHandlers): Promise<ProviderResult>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export const EMPTY_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

/**
 * Validate a raw tool input into a Patch.
 *
 * `strict: true` makes the API guarantee the arguments match the schema, but
 * this is the boundary between model output and our filesystem, so it is
 * re-checked rather than trusted. Returns an error string on failure so the
 * caller can feed it back as a retry.
 */
export function toPatch(
  raw: unknown,
  targetFile: string,
  strip: (s: string) => string,
): { patch: Patch } | { error: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'tool input was not an object' };
  const r = raw as Record<string, unknown>;

  if (r.kind !== 'cosmetic' && r.kind !== 'structural') {
    return { error: `kind must be 'cosmetic' or 'structural', got ${JSON.stringify(r.kind)}` };
  }
  if (!Array.isArray(r.edits) || r.edits.length === 0) {
    return { error: 'edits must be a non-empty array' };
  }

  const edits = [];
  for (const [i, e] of r.edits.entries()) {
    if (typeof e !== 'object' || e === null) return { error: `edits[${i}] is not an object` };
    const { search, replace } = e as Record<string, unknown>;
    if (typeof search !== 'string' || search.length === 0) {
      return { error: `edits[${i}].search must be a non-empty string` };
    }
    if (typeof replace !== 'string') return { error: `edits[${i}].replace must be a string` };
    edits.push({
      // The model sees a line-numbered listing, which invites it to copy the
      // "NNN| " prefix into the search string. Strip it before the patcher
      // ever sees it, or every edit fails to match.
      file: targetFile,
      search: strip(search),
      replace: strip(replace),
    });
  }

  const shadowCssRaw = r.shadow_css;
  const shadowCss = typeof shadowCssRaw === 'string' && shadowCssRaw.trim() ? shadowCssRaw.trim() : null;

  // A cosmetic patch with no CSS equivalent cannot be previewed via Route A.
  // Downgrading here is safer than letting the classifier see a lie.
  const kind = r.kind === 'cosmetic' && !shadowCss ? 'structural' : r.kind;

  return {
    patch: {
      edits,
      shadowCss: kind === 'cosmetic' ? shadowCss : null,
      rationale: typeof r.rationale === 'string' ? r.rationale : '',
      kind,
    },
  };
}
