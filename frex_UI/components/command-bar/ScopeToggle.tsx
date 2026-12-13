/**
 * Instance vs. Global edit scope selector & multi-file context badge.
 */
import type { EditScope, ScopeAvailability } from 'frex-shared';
import type { CSSProperties } from 'react';
import { mono } from './styles';

type ScopeToggleProps = {
  scope: EditScope;
  scopeInfo?: ScopeAvailability;
  contextFiles?: string[];
  disabled?: boolean;
  onChange: (scope: EditScope) => void;
};

export function ScopeToggle({
  scope,
  scopeInfo,
  contextFiles,
  disabled,
  onChange,
}: ScopeToggleProps) {
  const showScope = Boolean(scopeInfo?.canScopeToInstance);
  const linkedCount = contextFiles ? Math.max(0, contextFiles.length - 1) : 0;

  if (!showScope && linkedCount === 0) return null;

  const isInstance = scope === 'instance' || scope === 'auto';
  const instanceLabel = scopeInfo?.instanceTargetFile
    ? `This instance (${scopeInfo.instanceTargetFile.split('/').pop()})`
    : 'This instance';
  const globalLabel = scopeInfo
    ? `Global (${scopeInfo.globalTargetFile.split('/').pop()}${scopeInfo.usageCount > 1 ? ` · ${scopeInfo.usageCount} files` : ''})`
    : 'Global';

  return (
    <div style={wrapStyle}>
      {showScope && (
        <div style={groupStyle} role="radiogroup" aria-label="Edit scope">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange('instance')}
            style={{
              ...segBtn,
              ...(isInstance ? segActive : {}),
            }}
            title={
              scopeInfo?.instanceTargetFile
                ? `Edit only this usage in ${scopeInfo.instanceTargetFile}`
                : 'Scope change to this specific instance only'
            }
          >
            {instanceLabel}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange('global')}
            style={{
              ...segBtn,
              ...(!isInstance ? segWarnActive : {}),
            }}
            title={
              scopeInfo?.sampleUsageFiles?.length
                ? `Update ${scopeInfo.globalTargetFile} globally (used in: ${scopeInfo.sampleUsageFiles.join(', ')})`
                : 'Update the shared component globally'
            }
          >
            {globalLabel}
          </button>
        </div>
      )}

      {linkedCount > 0 && (
        <span
          style={ctxBadge}
          title={`Context files loaded:\n${contextFiles!.join('\n')}`}
        >
          +{linkedCount} linked file{linkedCount === 1 ? '' : 's'}
        </span>
      )}
    </div>
  );
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
};

const groupStyle: CSSProperties = {
  display: 'inline-flex',
  borderRadius: 6,
  padding: 2,
  background: 'rgba(255,255,255,0.06)',
  border: '1px solid rgba(255,255,255,0.08)',
  gap: 2,
};

const segBtn: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: '#94a3b8',
  font: `11px ${mono}`,
  padding: '3px 8px',
  borderRadius: 4,
  cursor: 'pointer',
  transition: 'background 0.12s, color 0.12s',
};

const segActive: CSSProperties = {
  background: 'rgba(59,130,246,0.28)',
  color: '#e0f2fe',
  fontWeight: 600,
};

const segWarnActive: CSSProperties = {
  background: 'rgba(251,191,36,0.22)',
  color: '#fef08a',
  fontWeight: 600,
};

const ctxBadge: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 999,
  background: 'rgba(255,255,255,0.06)',
  color: '#94a3b8',
  font: `10px ${mono}`,
};
