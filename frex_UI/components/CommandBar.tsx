/**
 * The floating command bar. Renders SessionState; owns no logic beyond the
 * text of the prompt box. See lib/session for the state machine.
 */
import { useEffect, useRef, useState } from 'react';
import type { EditScope } from 'frex-shared';
import { canSubmit, hasPendingPreview, type SessionState } from '@/lib/session';
import { useDraggable } from './command-bar/useDraggable';
import { EditDiff } from './command-bar/DiffView';
import { DiskPill, TierPill, UsagePill } from './command-bar/Pills';
import {
  OpeningView,
  GeneratingView,
  ErrorView,
  DecisionBanner,
} from './command-bar/PhaseViews';
import { ActionFooter } from './command-bar/ActionFooter';
import { ScopeToggle } from './command-bar/ScopeToggle';
import { SettingsModal } from './settings/SettingsModal';
import { S } from './command-bar/styles';

type Props = {
  state: SessionState;
  onSubmit: (prompt: string) => void;
  onScopeChange: (scope: EditScope) => void;
  onRefine: () => void;
  onDismiss: () => void;
  onPreview: () => void;
  onAccept: () => void;
  onReject: () => void;
  onDiscard: () => void;
};

export function CommandBar({
  state,
  onSubmit,
  onScopeChange,
  onRefine,
  onDismiss,
  onPreview,
  onAccept,
  onReject,
  onDiscard,
}: Props) {
  const [prompt, setPrompt] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const {
    panelRef,
    isDragging,
    panelStyle,
    headerStyle,
    onHeaderPointerDown,
    onHeaderPointerMove,
    onHeaderPointerUp,
    onHeaderDoubleClick,
  } = useDraggable();

  useEffect(() => {
    if (state.phase === 'ready') inputRef.current?.focus();
  }, [state.phase]);

  if (state.phase === 'idle') return null;

  const target = 'selection' in state && state.selection ? state.selection.anchor : null;
  const submittable = canSubmit(state);

  const submit = () => {
    if (!submittable || !prompt.trim()) return;
    onSubmit(prompt);
    setPrompt('');
  };

  return (
    <div ref={panelRef} style={panelStyle} onKeyDown={(e) => e.stopPropagation()}>
      {/* Draggable header bar */}
      <div
        style={headerStyle}
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={onHeaderPointerUp}
        onPointerCancel={onHeaderPointerUp}
        onDoubleClick={onHeaderDoubleClick}
        title="Drag to reposition · Double-click to reset"
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            opacity: 0.5,
            cursor: isDragging ? 'grabbing' : 'grab',
          }}
          title="Drag to reposition"
        >
          <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
            <circle cx="2" cy="2" r="1.5" />
            <circle cx="2" cy="7" r="1.5" />
            <circle cx="2" cy="12" r="1.5" />
            <circle cx="8" cy="2" r="1.5" />
            <circle cx="8" cy="7" r="1.5" />
            <circle cx="8" cy="12" r="1.5" />
          </svg>
        </span>
        <strong style={{ color: '#f8fafc', pointerEvents: 'none' }}>FREX</strong>
        {target && (
          <span style={{ ...S.target, pointerEvents: 'none' }}>
            {target.tag}
            <span style={{ opacity: 0.6 }}>
              {' '}· {target.file ? `${target.file}:${target.line}` : '(unannotated)'}
            </span>
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button
          style={{
            background: 'none',
            border: 'none',
            color: '#94a3b8',
            cursor: 'pointer',
            padding: '2px 6px',
            fontSize: 13,
            display: 'inline-flex',
            alignItems: 'center',
            opacity: 0.8,
          }}
          onClick={(e) => {
            e.stopPropagation();
            setShowSettings(true);
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          title="Settings — Configure AI providers & API keys"
          aria-label="Settings"
        >
          ⚙️
        </button>
        <button
          style={S.close}
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          aria-label="Close"
          title={hasPendingPreview(state) ? 'Close and discard every preview in this session' : 'Close'}
        >
          ×
        </button>
      </div>

      {state.phase === 'opening' && <OpeningView />}

      {state.phase === 'generating' && <GeneratingView progress={state.progress} />}

      {state.phase === 'error' && <ErrorView code={state.code} message={state.message} />}

      {state.phase === 'proposed' && (
        <>
          <div style={S.rationale}>{state.patch.rationale || 'Proposed edit'}</div>
          <div style={S.pills}>
            <span style={S.pill}>{state.patch.kind}</span>
            <DiskPill state={state} />
            <TierPill tiers={state.tiers} />
            {state.stack > 1 && (
              <span style={S.pill} title="Refinements stack on the previous preview.">
                {state.stack} previews stacked
              </span>
            )}
            {state.usage && <UsagePill usage={state.usage} />}
          </div>
          {state.decisionError && <div style={S.error}>{state.decisionError}</div>}
          <DecisionBanner state={state} />
          <div style={S.diffScroll}>
            {state.patch.edits.map((edit, i) => (
              <EditDiff key={i} edit={edit} />
            ))}
          </div>
          {state.patch.shadowCss && (
            <details style={S.details}>
              <summary style={S.summary}>Preview CSS</summary>
              <pre style={S.pre}>{state.patch.shadowCss}</pre>
            </details>
          )}
        </>
      )}

      {(state.phase === 'ready' || state.phase === 'proposed' || state.phase === 'error') && (
        <>
          <ScopeToggle
            scope={state.scope ?? 'auto'}
            scopeInfo={state.scopeInfo}
            contextFiles={state.contextFiles}
            disabled={!submittable}
            onChange={onScopeChange}
          />
          <div style={S.inputRow}>
          <textarea
            ref={inputRef}
            style={S.input}
            rows={2}
            disabled={!submittable}
            placeholder={
              state.phase === 'proposed'
                ? 'Refine: "a bit more spacing"…'
                : 'Describe the change, e.g. "fix the mobile alignment"'
            }
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button style={S.primary} disabled={!submittable || !prompt.trim()} onClick={submit}>
            {state.phase === 'proposed' ? 'Refine' : 'Send'}
          </button>
          </div>
        </>
      )}

      {state.phase === 'proposed' && (
        <ActionFooter
          state={state}
          onRefine={onRefine}
          onPreview={onPreview}
          onAccept={onAccept}
          onReject={onReject}
          onDiscard={onDiscard}
        />
      )}

      <SettingsModal isOpen={showSettings} onClose={() => setShowSettings(false)} />
    </div>
  );
}
