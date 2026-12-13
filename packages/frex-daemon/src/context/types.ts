/**
 * Types and budgets for multi-file component context resolution and usage analysis.
 */
import type { RelatedFileRole, ScopeAvailability } from 'frex-shared';

export const MAX_CONTEXT_FILES = 6;
export const MAX_CONTEXT_CHARS = 32_000;
export const MAX_IMPORT_DEPTH = 2;
export const SCAN_FILE_LIMIT = 200;
export const SCAN_DEPTH = 6;

export type ContextFile = {
  path: string;
  role: RelatedFileRole;
  content: string;
};

export type UsageScanResult = {
  usageCount: number;
  sampleUsageFiles: string[];
};

export type ComponentContext = {
  primaryFile: string;
  callSiteFile?: string;
  definitionFile?: string;
  relatedFiles: ContextFile[];
  allFiles: string[];
  scopeInfo: ScopeAvailability;
};
