/**
 * Low-level network transport utilities for the daemon server.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import { PROTOCOL_VERSION, type ErrorCode, type ServerFrame } from 'frex-shared';

export function send(ws: WebSocket, frame: ServerFrame): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
}

export function sendError(ws: WebSocket, id: string, code: ErrorCode, message: string): void {
  send(ws, { v: PROTOCOL_VERSION, id, t: 'error', code, message });
}

export function newId(): string {
  return crypto.randomUUID();
}

/**
 * Binds an HTTP server to a loopback host with port resolution.
 */
export function bindServer(server: http.Server, host: string, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port, ipv6Only: host === '::1' }, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : port);
    });
  });
}
