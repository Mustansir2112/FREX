/**
 * Security gate for WebSocket upgrade requests.
 */
import type http from 'node:http';
import type stream from 'node:stream';
import type { WebSocketServer } from 'ws';
import { gate } from '../security.js';

export function handleUpgrade(
  req: http.IncomingMessage,
  socket: stream.Duplex,
  head: Buffer,
  token: string,
  wss: WebSocketServer,
  log: (msg: string) => void,
): void {
  let reqToken: string | null = null;
  try {
    reqToken = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('token');
  } catch {
    reqToken = null;
  }

  const result = gate(token, {
    host: req.headers.host,
    origin: req.headers.origin,
    token: reqToken,
  });

  if (!result.ok) {
    log(`[frex] rejected upgrade (${result.reason}) from ${req.headers.origin ?? 'no-origin'}`);
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
}
