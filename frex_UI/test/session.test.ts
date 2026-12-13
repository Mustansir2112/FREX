import { describe, it, expect } from 'vitest';
import type { Selection, ServerFrame } from 'frex-shared';
import {
  reduce,
  initialState,
  canSubmit,
  cacheHitRate,
  hasPendingPreview,
  isRestorable,
  type SessionState,
} from '../lib/session.js';
import { lineDiff, diffStats } from '../lib/diff.js';

const selection: Selection = {
  anchor: { id: 'c8563719', file: 'src/Modal.tsx', line: 52, col: 9, tag: 'footer' },
  rect: { x: 0, y: 0, w: 1, h: 1 },
  computed: {},
  domSketch: '',
  ancestors: [],
  domTag: 'footer',
};
const range = { file: 'src/Modal.tsx', startLine: 52, startCol: 9, endLine: 55, endCol: 18, text: '<footer/>' };
const patch = {
  edits: [{ file: 'src/Modal.tsx', search: '<footer className="flex">', replace: '<footer className="flex justify-end">' }],
  shadowCss: 'justify-content: flex-end;',
  rationale: 'Right-aligns.',
  kind: 'cosmetic' as const,
};
const usage = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 900, cacheWriteTokens: 0 };
const f = (frame: Record<string, unknown>) => ({ type: 'frame' as const, frame: { v: 1, ...frame } as ServerFrame });

/** Drive the reducer through a list of events. */
const run = (...events: Parameters<typeof reduce>[1][]) => events.reduce(reduce, initialState as SessionState);

const toReady = [
  { type: 'picked' as const, selection, requestId: 'o1' },
  f({ id: 'o1', t: 'session.ok', sessionId: 'S', range, profile: {} }),
];
const toProposed = [
  ...toReady,
  { type: 'submit' as const, prompt: 'right-align', requestId: 't1' },
  f({ id: 't1', t: 'turn.patch', turnId: 'T', patch, route: 'B' }),
];

describe('happy path', () => {
  it('picking opens a session', () => {
    expect(run(toReady[0]!).phase).toBe('opening');
  });

  it('session.ok makes it ready', () => {
    const s = run(...toReady);
    expect(s.phase).toBe('ready');
    if (s.phase === 'ready') expect(s.sessionId).toBe('S');
  });

  it('submit starts generating', () => {
    expect(run(...toReady, { type: 'submit', prompt: 'x', requestId: 't1' }).phase).toBe('generating');
  });

  it('deltas accumulate as progress', () => {
    const s = run(
      ...toReady,
      { type: 'submit', prompt: 'x', requestId: 't1' },
      f({ id: 't1', t: 'turn.delta', turnId: '', text: 'think' }),
      f({ id: 't1', t: 'turn.delta', turnId: '', text: 'ing' }),
    );
    expect(s.phase === 'generating' && s.progress).toBe('thinking');
  });

  it('turn.patch proposes', () => {
    const s = run(...toProposed);
    expect(s.phase).toBe('proposed');
    if (s.phase === 'proposed') expect(s.patch.kind).toBe('cosmetic');
  });

  it('turn.done attaches usage', () => {
    const s = run(...toProposed, f({ id: 't1', t: 'turn.done', turnId: 'T', usage }));
    expect(s.phase === 'proposed' && s.usage).toEqual(usage);
  });
});

describe('stale frames must not clobber newer state', () => {
  it('ignores session.ok for a request we are not waiting on', () => {
    // User picked A, then picked B before A's session.ok arrived.
    const s = run(
      { type: 'picked', selection, requestId: 'old' },
      { type: 'picked', selection, requestId: 'new' },
      f({ id: 'old', t: 'session.ok', sessionId: 'STALE', range, profile: {} }),
    );
    expect(s.phase).toBe('opening');
  });

  it('ignores a patch from a superseded turn', () => {
    const s = run(
      ...toReady,
      { type: 'submit', prompt: 'first', requestId: 't1' },
      { type: 'submit', prompt: 'second', requestId: 't2' },
      f({ id: 't1', t: 'turn.patch', turnId: 'OLD', patch, route: 'B' }),
    );
    expect(s.phase).toBe('generating');
    expect(s.phase === 'generating' && s.prompt).toBe('second');
  });

  it('ignores deltas from a superseded turn', () => {
    const s = run(
      ...toReady,
      { type: 'submit', prompt: 'first', requestId: 't1' },
      { type: 'submit', prompt: 'second', requestId: 't2' },
      f({ id: 't1', t: 'turn.delta', turnId: '', text: 'STALE' }),
    );
    expect(s.phase === 'generating' && s.progress).toBe('');
  });

  it('ignores turn.done for a different turn', () => {
    const s = run(...toProposed, f({ id: 'x', t: 'turn.done', turnId: 'OTHER', usage }));
    expect(s.phase === 'proposed' && s.usage).toBeNull();
  });

  it('ignores an error for a request we are not waiting on', () => {
    const s = run(...toReady, f({ id: 'unrelated', t: 'error', code: 'LLM_FAILED', message: 'x' }));
    expect(s.phase).toBe('ready');
  });
});

