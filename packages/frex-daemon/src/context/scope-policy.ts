/**
 * Explicit Scope Policy & Enforcement (Instance vs Global vs Auto).
 *
 * Separates read-only context files from authorized writable files and
 * validates prepared multi-file outputs before preview/write authorization.
 */
import type { Edit, EditScope, ScopeAvailability } from 'frex-shared';

export type ScopePlan = {
  mode: EditScope;
  writableFiles: Set<string>;
  readOnlyFiles: Set<string>;
  allowsAdditivePropRefactor: boolean;
  reason?: string;
};

export type ScopeViolation = {
  ok: false;
  reason: string;
};

export type ScopeValidation = { ok: true } | ScopeViolation;

/**
 * Heuristic check: does the shared component's props signature / JSX already
 * accept or forward a style override (`className` or `style` or `{...props}`)?
 *
 * Notice we avoid matching literal `<button className="fixed">` inside the
 * JSX body — we look for destructured props, dynamic className forwarding,
 * prop spreading, or TypeScript props types mentioning className/style.
 */
export function componentSupportsStyleOverride(source: string): boolean {
  return (
    /className\s*=\s*\{/.test(source) ||
    /\bprops\.(?:className|style)\b/.test(source) ||
    /\{\s*\.\.\.(?:props|rest|\w*Props)\b/.test(source) ||
    /\(\s*\{[^}]*\b(?:className|style)\b[^}]*\}/.test(source) ||
    /\b(?:ComponentProps|HTMLAttributes|ButtonHTMLAttributes)\b/.test(source)
  );
}

/**
 * Determine which context files are authorized for writes vs read-only inspection.
 */
export function buildScopePlan(
  scope: EditScope,
  scopeInfo: ScopeAvailability,
  allContextFiles: string[],
  globalTargetSource?: string,
): ScopePlan {
  const writable = new Set<string>();
  const readOnly = new Set<string>();

  const isShared = scopeInfo.usageCount > 1 && Boolean(scopeInfo.instanceTargetFile);

  if (scope === 'global' || !isShared) {
    for (const f of allContextFiles) writable.add(f);
    return {
      mode: scope,
      writableFiles: writable,
      readOnlyFiles: readOnly,
      allowsAdditivePropRefactor: false,
    };
  }

  // Instance / conservative auto scope when modifying a multi-consumer shared component:
  // Call-site file is writable; shared component definition is read-only unless it lacks
  // any className / spread prop support (where an additive optional prop refactor is permitted
  // alongside editing the call site).
  const instanceFile = scopeInfo.instanceTargetFile!;
  const globalFile = scopeInfo.globalTargetFile;
  const supportsOverride =
    globalTargetSource !== undefined ? componentSupportsStyleOverride(globalTargetSource) : true;

  for (const f of allContextFiles) {
    if (f === globalFile) {
      if (supportsOverride) {
        readOnly.add(f);
      } else {
        writable.add(f);
      }
    } else if (f === instanceFile || !isConsumerPage(f, scopeInfo.sampleUsageFiles)) {
      // Allow instance call site and non-other-consumer local deps; keep other consumer pages read-only
      writable.add(f);
    } else {
      readOnly.add(f);
    }
  }

  writable.add(instanceFile);

  return {
    mode: scope,
    writableFiles: writable,
    readOnlyFiles: readOnly,
    allowsAdditivePropRefactor: !supportsOverride,
  };
}

function isConsumerPage(file: string, samples: string[]): boolean {
  return samples.includes(file);
}

/**
 * Programmatically validate prepared edits against the ScopePlan so LLM prompts
 * cannot silently escalate an instance edit into a global mutation.
 */
export function enforceScopePolicy(
  plan: ScopePlan,
  scopeInfo: ScopeAvailability,
  edits: Edit[],
  diffs: Array<{ file: string; before: string; after: string }>,
): ScopeValidation {
  if (plan.mode === 'global') return { ok: true };

  const isShared = scopeInfo.usageCount > 1;
  if (!isShared) return { ok: true };

  const editedFiles = new Set(edits.map((e) => e.file));

  // Block any write to read-only files
  for (const file of editedFiles) {
    if (plan.readOnlyFiles.has(file) || !plan.writableFiles.has(file)) {
      return {
        ok: false,
        reason: `Scope violation (${plan.mode}): "${file}" is read-only context because "${scopeInfo.globalTargetFile}" is shared across ${scopeInfo.usageCount} files. Modify the call site "${scopeInfo.instanceTargetFile ?? ''}" instead, or switch scope to Global.`,
      };
    }
  }

  // If the LLM edited the shared global component (during allowed additive prop refactor),
  // guarantee:
  //   1) The instance call-site file is ALSO edited, and
  //   2) Default class literals / existing styles inside the shared file were NOT mutated globally.
  const globalDiff = diffs.find((d) => d.file === scopeInfo.globalTargetFile);
  if (globalDiff && scopeInfo.instanceTargetFile) {
    if (!editedFiles.has(scopeInfo.instanceTargetFile)) {
      return {
        ok: false,
        reason: `Scope violation (${plan.mode}): cannot edit shared "${scopeInfo.globalTargetFile}" alone without scoping changes to call site "${scopeInfo.instanceTargetFile}". Switch scope to Global to modify all consumers.`,
      };
    }

    // Verify existing string classes in shared component didn't mutate destructively
    const globalEdits = edits.filter((e) => e.file === scopeInfo.globalTargetFile);
    const hasAdditiveProp = globalEdits.every(
      (e) =>
        /\bclassName\b|\bstyle\b|\bvariant\b/.test(e.replace) &&
        (e.replace.includes('?') ||
          e.replace.includes("= ''") ||
          e.replace.includes('= ""') ||
          e.replace.includes('= ``')),
    );
    if (!hasAdditiveProp) {
      return {
        ok: false,
        reason: `Scope violation (${plan.mode}): modifying shared defaults in "${scopeInfo.globalTargetFile}" would affect ${scopeInfo.usageCount} consumers. Switch scope to Global to proceed.`,
      };
    }
  }

  return { ok: true };
}

