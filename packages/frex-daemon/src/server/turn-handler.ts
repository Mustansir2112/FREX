/**
 * Turn lifecycle handlers: submissions, approvals, rejections, and preview escalation.
 */
import fs from 'node:fs';
import type { WebSocket } from 'ws';
import { PROTOCOL_VERSION, type ClientFrame } from 'frex-shared';
import { jail, JailViolation } from '../fsjail.js';
import { Journal, JournalError } from '../journal/index.js';
import type { SessionStore } from '../sessions.js';
import { noteForNextTurn, runTurn, TurnError } from '../turn/index.js';
import { syncSession } from './session-handler.js';
import { send, sendError } from './transport.js';
import type { DaemonOptions, PendingPatch } from './types.js';

/** Writes a parked (unapplied Route A or Route B) patch atomically to disk. */
export function flushPendingPatch(
  sessionId: string,
  pendingA: Map<string, PendingPatch>,
  sessions: SessionStore,
  journal: Journal,
  root: string,
): { files: string[]; patch: PendingPatch } | null {
  const parked = pendingA.get(sessionId);
  if (!parked) return null;
  const session = sessions.get(sessionId);
  if (!session) return null;

  const batch = parked.files.map((pf) => ({
    rel: pf.rel,
    abs: jail(root, pf.rel),
    content: pf.output,
    expectedSha1: pf.baseHash,
  }));

  journal.writeBatch(parked.turnId, sessionId, batch);

  const writtenFiles = parked.files.map((pf) => pf.rel);
  const synced = parked.files.map((pf) => ({ rel: pf.rel, content: pf.output }));
  pendingA.delete(sessionId);
  syncSession(sessionId, synced, sessions);
  return { files: writtenFiles, patch: parked };
}

/** Backward-compatible wrapper alias. */
export function flushPendingA(
  sessionId: string,
  pendingA: Map<string, PendingPatch>,
  sessions: SessionStore,
  journal: Journal,
  root: string,
): string[] {
  return flushPendingPatch(sessionId, pendingA, sessions, journal, root)?.files ?? [];
}

/** Explicit authorization handler for applying a reviewed Route B patch to disk for HMR preview. */
export function handleTurnPreview(
  ws: WebSocket,
  frame: Extract<ClientFrame, { t: 'turn.preview' }>,
  pendingA: Map<string, PendingPatch>,
  sessions: SessionStore,
  journal: Journal,
  root: string,
): void {
  const session = sessions.get(frame.sessionId);
  if (!session) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'unknown or expired session');
  }

  // Idempotent guard: if this turn was already written to disk, acknowledge without re-writing.
  const existing = journal.getAll(frame.turnId);
  if (existing.length > 0 && existing.every((e) => e.sessionId === frame.sessionId)) {
    return send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'preview.disk',
      turnId: frame.turnId,
      files: [...new Set(existing.map((e) => e.file))],
      tiers: [],
    });
  }

  const parked = pendingA.get(frame.sessionId);
  if (!parked || parked.turnId !== frame.turnId) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'no pending review matches that turn');
  }

  try {
    const flushed = flushPendingPatch(frame.sessionId, pendingA, sessions, journal, root);
    if (!flushed) {
      return sendError(ws, frame.id, 'BAD_REQUEST', 'no pending review matches that turn');
    }
    send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'preview.disk',
      turnId: frame.turnId,
      files: flushed.files,
      tiers: flushed.patch.tiers,
    });
  } catch (err) {
    if (err instanceof JournalError) {
      return sendError(ws, frame.id, err.code === 'FILE_CHANGED' ? 'FILE_CHANGED' : 'BAD_REQUEST', err.message);
    }
    if (err instanceof JailViolation) {
      return sendError(ws, frame.id, 'JAIL_VIOLATION', 'path is outside the project');
    }
    throw err;
  }
}

