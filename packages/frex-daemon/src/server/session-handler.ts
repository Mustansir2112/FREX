/**
 * Session lifecycle and anchor resolution handlers.
 */
import fs from 'node:fs';
import type { WebSocket } from 'ws';
import { isAnchor, PROTOCOL_VERSION, type ClientFrame } from 'frex-shared';
import { buildComponentContext } from '../context/index.js';
import { jail, JailViolation } from '../fsjail.js';
import { resolve as resolveAnchor, reanchor } from '../resolver.js';
import { hashSource, type SessionStore } from '../sessions.js';
import { sniffCached } from '../sniffer/index.js';
import { send, sendError } from './transport.js';

export function handleSessionOpen(
  ws: WebSocket,
  frame: Extract<ClientFrame, { t: 'session.open' }>,
  root: string,
  sessions: SessionStore,
  log: (msg: string) => void,
): void {
  const selection = frame.selection;
  if (!selection || !isAnchor(selection.anchor)) {
    return sendError(ws, frame.id, 'BAD_REQUEST', 'selection.anchor is malformed');
  }

  const anchor = selection.anchor;
  if (!anchor.file || anchor.id.startsWith('synthetic')) {
    return sendError(
      ws,
      frame.id,
      'ANCHOR_NOT_FOUND',
      `Element <${anchor.tag}> has no source anchor. Ensure frex() plugin is added to your vite.config.ts to enable source editing.`,
    );
  }

  let abs: string;
  try {
    abs = jail(root, anchor.file);
  } catch (err) {
    if (err instanceof JailViolation) {
      log(`[frex] JAIL VIOLATION: ${err.requested}`);
      return sendError(ws, frame.id, 'JAIL_VIOLATION', 'path is outside the project');
    }
    throw err;
  }

  let source: string;
  try {
    source = fs.readFileSync(abs, 'utf8');
  } catch {
    return sendError(ws, frame.id, 'ANCHOR_NOT_FOUND', `cannot read ${anchor.file}`);
  }

  const resolved = resolveAnchor(source, anchor.file, anchor);
  if (!resolved) {
    return sendError(ws, frame.id, 'ANCHOR_NOT_FOUND', `no JSX element matches ${anchor.tag} in ${anchor.file}`);
  }
  if (resolved.tier > 1) {
    log(`[frex] anchor ${anchor.id} resolved via tier ${resolved.tier}${resolved.drifted ? ' (drifted)' : ''}`);
  }

  const profile = sniffCached(root, { targetFile: anchor.file });
  const ctx = buildComponentContext(root, selection, resolved.range);
  const fileHashes: Record<string, string> = {
    [anchor.file]: hashSource(source),
  };
  for (const rel of ctx.relatedFiles) {
    fileHashes[rel.path] = hashSource(rel.content);
  }

  const session = sessions.open({
    anchor,
    selection,
    range: resolved.range,
    profile,
    sourceHash: hashSource(source),
    fileHashes,
    contextFiles: ctx.allFiles,
    scopeInfo: ctx.scopeInfo,
  });

  send(ws, {
    v: PROTOCOL_VERSION,
    id: frame.id,
    t: 'session.ok',
    sessionId: session.id,
    range: resolved.range,
    profile,
    scopeInfo: ctx.scopeInfo,
    contextFiles: ctx.allFiles,
  });
}

/**
 * Updates session tracking with new file contents and re-anchors source range.
 */
export function syncSession(
  sessionId: string,
  textOrFiles: string | Array<{ rel: string; content: string }>,
  sessions: SessionStore,
): void {
  const s = sessions.get(sessionId);
  if (!s) return;

  const updates =
    typeof textOrFiles === 'string'
      ? [{ rel: s.anchor.file, content: textOrFiles }]
      : textOrFiles;

  const nextHashes: Record<string, string> = { ...(s.fileHashes ?? { [s.anchor.file]: s.sourceHash }) };
  let primaryText: string | undefined;

  for (const u of updates) {
    nextHashes[u.rel] = hashSource(u.content);
    if (u.rel === s.anchor.file) {
      primaryText = u.content;
    }
  }

  if (primaryText !== undefined) {
    const anchor = reanchor(primaryText, s.anchor.file, s.anchor) ?? s.anchor;
    const resolved = resolveAnchor(primaryText, s.anchor.file, anchor);
    sessions.update(sessionId, {
      sourceHash: nextHashes[s.anchor.file]!,
      fileHashes: nextHashes,
      anchor,
      ...(resolved ? { range: resolved.range } : {}),
    });
  } else {
    sessions.update(sessionId, { fileHashes: nextHashes });
  }
}
