/**
 * Dispatches client frames to domain handlers.
 */
import {
  CLOSE_AUTH_FAILED,
  CLOSE_PROTOCOL_MISMATCH,
  PROTOCOL_VERSION,
  type ClientFrame,
} from 'frex-shared';
import type { Journal } from '../journal/index.js';
import type { SessionStore } from '../sessions.js';
import { checkToken } from '../security.js';
import { handleSessionOpen, handleSessionResume } from './session-handler.js';
import {
  handleAccept,
  handlePreviewLost,
  handleReject,
  handleTurnPreview,
  handleTurnSubmit,
} from './turn-handler.js';
import { send, sendError } from './transport.js';
import type { Client, DaemonOptions, PendingPatch } from './types.js';
import { createProviderChain } from '../providers/factory.js';
import { getRuntimeConfig, saveRuntimeConfig } from '../config.js';

export type RouterContext = {
  opts: DaemonOptions;
  sessions: SessionStore;
  journal: Journal;
  inflight: Map<string, AbortController>;
  pendingA: Map<string, PendingPatch>;
  log: (msg: string) => void;
};

export function routeFrame(client: Client, frame: ClientFrame, ctx: RouterContext): void {
  const { ws } = client;
  const { opts, sessions, journal, inflight, pendingA, log } = ctx;

  if (frame.v !== PROTOCOL_VERSION) {
    sendError(ws, frame.id, 'PROTOCOL_MISMATCH', `daemon speaks v${PROTOCOL_VERSION}, client sent v${frame.v}`);
    ws.close(CLOSE_PROTOCOL_MISMATCH, 'protocol mismatch');
    return;
  }

  if (!client.helloed && frame.t !== 'hello') {
    sendError(ws, frame.id, 'AUTH_FAILED', 'hello must be the first frame');
    ws.close(CLOSE_AUTH_FAILED, 'hello required');
    return;
  }

  switch (frame.t) {
    case 'hello':
      if (!checkToken(opts.token, frame.token)) {
        sendError(ws, frame.id, 'AUTH_FAILED', 'invalid pairing token');
        ws.close(CLOSE_AUTH_FAILED, 'auth failed');
        return;
      }
      client.helloed = true;
      send(ws, {
        v: PROTOCOL_VERSION,
        id: frame.id,
        t: 'hello.ok',
        root: opts.root,
        capabilities: [
          'echo',
          'session.open',
          'session.resume',
          'config.set',
          'config.get',
          ...(opts.provider ? ['turn.submit', 'turn.preview', 'turn.accept', 'turn.reject', 'preview.lost'] : []),
        ],
      });
      {
        const pending = journal.pending();
        if (pending.length > 0) {
          send(ws, {
            v: PROTOCOL_VERSION,
            id: frame.id,
            t: 'notice',
            kind: 'orphan-journal',
            detail: `${pending.length} unreviewed change(s) from a previous run: ${[
              ...new Set(pending.map((e) => e.file)),
            ].join(', ')}. Restart the daemon with --revert-orphans or --keep-orphans.`,
          });
        }
      }
      return;

    case 'echo':
      send(ws, { v: PROTOCOL_VERSION, id: frame.id, t: 'echo.ok', payload: String(frame.payload ?? '') });
      return;

    case 'session.open':
      handleSessionOpen(ws, frame, opts.root, sessions, log);
      return;

    case 'session.resume':
      handleSessionResume(ws, frame, sessions, journal, pendingA);
      return;

    case 'turn.submit':
      void handleTurnSubmit(ws, frame, opts, sessions, journal, inflight, pendingA, log);
      return;

    case 'turn.preview':
      handleTurnPreview(ws, frame, pendingA, sessions, journal, opts.root);
      return;

    case 'turn.accept':
      handleAccept(ws, frame, pendingA, sessions, journal, opts.root);
      return;

    case 'turn.reject':
      handleReject(ws, frame, pendingA, sessions, journal, opts.root);
      return;

    case 'preview.lost':
      handlePreviewLost(ws, frame, pendingA, sessions, journal, opts.root);
      return;

    case 'turn.abort':
      sessions.bumpLease(frame.sessionId);
      inflight.get(frame.sessionId)?.abort();
      inflight.delete(frame.sessionId);
      return;

    case 'config.set': {
      const runtimeConfig = frame.config;
      if (!runtimeConfig || !Array.isArray(runtimeConfig.providers)) {
        sendError(ws, frame.id, 'BAD_REQUEST', 'config.set requires providers array');
        return;
      }
      const chain = createProviderChain(runtimeConfig.providers);
      opts.provider = chain.entries.length > 0 ? chain : undefined;
      if (runtimeConfig.effort) {
        opts.effort = runtimeConfig.effort;
      }
      try {
        saveRuntimeConfig(runtimeConfig);
      } catch (saveErr) {
        log(`[frex] failed to persist config to disk: ${(saveErr as Error).message}`);
      }
      log(`[frex] updated provider configuration: ${chain.name} (${chain.entries.length} active)`);
      send(ws, {
        v: PROTOCOL_VERSION,
        id: frame.id,
        t: 'config.ok',
        activeChain: chain.entries.map((e) => e.provider.name),
        count: chain.entries.length,
      });
      return;
    }

    case 'config.get': {
      const current = getRuntimeConfig(process.env, opts.root);
      send(ws, {
        v: PROTOCOL_VERSION,
        id: frame.id,
        t: 'config.current',
        config: current,
      });
      return;
    }

    default:
      sendError(ws, (frame as any).id ?? 'n/a', 'BAD_REQUEST', `unsupported command: ${(frame as any).t}`);
  }
}
