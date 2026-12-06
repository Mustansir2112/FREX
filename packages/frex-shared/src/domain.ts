/** Domain objects shared across the daemon and the extension. See docs/02-LLD.md §2. */
import type { Anchor } from './anchor.js';

export type Rect = { x: number; y: number; w: number; h: number };

export type Selection = {
  anchor: Anchor;
  rect: Rect;
  /** Filtered computed styles — the "browser reality" leg of the sniffer. */
  computed: Record<string, string>;
  /** Shallow outerHTML sketch, attributes stripped. */
  domSketch: string;
  /** Annotated ancestors, nearest first — powers the "select parent" affordance. */
  ancestors: Anchor[];
  /** The DOM tagName, which may differ from anchor.tag (<Button> → 'button'). */
  domTag: string;
};

export type SourceRange = {
  file: string;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  text: string;
};

export type Edit = { file: string; search: string; replace: string };

export type Patch = {
  edits: Edit[];
  /** Route A approximation: raw CSS declarations, no selector. Null if structural. */
  shadowCss: string | null;
  rationale: string;
  /** The model's self-assessment. Advisory — the daemon's classifier decides. */
  kind: 'cosmetic' | 'structural';
};

export type StylingEngine =
  | 'tailwind'
  | 'css-modules'
  | 'styled-components'
  | 'vanilla'
  | 'unknown';

export type ProjectProfile = {
  root: string;
  stylingEngine: StylingEngine;
  uiLibraries: string[];
  tailwindTheme: string | null;
  framework: 'react' | 'unknown';
  typescript: boolean;
  fingerprint: string;
};