describe('errors', () => {
  it('an error while generating keeps the session, so the user can retry', () => {
    const s = run(
      ...toReady,
      { type: 'submit', prompt: 'x', requestId: 't1' },
      f({ id: 't1', t: 'error', code: 'LLM_FAILED', message: 'declined' }),
    );
    expect(s.phase).toBe('error');
    expect(s.phase === 'error' && s.sessionId).toBe('S');
    expect(canSubmit(s)).toBe(true);
  });

  it('an error while opening has no session to retry against', () => {
    const s = run(toReady[0]!, f({ id: 'o1', t: 'error', code: 'JAIL_VIOLATION', message: 'x' }));
    expect(s.phase).toBe('error');
    expect(canSubmit(s)).toBe(false);
  });

  it('a submit after an error resumes generating', () => {
    const s = run(
      ...toReady,
      { type: 'submit', prompt: 'x', requestId: 't1' },
      f({ id: 't1', t: 'error', code: 'LLM_FAILED', message: 'x' }),
      { type: 'submit', prompt: 'try again', requestId: 't2' },
    );
    expect(s.phase).toBe('generating');
  });

  it('losing the transport mid-turn is an error, not a silent hang', () => {
    const s = run(...toReady, { type: 'submit', prompt: 'x', requestId: 't1' }, { type: 'transport-lost' });
    expect(s.phase === 'error' && s.code).toBe('TRANSPORT');
  });

  it('losing the transport while idle-ready changes nothing', () => {
    expect(run(...toReady, { type: 'transport-lost' }).phase).toBe('ready');
  });
});

describe('guards', () => {
  it('an empty prompt does not submit', () => {
    expect(run(...toReady, { type: 'submit', prompt: '   ', requestId: 't1' }).phase).toBe('ready');
  });

  it('submit is ignored while still opening', () => {
    expect(run(toReady[0]!, { type: 'submit', prompt: 'x', requestId: 't1' }).phase).toBe('opening');
  });

  it('refine returns to the prompt box keeping the session', () => {
    const s = run(...toProposed, { type: 'refine' });
    expect(s.phase).toBe('ready');
    expect(s.phase === 'ready' && s.sessionId).toBe('S');
  });

  it('a follow-up submit from proposed is a refinement in the same session', () => {
    const s = run(...toProposed, { type: 'submit', prompt: 'a bit more', requestId: 't2' });
    expect(s.phase === 'generating' && s.sessionId).toBe('S');
  });

  it('dismiss resets everything', () => {
    expect(run(...toProposed, { type: 'dismiss' })).toEqual(initialState);
  });
});

