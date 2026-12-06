/**
 * Static contracts, system prompts, and tool specifications for the LLM.
 *
 * docs/02-LLD.md §7.3, docs/03-TECH-PRIMER.md §7.
 */
import type { ProjectProfile, Selection, SourceRange } from 'frex-shared';

/**
 * FROZEN system prompt.
 *
 * Never interpolate anything into this — not the date, not the file
 * name, not the project path. Those belong in the turn block, after the last
 * cache breakpoint (docs/03-TECH-PRIMER.md §7).
 */
export const SYSTEM_PROMPT = `You modify React component source in a developer's local project.

You receive: the project's styling setup, the full source of one file, the exact
source range of one JSX element the developer clicked, that element's computed
styles as rendered in the browser, and the developer's request.

Rules:
- Edit only the given file. Never invent imports from packages not in the dependency list.
- Match the project's existing styling engine. If it uses Tailwind, use Tailwind
  utility classes; do not introduce inline styles or a CSS file.
- \`search\` strings must be copied byte-for-byte from the provided source,
  including leading indentation, and must appear exactly once in the file.
- Prefer the smallest edit that satisfies the request.
- Set kind='cosmetic' only if your edit changes nothing but class names or style
  attributes. Anything touching hooks, imports, props, control flow, element
  structure, or text content is 'structural'.
- For cosmetic edits, shadow_css must contain the raw CSS declarations
  equivalent to your change (e.g. "margin-top: 1.75rem;"), with no selector and
  no braces. The browser applies these to approximate your change before the
  file is written. If you cannot express the change as CSS declarations, the
  edit is structural.
- Always call the \`propose_patch\` tool (and only \`propose_patch\`). Required fields: 'edits', 'kind', 'rationale', and 'shadow_css'.`;

/**
 * The tool the model must call. `strict: true` guarantees the arguments validate.
 */
export const PROPOSE_PATCH_TOOL = {
  name: 'propose_patch',
  description: 'Propose an edit to the target file as exact search/replace edits.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: ['edits', 'kind', 'rationale', 'shadow_css'],
    properties: {
      kind: {
        type: 'string',
        enum: ['cosmetic', 'structural'],
        description:
          "'cosmetic' only if the edit changes nothing but class names or style attributes.",
      },
      rationale: { type: 'string', description: 'One sentence, shown to the developer.' },
      shadow_css: {
        type: ['string', 'null'],
        description:
          'For cosmetic edits: raw CSS declarations equivalent to the change, with no selector and no braces. Null for structural edits.',
      },
      edits: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['search', 'replace'],
          properties: {
            search: {
              type: 'string',
              description:
                'Exact text from the file, including leading indentation. Must appear exactly once.',
            },
            replace: { type: 'string', description: 'Replacement text.' },
          },
        },
      },
    },
  },
} as const;

export const MAX_SIBLING_CHARS = 2000;

export type SiblingStyle = { path: string; content: string };

export type ComposeInput = {
  profile: ProjectProfile;
  range: SourceRange;
  selection: Selection;
  /** Full contents of the target file. */
  source: string;
  siblings: SiblingStyle[];
  prompt: string;
  /**
   * True when the file on disk differs from the listing already in the cached
   * history — i.e. an earlier preview was written or reverted. The current
   * file then goes into the (uncached) turn block, so the model quotes search
   * text from what is actually on disk rather than from the stale listing.
   */
  fileChangedSinceHistory?: boolean;
  /** Operator notes for this turn, e.g. "your previous edit was reverted". */
  notes?: string[];
};

export type ComposedBlocks = {
  /** Stable for the session. Cache breakpoint 2. */
  profileBlock: string;
  /** Stable until the file is patched. Cache breakpoint 3. */
  fileBlock: string;
  /** Changes every turn. No breakpoint. */
  turnBlock: string;
};

export type TurnExtras = {
  notes?: string[];
  currentFile?: { path: string; source: string };
};
