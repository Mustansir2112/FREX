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

/** Writes a parked Route A patch to disk. */
export function flushPendingA(
  sessionId: string,
  pendingA: Map<string, PendingPatch>,
  sessions: SessionStore,
  journal: Journal,
  root: string,
): string | null {
  const parked = pendingA.get(sessionId);
  if (!parked) return null;
  const session = sessions.get(sessionId);
  if (!session) return null;
  journal.write(parked.turnId, sessionId, parked.rel, jail(root, parked.rel), parked.output, parked.baseHash);
  pendingA.delete(sessionId);
  syncSession(sessionId, parked.output, sessions);
  return parked.rel;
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
  noteForNextTurn(frame.sessionId, 'Your previous edit was accepted and is now part of the file.');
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
    noteForNextTurn(frame.sessionId, 'Your previous edit was rejected before it was written. The file was never changed.');
    if (frame.turnId !== '*') {
      return send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'turn.reverted', turnId: frame.turnId, files: [] });
    }
  }

  if (frame.turnId === '*') {
    const { reverted, refused } = journal.revertSession(frame.sessionId);
    if (reverted.length > 0) {
      const s = sessions.get(frame.sessionId);
      if (s) syncSession(frame.sessionId, fs.readFileSync(jail(root, s.anchor.file), 'utf8'), sessions);
      noteForNextTurn(frame.sessionId, 'All of your previous edits in this session were discarded. The file is back to its original state.');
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

  const entry = journal.get(frame.turnId);
  if (entry && entry.sessionId !== frame.sessionId) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'that turn belongs to a different session');
  }
  try {
    const reverted = journal.rollback(frame.turnId);
    const restored = fs.readFileSync(jail(root, reverted.file), 'utf8');
    syncSession(frame.sessionId, restored, sessions);
    noteForNextTurn(frame.sessionId, 'Your previous edit was rejected and has been reverted. The file is back to its prior state.');
    send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'turn.reverted', turnId: frame.turnId, files: [reverted.file] });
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
  sessions: SessionStore,
  journal: Journal,
  root: string,
): void {
  const parked = pendingA.get(frame.sessionId);
  if (!parked || parked.turnId !== frame.turnId) return;
  try {
    const rel = flushPendingA(frame.sessionId, pendingA, sessions, journal, root);
    if (!rel) return;
    send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'preview.disk',
      turnId: frame.turnId,
      files: [rel],
      tiers: [],
    });
  } catch (err) {
    if (err instanceof JournalError) {
      return sendError(ws, frame.id, err.code === 'FILE_CHANGED' ? 'FILE_CHANGED' : 'BAD_REQUEST', err.message);
    }
    throw err;
  }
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
      'add a Groq (GROQ_API_KEY) or Gemini (GEMINI_API_KEY) API key to ~/.frex/config.json or environment, then restart the daemon',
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
  inflight.set(frame.sessionId, controller);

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
        onDelta: (text) => send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'turn.delta', turnId, text }),
      },
      controller.signal,
    );
    turnId = outcome.turnId;

    send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'turn.patch',
      turnId: outcome.turnId,
      patch: outcome.patch,
      route: outcome.route,
    });

    if (outcome.route === 'A' && outcome.patch.shadowCss) {
      pendingA.set(session.id, {
        turnId: outcome.turnId,
        rel: session.anchor.file,
        output: outcome.output,
        baseHash: outcome.baseHash,
      });
      send(ws, {
        v: PROTOCOL_VERSION,
        id: frame.id,
        t: 'preview.css',
        turnId: outcome.turnId,
        css: outcome.patch.shadowCss,
      });
    }

    if (outcome.route === 'B') {
      const rel = session.anchor.file;
      const abs = jail(opts.root, rel);
      journal.write(outcome.turnId, session.id, rel, abs, outcome.output, outcome.baseHash);
      syncSession(session.id, outcome.output, sessions);
      send(ws, {
        v: PROTOCOL_VERSION,
        id: frame.id,
        t: 'preview.disk',
        turnId: outcome.turnId,
        files: [rel],
        tiers: outcome.tiers,
      });
    }

    send(ws, {
      v: PROTOCOL_VERSION,
      id: frame.id,
      t: 'turn.done',
      turnId: outcome.turnId,
      usage: outcome.usage,
    });
    log(
      `[frex] turn ${outcome.turnId.slice(0, 8)} ${outcome.patch.kind} route ${outcome.route} ` +
        `in=${outcome.usage.inputTokens} cached=${outcome.usage.cacheReadTokens}`,
    );
  } catch (err) {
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