describe('cacheHitRate', () => {
  it('reports the cached share of input', () => {
    expect(cacheHitRate(usage)).toBeCloseTo(0.9);
  });

  it('is null without usage', () => {
    expect(cacheHitRate(null)).toBeNull();
  });

  it('is null when there were no input tokens', () => {
    expect(cacheHitRate({ inputTokens: 0, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeNull();
  });
});

describe('lineDiff', () => {
  it('marks an unchanged line as same', () => {
    expect(lineDiff('a', 'a')).toEqual([{ kind: 'same', text: 'a' }]);
  });

  it('shows a modified line as a delete plus an add', () => {
    const d = lineDiff('<footer className="flex">', '<footer className="flex justify-end">');
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
  });

  it('keeps unchanged context around a change', () => {
    const d = lineDiff('a\nb\nc', 'a\nB\nc');
    expect(d.map((l) => l.kind)).toEqual(['same', 'del', 'add', 'same']);
  });

  it('handles pure insertion', () => {
    expect(diffStats(lineDiff('a\nc', 'a\nb\nc'))).toEqual({ added: 1, removed: 0 });
  });

  it('handles pure deletion', () => {
    expect(diffStats(lineDiff('a\nb\nc', 'a\nc'))).toEqual({ added: 0, removed: 1 });
  });

  it('does not report CRLF-only differences as changes', () => {
    // On Windows the file is CRLF and the model emits LF. Without normalizing,
    // every line would render as changed and hide the real edit.
    expect(diffStats(lineDiff('a\r\nb', 'a\nb'))).toEqual({ added: 0, removed: 0 });
  });
});


// ---------------------------------------------------------------------------
// Phase 6 — Route B previews on disk

const onDisk = [...toProposed, f({ id: 't1', t: 'preview.disk', turnId: 'T', files: ['src/Modal.tsx'], tiers: [1] })];
const proposed = (s: SessionState) => {
  if (s.phase !== 'proposed') throw new Error(`expected proposed, got ${s.phase}`);
  return s;
};

describe('preview on disk', () => {
  it('preview.disk marks the turn applied and grows the stack', () => {
    const s = proposed(run(...onDisk));
    expect(s.applied).toBe(true);
    expect(s.tiers).toEqual([1]);
    expect(s.stack).toBe(1);
    expect(hasPendingPreview(s)).toBe(true);
  });

  it('a duplicate preview.disk does not double-count', () => {
    const s = proposed(run(...onDisk, f({ id: 't1', t: 'preview.disk', turnId: 'T', files: [], tiers: [1] })));
    expect(s.stack).toBe(1);
  });

  it('preview.disk for another turn is ignored', () => {
    const s = proposed(run(...toProposed, f({ id: 'x', t: 'preview.disk', turnId: 'OTHER', files: [], tiers: [1] })));
    expect(s.applied).toBe(false);
  });

  it('a refinement carries the stack forward — previews stack on disk', () => {
    const s = proposed(
      run(
        ...onDisk,
        { type: 'submit', prompt: 'more', requestId: 't2' },
        f({ id: 't2', t: 'turn.patch', turnId: 'T2', patch, route: 'B' }),
        f({ id: 't2', t: 'preview.disk', turnId: 'T2', files: [], tiers: [2] }),
      ),
    );
    expect(s.stack).toBe(2);
    expect(s.tiers).toEqual([2]);
  });
});

describe('accept', () => {
  it('accepting then committed empties the stack', () => {
    const s = proposed(run(...onDisk, { type: 'accept', requestId: 'a1' }, f({ id: 'a1', t: 'turn.committed', turnId: 'T', files: [] })));
    expect(s.decision).toBe('accepted');
    expect(s.stack).toBe(0);
    expect(hasPendingPreview(s)).toBe(false);
  });

  it('cannot accept with nothing on disk', () => {
    expect(proposed(run(...toProposed, { type: 'accept', requestId: 'a1' })).decision).toBeNull();
  });

  it('a committed frame for a different request is ignored', () => {
    const s = proposed(run(...onDisk, { type: 'accept', requestId: 'a1' }, f({ id: 'zz', t: 'turn.committed', turnId: 'T', files: [] })));
    expect(s.decision).toBe('accepting');
  });
});

describe('reject', () => {
  it('reverting one step decrements the stack', () => {
    const s = proposed(run(...onDisk, { type: 'reject', requestId: 'r1' }, f({ id: 'r1', t: 'turn.reverted', turnId: 'T', files: [] })));
    expect(s.decision).toBe('rejected');
    expect(s.applied).toBe(false);
    expect(s.stack).toBe(0);
  });

  it('a refused reject (FILE_CHANGED) leaves the proposal intact with the reason', () => {
    // The developer edited the file after the preview. Nothing was reverted,
    // so the UI must not pretend it was.
    const s = proposed(
      run(
        ...onDisk,
        { type: 'reject', requestId: 'r1' },
        f({ id: 'r1', t: 'error', code: 'FILE_CHANGED', message: 'src/Modal.tsx was modified after FREX wrote it' }),
      ),
    );
    expect(s.decision).toBeNull();
    expect(s.applied).toBe(true);
    expect(s.stack).toBe(1);
    expect(s.decisionError).toMatch(/modified after FREX wrote it/);
  });

  it('cannot reject a preview that is not on disk', () => {
    expect(proposed(run(...toProposed, { type: 'reject', requestId: 'r1' })).decision).toBeNull();
  });
});

describe('discard all', () => {
  it('discarding empties a stacked session', () => {
    const s = proposed(
      run(
        ...onDisk,
        { type: 'submit', prompt: 'more', requestId: 't2' },
        f({ id: 't2', t: 'turn.patch', turnId: 'T2', patch, route: 'B' }),
        f({ id: 't2', t: 'preview.disk', turnId: 'T2', files: [], tiers: [1] }),
        { type: 'discard', requestId: 'd1' },
        f({ id: 'd1', t: 'turn.reverted', turnId: '*', files: [] }),
      ),
    );
    expect(s.decision).toBe('discarded');
    expect(s.stack).toBe(0);
  });
});

describe('in-flight decisions block conflicting actions', () => {
  it('no second decision while one is in flight', () => {
    const s = proposed(run(...onDisk, { type: 'accept', requestId: 'a1' }, { type: 'reject', requestId: 'r1' }));
    expect(s.decision).toBe('accepting');
    expect(s.decisionRequestId).toBe('a1');
  });

  it('no refinement while a decision is in flight', () => {
    const s = run(...onDisk, { type: 'reject', requestId: 'r1' }, { type: 'submit', prompt: 'x', requestId: 't9' });
    expect(s.phase).toBe('proposed');
    expect(canSubmit(s)).toBe(false);
  });

  it('losing the transport mid-decision reports it without claiming success', () => {
    const s = proposed(run(...onDisk, { type: 'accept', requestId: 'a1' }, { type: 'transport-lost' }));
    expect(s.decision).toBeNull();
    expect(s.stack).toBe(1);
    expect(s.decisionError).toMatch(/not changed/);
  });
});

describe('restore across a page reload', () => {
  it('a proposal with a preview on disk is restorable', () => {
    expect(isRestorable(run(...onDisk))).toBe(true);
  });

  it('nothing on disk means nothing worth restoring', () => {
    expect(isRestorable(run(...toProposed))).toBe(false);
    expect(isRestorable(run(...toReady))).toBe(false);
  });

  it('an in-flight decision is not restorable — its outcome is unknown', () => {
    expect(isRestorable(run(...onDisk, { type: 'accept', requestId: 'a1' }))).toBe(false);
  });

  it('restore rehydrates onto a blank slate', () => {
    const saved = run(...onDisk);
    const s = proposed(reduce(initialState, { type: 'restore', state: saved }));
    expect(s.turnId).toBe('T');
    expect(s.stack).toBe(1);
  });

  it('restore never overwrites live state', () => {
    const saved = run(...onDisk);
    expect(reduce(run(...toReady), { type: 'restore', state: saved }).phase).toBe('ready');
  });

  it('restore ignores an unrestorable snapshot', () => {
    expect(reduce(initialState, { type: 'restore', state: run(...toReady) })).toEqual(initialState);
  });
});

describe('Route A — a CSS preview is a real pending change', () => {
  const toPreviewA = [
    ...toReady,
    { type: 'submit' as const, prompt: 'right-align', requestId: 't1' },
    f({ id: 't1', t: 'turn.patch', turnId: 'T', patch, route: 'A' }),
    f({ id: 't1', t: 'preview.css', turnId: 'T', css: 'justify-content: flex-end;' }),
  ];

  it('preview.css attaches the css without touching the disk stack', () => {
    const s = run(...toPreviewA);
    expect(s.phase).toBe('proposed');
    if (s.phase !== 'proposed') return;
    expect(s.css).toBe('justify-content: flex-end;');
    expect(s.applied).toBe(false);
    expect(s.stack).toBe(0);
  });

  it('css for a superseded turn is ignored', () => {
    const s = run(...toPreviewA, f({ id: 't1', t: 'preview.css', turnId: 'OTHER', css: 'color: red;' }));
    if (s.phase === 'proposed') expect(s.css).toBe('justify-content: flex-end;');
  });

  it('accept is reachable even though nothing is on disk', () => {
    const s = run(...toPreviewA, { type: 'accept', requestId: 'a1' });
    if (s.phase === 'proposed') expect(s.decision).toBe('accepting');
  });

  it('reject is reachable for a css-only preview', () => {
    const s = run(...toPreviewA, { type: 'reject', requestId: 'r1' });
    if (s.phase === 'proposed') expect(s.decision).toBe('rejecting');
  });

  it('discard is reachable for a css-only preview', () => {
    const s = run(...toPreviewA, { type: 'discard', requestId: 'd1' });
    if (s.phase === 'proposed') expect(s.decision).toBe('discarding');
  });

  it('closing must discard it — the page looks changed', () => {
    expect(hasPendingPreview(run(...toPreviewA))).toBe(true);
  });

  it('accepting clears the css: the real edit replaces the approximation', () => {
    const s = run(
      ...toPreviewA,
      { type: 'accept', requestId: 'a1' },
      f({ id: 'a1', t: 'turn.committed', turnId: 'T', files: ['src/Modal.tsx'] }),
    );
    if (s.phase === 'proposed') {
      expect(s.decision).toBe('accepted');
      expect(s.css).toBeNull();
    }
  });

  it('rejecting clears the css and reports nothing reverted', () => {
    const s = run(
      ...toPreviewA,
      { type: 'reject', requestId: 'r1' },
      f({ id: 'r1', t: 'turn.reverted', turnId: 'T', files: [] }),
    );
    if (s.phase === 'proposed') {
      expect(s.decision).toBe('rejected');
      expect(s.css).toBeNull();
    }
  });

  it('escalating to a disk write replaces the css preview', () => {
    const s = run(...toPreviewA, f({ id: 't1', t: 'preview.disk', turnId: 'T', files: ['src/Modal.tsx'], tiers: [1] }));
    if (s.phase === 'proposed') {
      expect(s.css).toBeNull();
      expect(s.applied).toBe(true);
      expect(s.stack).toBe(1);
    }
  });
});

describe('multi-file context and scope selection', () => {
  it('defaults scope to instance when shared component can scope to instance', () => {
    const s = run(
      { type: 'picked', selection, requestId: 'o1' },
      f({
        id: 'o1',
        t: 'session.ok',
        sessionId: 'S',
        range,
        profile: {},
        contextFiles: ['src/components/Button.tsx', 'src/pages/Pricing.tsx'],
        scopeInfo: {
          canScopeToInstance: true,
          instanceTargetFile: 'src/pages/Pricing.tsx',
          globalTargetFile: 'src/components/Button.tsx',
          usageCount: 3,
          sampleUsageFiles: ['src/pages/Pricing.tsx'],
        },
      }),
    );
    expect(s.phase).toBe('ready');
    if (s.phase === 'ready') {
      expect(s.scope).toBe('instance');
      expect(s.contextFiles?.length).toBe(2);
      expect(s.scopeInfo?.usageCount).toBe(3);
    }
  });

  it('set-scope toggles between instance and global and survives submit/patch/refine', () => {
    const s = run(
      ...toReady,
      { type: 'set-scope', scope: 'global' },
      { type: 'submit', prompt: 'make button blue', requestId: 't1' },
      f({ id: 't1', t: 'turn.patch', turnId: 'T', patch, route: 'A' }),
      f({ id: 't1', t: 'preview.css', turnId: 'T', css: 'color: blue;', instanceScoped: false }),
      { type: 'refine' },
    );
    expect(s.phase).toBe('ready');
    if (s.phase === 'ready') {
      expect(s.scope).toBe('global');
    }
  });

  it('turn.committed clears applied and rejecting a CSS preview preserves earlier disk stack', () => {
    const committed = run(
      ...toProposed,
      f({ id: 't1', t: 'preview.disk', turnId: 'T', files: ['src/Modal.tsx'], tiers: [1] }),
      { type: 'accept', requestId: 'a1' },
      f({ id: 'a1', t: 'turn.committed', turnId: 'T', files: ['src/Modal.tsx'] }),
    );
    if (committed.phase === 'proposed') {
      expect(committed.applied).toBe(false);
      expect(committed.stack).toBe(0);
    }

    const stackedCssReverted = run(
      ...toProposed,
      f({ id: 't1', t: 'preview.disk', turnId: 'T', files: ['src/Modal.tsx'], tiers: [1] }),
      { type: 'submit', prompt: 'now make red', requestId: 't2' },
      f({ id: 't2', t: 'turn.patch', turnId: 'T2', patch, route: 'A' }),
      f({ id: 't2', t: 'preview.css', turnId: 'T2', css: 'color: red;' }),
      { type: 'reject', requestId: 'r2' },
      f({ id: 'r2', t: 'turn.reverted', turnId: 'T2', files: [] }),
    );
    if (stackedCssReverted.phase === 'proposed') {
      expect(stackedCssReverted.stack).toBe(1);
      expect(stackedCssReverted.applied).toBe(true);
    }
  });

  it('explicit turn.preview authorization transitions through previewing to applied on disk', () => {
    const previewing = run(...toProposed, { type: 'preview', requestId: 'p1' });
    expect(previewing.phase).toBe('proposed');
    if (previewing.phase === 'proposed') {
      expect(previewing.decision).toBe('previewing');
      expect(previewing.applied).toBe(false);
    }

    const applied = reduce(previewing, f({ id: 'p1', t: 'preview.disk', turnId: 'T', files: ['src/Modal.tsx'], tiers: [1] }));
    if (applied.phase === 'proposed') {
      expect(applied.decision).toBeNull();
      expect(applied.applied).toBe(true);
      expect(applied.stack).toBe(1);
    }
  });
});