export function handleAccept(
  ws: WebSocket,
  frame: Extract<ClientFrame, { t: 'turn.accept' }>,
  pendingA: Map<string, PendingPatch>,
  sessions: SessionStore,
  journal: Journal,
  root: string,
): void {
  try {
    flushPendingA(frame.sessionId, pendingA, sessions, journal, root);
  } catch (err) {
    if (err instanceof JournalError) {
      return sendError(ws, frame.id, err.code === 'FILE_CHANGED' ? 'FILE_CHANGED' : 'BAD_REQUEST', err.message);
    }
    throw err;
  }
  const committed = journal.commitSession(frame.sessionId);
  if (committed.length === 0) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'nothing to accept for this session');
  }
  noteForNextTurn(frame.sessionId, 'Your previous edit was accepted and is now part of the codebase.');
  send(ws, {
    v: PROTOCOL_VERSION,
    id: frame.id,
    t: 'turn.committed',
    turnId: frame.turnId,
    files: [...new Set(committed.map((e) => e.file))],
  });
}

export function handleReject(
  ws: WebSocket,
  frame: Extract<ClientFrame, { t: 'turn.reject' }>,
  pendingA: Map<string, PendingPatch>,
  sessions: SessionStore,
  journal: Journal,
  root: string,
): void {
  const parked = pendingA.get(frame.sessionId);
  if (parked && (frame.turnId === parked.turnId || frame.turnId === '*')) {
    pendingA.delete(frame.sessionId);
    noteForNextTurn(frame.sessionId, 'Your previous edit was rejected before it was written. No files were changed.');
    if (frame.turnId !== '*') {
      return send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'turn.reverted', turnId: frame.turnId, files: [] });
    }
  }

  if (frame.turnId === '*') {
    const { reverted, refused } = journal.revertSession(frame.sessionId);
    if (reverted.length > 0) {
      const uniqueFiles = [...new Set(reverted.map((e) => e.file))];
      const synced = uniqueFiles.map((rel) => ({
        rel,
        content: fs.readFileSync(jail(root, rel), 'utf8'),
      }));
      syncSession(frame.sessionId, synced, sessions);
      noteForNextTurn(frame.sessionId, 'All of your previous edits in this session were discarded. Files are back to their original state.');
    }
    if (refused) {
      return sendError(ws, frame.id, 'FILE_CHANGED', refused.reason);
    }
    return send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'turn.reverted',
      turnId: '*',
      files: [...new Set(reverted.map((e) => e.file))],
    });
  }

  const entries = journal.getAll(frame.turnId);
  if (entries.some((e) => e.sessionId !== frame.sessionId)) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'that turn belongs to a different session');
  }
  try {
    const revertedEntries = journal.rollbackTurn(frame.turnId);
    const uniqueFiles = [...new Set(revertedEntries.map((e) => e.file))];
    const synced = uniqueFiles.map((rel) => ({
      rel,
      content: fs.readFileSync(jail(root, rel), 'utf8'),
    }));
    syncSession(frame.sessionId, synced, sessions);
    noteForNextTurn(frame.sessionId, 'Your previous edit was rejected and has been reverted. Files are back to their prior state.');
    send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'turn.reverted', turnId: frame.turnId, files: uniqueFiles });
  } catch (err) {
    if (err instanceof JournalError) {
      return sendError(ws, frame.id, err.code === 'FILE_CHANGED' ? 'FILE_CHANGED' : 'BAD_REQUEST', err.message);
    }
    throw err;
  }
}

export function handlePreviewLost(
  ws: WebSocket,
  frame: Extract<ClientFrame, { t: 'preview.lost' }>,
  pendingA: Map<string, PendingPatch>,
  _sessions: SessionStore,
  _journal: Journal,
  _root: string,
): void {
  const parked = pendingA.get(frame.sessionId);
  if (!parked || parked.turnId !== frame.turnId) return;
  // Fail closed: NEVER silently escalate a detached Route A CSS preview into a disk write.
  // Notify the client so the developer can choose Accept, Reject, or Reselect.
  send(ws, {
    v: PROTOCOL_VERSION,
    id: frame.id,
    t: 'notice',
    kind: 'preview-lost',
    detail:
      'Preview target disappeared from the DOM during detached CSS preview. Disk files remain unchanged; click Accept to apply or Reject/Reselect.',
  });
}

