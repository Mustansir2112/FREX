/**
 * The daemon transport. docs/01-HLD.md §5, docs/03-TECH-PRIMER.md §6.
 *
 * Composition root wiring dual loopback HTTP servers, WebSocket upgrade gate,
 * and command frame routing.
 */
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { isClientFrame, PROTOCOL_VERSION } from 'frex-shared';
import { Journal } from '../journal/index.js';
import { SessionStore } from '../sessions.js';
import { clearHistory } from '../turn/index.js';
import { handleUpgrade } from './gate.js';
import { routeFrame } from './frame-router.js';
import { bindServer, sendError } from './transport.js';
import type { Client, Daemon, DaemonOptions, PendingPatch } from './types.js';

export * from './types.js';
export * from './transport.js';
export * from './gate.js';
export * from './session-handler.js';
export * from './turn-handler.js';
export * from './frame-router.js';

export function createDaemon(opts: DaemonOptions): Daemon {
  const log = opts.log ?? ((m: string) => console.log(m));
  const clients = new Set<Client>();
  const pendingA = new Map<string, PendingPatch>();
  const inflight = new Map<string, AbortController>();

  const sessions = new SessionStore((id) => {
    clearHistory(id);
    pendingA.delete(id);
  });

  const journal = new Journal(opts.root);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  let boundPort = opts.port;

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, v: PROTOCOL_VERSION }));
      return;
    }
    res.writeHead(404).end();
  };

  const onUpgrade = (req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    handleUpgrade(req, socket, head, opts.token, wss, log);
  };

  const servers = [http.createServer(onRequest), http.createServer(onRequest)];
  for (const s of servers) s.on('upgrade', onUpgrade);

  wss.on('connection', (ws: WebSocket) => {
    const client: Client = { ws, helloed: false };
    clients.add(client);

    ws.on('message', (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        return sendError(ws, 'n/a', 'BAD_REQUEST', 'frame is not valid JSON');
      }
      if (!isClientFrame(parsed)) {
        return sendError(ws, 'n/a', 'BAD_REQUEST', 'frame is missing v/id/t');
      }
      try {
        routeFrame(client, parsed, {
          opts,
          sessions,
          journal,
          inflight,
          pendingA,
          log,
        });
      } catch (err) {
        log(`[frex] unhandled frame error for ${parsed.t}: ${(err as Error).message}`);
        sendError(ws, parsed.id, 'BAD_REQUEST', err instanceof Error ? err.message : String(err));
      }
    });

    ws.on('close', () => clients.delete(client));
    ws.on('error', () => clients.delete(client));
  });

  return {
    get port() {
      return boundPort;
    },
    get clientCount() {
      return clients.size;
    },
    sessions,
    journal,

    async start(): Promise<number> {
      boundPort = await bindServer(servers[0]!, '127.0.0.1', opts.port);
      try {
        await bindServer(servers[1]!, '::1', boundPort);
      } catch (err) {
        log(`[frex] IPv6 loopback unavailable (${(err as Error).message}); IPv4 only`);
      }
      return boundPort;
    },

    async stop(): Promise<void> {
      for (const c of inflight.values()) c.abort();
      inflight.clear();
      for (const c of clients) c.ws.terminate();
      clients.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await Promise.all(
        servers.map((s) => new Promise<void>((resolve) => (s.listening ? s.close(() => resolve()) : resolve()))),
      );
    },
  };
}
