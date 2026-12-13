/**
 * Status and diagnostic badge components for proposed patches.
 */
import { cacheHitRate, type SessionState } from '@/lib/session';
import { S } from './styles';

type Proposed = Extract<SessionState, { phase: 'proposed' }>;

/**
 * Indicates whether the file on disk is modified, kept, reverted, or preview-only.
 */
export function DiskPill({ state }: { state: Proposed }) {
  if (state.decision === 'accepted') return <span style={{ ...S.pill, ...S.pillOk }}>kept</span>;
  if (state.decision === 'discarded') return <span style={S.pill}>all reverted</span>;
  if (state.decision === 'rejected') return <span style={S.pill}>reverted</span>;
  if (state.applied) {
    return (
      <span
        style={{ ...S.pill, ...S.pillLive }}
        title="This change is in your file now. Accept to keep it, Reject to revert."
      >
        file modified
      </span>
    );
  }
  if (state.css) {
    return (
      <span
        style={{ ...S.pill, ...S.pillWarn }}
        title="Approximated with CSS in the page. Your file is unchanged until you Accept."
      >
        preview only — file unchanged
      </span>
    );
  }
  return (
    <span
      style={{ ...S.pill, ...S.pillWarn }}
      title="Shown as a diff only; your file is unchanged until you authorize Preview on disk."
    >
      awaiting review — file unchanged
    </span>
  );
}

/** Shows matching tier warning for Tier 2/Tier 3 matches. */
export function TierPill({ tiers }: { tiers: Proposed['tiers'] }) {
  if (!tiers || tiers.length === 0) return null;
  const worst = Math.max(...tiers);
  if (worst === 3) {
    return (
      <span
        style={{ ...S.pill, ...S.pillWarn }}
        title="The model's search text did not match exactly; it was located by similarity. Review the diff."
      >
        fuzzy match — review
      </span>
    );
  }
  if (worst === 2) {
    return (
      <span style={S.pill} title="Matched after normalizing line endings, trailing whitespace or indentation.">
        normalized match
      </span>
    );
  }
  return null;
}

export function UsagePill({ usage }: { usage: NonNullable<Proposed['usage']> }) {
  const rate = cacheHitRate(usage);
  const tokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return (
    <span
      style={S.pill}
      title={`input ${usage.inputTokens} · cache read ${usage.cacheReadTokens} · cache write ${usage.cacheWriteTokens} · output ${usage.outputTokens}`}
    >
      {tokens.toLocaleString()} tok{rate !== null ? ` · ${Math.round(rate * 100)}% cached` : ''}
    </span>
  );
}
