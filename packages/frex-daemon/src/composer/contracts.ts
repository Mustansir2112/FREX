/**
 * Static contracts, system prompts, and tool specifications for the LLM.
 *
 * docs/02-LLD.md §7.3, docs/03-TECH-PRIMER.md §7.
 */
import type { EditScope, ProjectProfile, ScopeAvailability, Selection, SourceRange } from 'frex-shared';
import type { ContextFile } from '../context/types.js';

/**
 * FROZEN system prompt.
 *
 * Never interpolate anything into this — not the date, not the file
 * name, not the project path. Those belong in the turn block, after the last
 * cache breakpoint (docs/03-TECH-PRIMER.md §7).
 */
export const SYSTEM_PROMPT = `You modify React component source in a developer's local project.

You receive: the project's styling setup, the full source of the target file plus any linked call-site/definition/style/dependency files, the exact source range of one JSX element the developer clicked, that element's computed styles as rendered in the browser, scope rules, and the developer's request.

Rules:
- Edit only files explicitly provided in <file> or <related_file> blocks. Always set \`file\` on every edit to the exact path attribute of the file being edited. Never invent imports from packages not in the dependency list.
- Respect the <scope> instruction:
  - \`instance\`: Change ONLY this specific instance / call site (e.g., pass \`className\` or a prop at the call site). Do NOT mutate a shared global component's default styles so other pages are affected. If the shared component does not accept/forward \`className\` or a needed variant prop yet, add an optional prop cleanly in the component file without altering existing default styling, and pass the override only at the call site.
  - \`global\`: Apply the change to the shared component definition (and its style module if segregated) so all usages inherit it consistently.
  - \`auto\`: Prefer instance-scoped edits at the call site when modifying a single visual instance of a multi-use shared component unless the prompt asks to change all instances.
- Match the project's existing styling engine. If it uses Tailwind, use Tailwind utility classes; do not introduce inline styles or a CSS file unless the project uses them.
- \`search\` strings must be copied byte-for-byte from the provided source, including leading indentation, and must appear **exactly once** in that file. If a \`className="..."\` repeats across elements, ALWAYS include the element's unique inner text or enclosing parent lines around the target line so \`search\` matches only that target element.
- Prefer the smallest edit that satisfies the request.
- Set kind='cosmetic' only if your single-file edit changes nothing but class names or style attributes. Anything touching hooks, imports, props, control flow, element structure, text content, or multiple files is 'structural'.
- For cosmetic edits, shadow_css must contain the raw CSS declarations equivalent to your change (e.g. "margin-top: 1.75rem;"), with no selector and no braces. The browser applies these to approximate your change before the file is written. If you cannot express the change as CSS declarations (or if multiple files are edited), the edit is structural.
- Always call the \`propose_patch\` tool (and only \`propose_patch\`). Required fields: 'edits', 'kind', 'rationale', and 'shadow_css'.`;

/**
 * The tool the model must call. `strict: true` guarantees the arguments validate.
 */
export const PROPOSE_PATCH_TOOL = {
  name: 'propose_patch',
  description: 'Propose one or more exact search/replace edits across provided source files.',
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
          "'cosmetic' only if the edit changes nothing but class names or style attributes on the target element.",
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
          required: ['file', 'search', 'replace'],
          properties: {
            file: {
              type: 'string',
              description:
                'Exact repo-relative path from the <file path="..."> or <related_file path="..."> block to edit.',
            },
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
  /** Linked call-site, definition, style, or dependency files. */
  relatedFiles?: ContextFile[];
  prompt: string;
  scope?: EditScope;
  scopeInfo?: ScopeAvailability;
  /**
   * Files whose content on disk changed since the cached history listing.
   * Each updated file is emitted into the (uncached) turn block so search
   * quotes match current disk bytes.
   */
  fileChangedSinceHistory?: boolean;
  changedFiles?: Array<{ path: string; source: string }>;
  /** Operator notes for this turn, e.g. "your previous edit was reverted". */
  notes?: string[];
};

export type ComposedBlocks = {
  /** Stable for the session. Cache breakpoint 2. */
  profileBlock: string;
  /** Stable until files are patched. Cache breakpoint 3. */
  fileBlock: string;
  /** Changes every turn. No breakpoint. */
  turnBlock: string;
};

export type TurnExtras = {
  notes?: string[];
  currentFile?: { path: string; source: string };
  currentFiles?: Array<{ path: string; source: string }>;
  scope?: EditScope;
  scopeInfo?: ScopeAvailability;
};
