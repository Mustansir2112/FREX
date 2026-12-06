/**
 * Type definitions and constants for route classification.
 *
 * Distinguishes between Route A (instant scoped CSS approximation)
 * and Route B (full disk write + dev-server HMR rebuild).
 */

export type Route = 'A' | 'B';

export type DiffFacts = {
  /** An import declaration was added, removed, or had its specifiers changed. */
  importsChanged: boolean;
  /** The number or identity of hook calls (useState, useEffect, custom) changed. */
  hooksChanged: boolean;
  /** Tag names, nesting depth, or element count differ between before/after. */
  treeShapeChanged: boolean;
  /** The patch references an identifier that was not previously in scope. */
  newIdentifiers: string[];
  /** Names of JSX attributes whose *values* changed on otherwise-identical elements. */
  attrsChanged: string[];
  /** A JSXText child changed. */
  textChanged: boolean;
  /** The model's own assessment. Advisory. */
  modelSaid: 'cosmetic' | 'structural';
};

/**
 * Attribute names whose value changes are purely presentational.
 * Anything not in this set implies behavior, so it is structural.
 */
export const COSMETIC_ATTRS = new Set(['className', 'class', 'style']);
