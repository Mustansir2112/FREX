/**
 * Routing policy for patch previews.
 *
 * Implements the decision boundary between Route A and Route B:
 * - Route A: Injects scoped CSS into the live page. Fast, but only approximates
 *   presentational edits.
 * - Route B: Writes the file to disk and lets HMR reload. Slower, but guaranteed
 *   to be truthful to the source code.
 */
import { diffFacts } from './ast-diff.js';
import { COSMETIC_ATTRS, type DiffFacts, type Route } from './types.js';

/**
 * Classifies a diff as Route A (cosmetic) or Route B (structural).
 *
 * Asymmetry rule: Route B is always correct (just slower). Any ambiguous,
 * structural, or unparseable change must land on Route B.
 */
export function classify(facts: DiffFacts): Route {
  // 1. If the model classified the change as structural, shadow_css is null
  // and cannot be previewed via Route A.
  if (facts.modelSaid === 'structural') {
    return 'B';
  }

  // 2. AST structural or logic triggers: any change to logic, modules, expressions, or tree layout
  if (
    facts.importsChanged ||
    facts.hooksChanged ||
    facts.treeShapeChanged ||
    facts.logicOrStructureChanged ||
    facts.newIdentifiers.length > 0
  ) {
    return 'B';
  }

  // 3. Text node changes: scoped CSS injection cannot alter DOM text content
  if (facts.textChanged) {
    return 'B';
  }

  // 4. Must contain at least one modified attribute to preview
  if (facts.attrsChanged.length === 0) {
    return 'B';
  }

  // 5. All modified attributes must strictly belong to the cosmetic set
  const hasNonCosmeticAttrs = facts.attrsChanged.some(
    (attr) => !COSMETIC_ATTRS.has(attr),
  );
  if (hasNonCosmeticAttrs) {
    return 'B';
  }

  // Safe to approximate via scoped shadow CSS
  return 'A';
}

/**
 * Classifies a multi-file patch. Multi-file edits or edits targeting a file
 * other than the anchored DOM file always take Route B (disk + HMR), since
 * scoped shadow CSS can only approximate cosmetic edits on the anchored node.
 */
export function classifyMultiFile(
  diffs: Array<{ file: string; before: string; after: string }>,
  anchorFile: string,
  modelSaid: 'cosmetic' | 'structural',
): Route {
  if (modelSaid === 'structural') return 'B';
  if (diffs.length !== 1 || diffs[0]!.file !== anchorFile) return 'B';
  return classify(diffFacts(diffs[0]!.before, diffs[0]!.after, modelSaid));
}