export async function handleTurnSubmit(
  ws: WebSocket,
  frame: Extract<ClientFrame, { t: 'turn.submit' }>,
  opts: DaemonOptions,
  sessions: SessionStore,
  journal: Journal,
  inflight: Map<string, AbortController>,
  pendingA: Map<string, PendingPatch>,
  log: (msg: string) => void,
): Promise<void> {
  if (!opts.provider) {
    return sendError(
      ws,
      frame.id,
      'NO_API_KEY',
      'No AI provider API key is configured. Click ⚙️ Settings in the FREX bar to add your key.',
    );
  }
  const session = sessions.get(frame.sessionId);
  if (!session) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'unknown or expired session');
  }
  if (typeof frame.prompt !== 'string' || frame.prompt.trim().length === 0) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'prompt is empty');
  }

  inflight.get(frame.sessionId)?.abort();
  const controller = new AbortController();
  const myLease = sessions.bumpLease(session.id);
  const isStale = () => controller.signal.aborted || !sessions.isLeaseCurrent(session.id, myLease);
  inflight.set(frame.sessionId, controller);

  if (pendingA.has(session.id)) {
    pendingA.delete(session.id);
    noteForNextTurn(
      session.id,
      'Your previous proposal was not written to disk; files remain at their prior bytes. Base your next edit on the current files.',
    );
  }

  let turnId = '';
  try {
    const outcome = await runTurn(
      session,
      frame.prompt,
      {
        root: opts.root,
        provider: opts.provider,
        model: opts.model ?? 'llama-3.3-70b-versatile',
        effort: opts.effort ?? 'high',
        sessions,
      },
      {
        onDelta: (text) => {
          if (!isStale()) send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'turn.delta', turnId, text });
        },
      },
      controller.signal,
      frame.scope ?? 'auto',
    );
    if (isStale()) return;
    turnId = outcome.turnId;

    send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'turn.patch',
      turnId: outcome.turnId,
      patch: outcome.patch,
      route: outcome.route,
      tiers: outcome.tiers,
      instanceScoped: outcome.instanceScoped,
    });

    pendingA.set(session.id, {
      turnId: outcome.turnId,
      route: outcome.route,
      tiers: outcome.tiers,
      files: outcome.fileOutputs.map((fo) => ({
        rel: fo.file,
        output: fo.after,
        baseHash: fo.baseHash,
      })),
    });

    if (outcome.route === 'A' && outcome.patch.shadowCss) {
      send(ws, {
        v: PROTOCOL_VERSION,
        id: frame.id,
        t: 'preview.css',
        turnId: outcome.turnId,
        css: outcome.patch.shadowCss,
        instanceScoped: outcome.instanceScoped,
      });
    }
    // Note: Route B proposals remain parked in pendingA (disk untouched) until
    // the client explicitly sends `turn.preview` (HMR staged preview) or `turn.accept`.

    send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'turn.done',
      turnId: outcome.turnId,
      usage: outcome.usage,
    });
    log(
      `[frex] turn ${outcome.turnId.slice(0, 8)} ${outcome.patch.kind} route ${outcome.route} ` +
        `files=${outcome.fileOutputs.length} in=${outcome.usage.inputTokens} cached=${outcome.usage.cacheReadTokens}`,
    );
  } catch (err) {
    if (isStale()) return;
    if (err instanceof TurnError) {
      sendError(ws, frame.id, err.code, err.message);
    } else if (err instanceof JournalError) {
      sendError(ws, frame.id, err.code === 'FILE_CHANGED' ? 'FILE_CHANGED' : 'BAD_REQUEST', err.message);
    } else if (err instanceof JailViolation) {
      sendError(ws, frame.id, 'JAIL_VIOLATION', 'path is outside the project');
    } else {
      sendError(ws, frame.id, 'LLM_FAILED', err instanceof Error ? err.message : String(err));
    }
  } finally {
    if (inflight.get(frame.sessionId) === controller) inflight.delete(frame.sessionId);
  }
}
