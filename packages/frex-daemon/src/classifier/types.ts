/**
 * Data structures and constants for AST diffing and route policy classification.
 */

export type DiffFacts = {
  importsChanged: boolean;
  hooksChanged: boolean;
  treeShapeChanged: boolean;
  newIdentifiers: string[];
  attrsChanged: string[];
  textChanged: boolean;
  /** True if any non-cosmetic expression, hook arg, spread, or control-flow token changed. */
  logicOrStructureChanged?: boolean;
  modelSaid: 'cosmetic' | 'structural';
};

export type Route = 'A' | 'B';

/**
 * Attributes whose edits CAN be approximated via Route A scoped shadow CSS.
 * Any other attribute forces Route B.
 */
export const COSMETIC_ATTRS = new Set(['className', 'class', 'style']);
