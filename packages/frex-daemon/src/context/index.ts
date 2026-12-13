/**
 * Multi-file component context & scope availability builder.
 *
 * Links the clicked element's file with its caller (`callSiteFile`), segregated
 * component dependencies (`styles`, `types`, `hooks`, subcomponents), and
 * blast-radius usage count across the project.
 */
import fs from 'node:fs';
import type { RelatedFileRole, Selection, SourceRange } from 'frex-shared';
import { isInsideJail, jail } from '../fsjail.js';
import {
  extractImports,
  gatherRelatedFiles,
  normalizeToRel,
  resolveComponentDefinition,
  resolveModulePath,
} from './import-graph.js';
import { findComponentUsages } from './usage-finder.js';
import type { ComponentContext } from './types.js';

export * from './types.js';
export * from './import-graph.js';
export * from './usage-finder.js';
export * from './scope-policy.js';

function directImportSeeds(
  root: string,
  rel: string,
): Array<{ path: string; role: RelatedFileRole }> {
  if (!isInsideJail(root, rel)) return [];
  let source: string;
  try {
    source = fs.readFileSync(jail(root, rel), 'utf8');
  } catch {
    return [];
  }
  const seeds: Array<{ path: string; role: RelatedFileRole }> = [];
  for (const imp of extractImports(source)) {
    const resolved = resolveModulePath(root, rel, imp.specifier);
    if (!resolved) continue;
    const role: RelatedFileRole = /\.(css|scss|sass|less)$/.test(resolved) ? 'style' : 'dependency';
    seeds.push({ path: resolved, role });
  }
  return seeds;
}

export function buildComponentContext(
  root: string,
  selection: Selection,
  range: SourceRange,
): ComponentContext {
  const primaryFile = range.file;

  // Direction 1: clicked element is inside a component (e.g. Button.tsx),
  // look upward in callSiteChain or ancestors for the caller (e.g. PricingPage.tsx).
  let callSiteFile: string | undefined;
  for (const frame of selection.callSiteChain ?? []) {
    const candidate = normalizeToRel(root, frame.anchor?.file ?? frame.file);
    if (candidate && candidate !== primaryFile) {
      callSiteFile = candidate;
      break;
    }
  }
  if (!callSiteFile) {
    for (const anc of selection.ancestors ?? []) {
      const candidate = normalizeToRel(root, anc.file);
      if (candidate && candidate !== primaryFile) {
        callSiteFile = candidate;
        break;
      }
    }
  }

  // Direction 2: clicked anchor IS the call site (e.g. <Button> in PricingPage.tsx
  // forwarded data-frex-* props), so resolve the imported component definition.
  let definitionFile: string | undefined;
  const resolvedDef = resolveComponentDefinition(root, primaryFile, selection.anchor.tag);
  if (resolvedDef && resolvedDef !== primaryFile) {
    definitionFile = resolvedDef;
  }

  const globalTargetFile = definitionFile ?? primaryFile;
  const instanceTargetFile = callSiteFile ?? (definitionFile ? primaryFile : undefined);
  const usages = findComponentUsages(root, globalTargetFile);

  const seeds: Array<{ path: string; role: RelatedFileRole }> = [];
  if (callSiteFile) seeds.push({ path: callSiteFile, role: 'call-site' });
  if (definitionFile) seeds.push({ path: definitionFile, role: 'definition' });
  seeds.push(...directImportSeeds(root, primaryFile));

  const relatedFiles = gatherRelatedFiles(root, seeds, new Set([primaryFile]));
  const allFiles = Array.from(new Set([primaryFile, ...relatedFiles.map((f) => f.path)])).sort();

  const canScopeToInstance =
    Boolean(instanceTargetFile) || usages.usageCount > 1 || Boolean(selection.instanceKey);

  return {
    primaryFile,
    ...(callSiteFile ? { callSiteFile } : {}),
    ...(definitionFile ? { definitionFile } : {}),
    relatedFiles,
    allFiles,
    scopeInfo: {
      canScopeToInstance,
      ...(instanceTargetFile ? { instanceTargetFile } : {}),
      globalTargetFile,
      usageCount: usages.usageCount,
      sampleUsageFiles: usages.sampleUsageFiles,
    },
  };
}
