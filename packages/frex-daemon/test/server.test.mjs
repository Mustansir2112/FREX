import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createDaemon, mintToken } from '../dist/index.js';

const TOKEN = mintToken();
const V = 1;
let daemon, port, root;

const MODAL = `export function Modal() {
  return (
    <div className="wrap">
      <footer className="foot">
        <Button variant="ghost">Cancel</Button>
      </footer>
    </div>
  );
}`;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-srv-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'Modal.tsx'), MODAL);
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ dependencies: { react: '^19.0.0' }, devDependencies: { tailwindcss: '^4.1.0' } }),
  );
  fs.writeFileSync(path.join(root, 'src', 'index.css'), '@theme { --color-brand: #ff0066; }');

  daemon = createDaemon({ root, port: 0, token: TOKEN, log: () => {} });
  port = await daemon.start();
});

after(async () => {
  await daemon.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * Perform a raw WebSocket upgrade with fully controlled headers and return the
 * HTTP status line. The `ws` client derives Host from the URL and will not let
 * us forge it, so DNS-rebinding cannot be tested through it.
 */
function rawUpgrade({ host, origin, token, targetPort }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(targetPort ?? port, '127.0.0.1');
    const key = crypto.randomBytes(16).toString('base64');
    let buf = '';

    sock.setTimeout(4000, () => {
      sock.destroy();
      reject(new Error('timeout'));
    });

    sock.on('connect', () => {
      const lines = [
        `GET /${token != null ? `?token=${encodeURIComponent(token)}` : ''} HTTP/1.1`,
        `Host: ${host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (origin != null) lines.push(`Origin: ${origin}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });

    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\r\n\r\n')) {
        sock.destroy();
        resolve(buf.split('\r\n')[0]);
      }
    });
    sock.on('error', reject);
  });
}

/** Open an authenticated client and resolve once it is connected. */
function connect({ token = TOKEN, origin = 'chrome-extension://testextensionid' } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`, { origin });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('connect timeout'));
    }, 4000);
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/** Poll until `predicate` holds, or throw. Sockets close asynchronously, so
 *  asserting an instantaneous client count races other tests' teardown. */
async function waitFor(predicate, label, ms = 2000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for: ${label}`);
}

/** Send a frame and wait for the next server frame. */
function rpc(ws, frame) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout')), 4000);
    ws.once('message', (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(raw)));
    });
    ws.send(JSON.stringify(frame));
  });
}

const hello = (ws) => rpc(ws, { v: V, id: 'h1', t: 'hello', token: TOKEN });

// ---------------------------------------------------------------------------

describe('the gate rejects unauthorized upgrades', () => {
  test('no token at all', async () => {
    const status = await rawUpgrade({ host: `127.0.0.1:${port}`, origin: 'http://localhost:5173' });
    assert.match(status, /401/);
  });

  test('wrong token', async () => {
    const status = await rawUpgrade({
      host: `127.0.0.1:${port}`,
      origin: 'http://localhost:5173',
      token: mintToken(),
    });
    assert.match(status, /401/);
  });

  test('a hostile website origin, even with the correct token', async () => {
    // This is the attack the current spike was wide open to: any page you have
    // open could reach a CORS-* daemon.
    const status = await rawUpgrade({
      host: `127.0.0.1:${port}`,
      origin: 'https://evil.com',
      token: TOKEN,
    });
    assert.match(status, /401/);
  });

  test('no origin header at all', async () => {
    const status = await rawUpgrade({ host: `127.0.0.1:${port}`, token: TOKEN });
    assert.match(status, /401/);
  });

  test('DNS rebinding: loopback IP but attacker Host', async () => {
    // evil.com re-resolved to 127.0.0.1. The connection genuinely arrives on
    // loopback and the Origin is genuinely evil.com — only the Host check and
    // the token stand in the way.
    const status = await rawUpgrade({
      host: 'evil.com:9999',
      origin: 'https://evil.com',
      token: TOKEN,
    });
    assert.match(status, /401/);
  });

  test('DNS rebinding with a stolen token still fails on Host', async () => {
    const status = await rawUpgrade({
      host: 'evil.com:9999',
      origin: 'http://localhost:5173',
      token: TOKEN,
    });
    assert.match(status, /401/);
  });

  test('a rejected peer never holds a socket', () => {
    assert.equal(daemon.clientCount, 0);
  });
});

describe('the gate accepts authorized upgrades', () => {
  test('the extension worker origin', async () => {
    const status = await rawUpgrade({
      host: `127.0.0.1:${port}`,
      origin: 'chrome-extension://abcdefghijklmnopqrst',
      token: TOKEN,
    });
    assert.match(status, /101/);
  });

  test('a loopback dev server origin', async () => {
    const status = await rawUpgrade({
      host: `127.0.0.1:${port}`,
      origin: 'http://localhost:5173',
      token: TOKEN,
    });
    assert.match(status, /101/);
  });

  test('localhost spelled as Host', async () => {
    const status = await rawUpgrade({
      host: `localhost:${port}`,
      origin: 'http://localhost:5173',
      token: TOKEN,
    });
    assert.match(status, /101/);
  });
});

describe('dual loopback binding', () => {
  test('/health answers over IPv4', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, v: 1 });
  });

  test('/health answers over IPv6', async () => {
    // Vite binds ::1 on Windows while other setups use 127.0.0.1; a daemon
    // bound to only one refuses connections depending on how the client
    // spelled the host.
    try {
      const res = await fetch(`http://[::1]:${port}/health`);
      assert.equal(res.status, 200);
    } catch (err) {
      // Acceptable only if this machine genuinely has no IPv6 loopback.
      assert.match(String(err), /ECONNREFUSED|EADDRNOTAVAIL|ENETUNREACH/);
    }
  });

  test('health leaks nothing about the project', async () => {
    const body = await (await fetch(`http://127.0.0.1:${port}/health`)).text();
    assert.ok(!body.includes(root));
    assert.ok(!body.includes(TOKEN));
  });

  test('unknown routes 404', async () => {
    assert.equal((await fetch(`http://127.0.0.1:${port}/patch`)).status, 404);
  });
});

describe('protocol', () => {
  test('hello returns the root and capabilities', async () => {
    const ws = await connect();
    const res = await hello(ws);
    assert.equal(res.t, 'hello.ok');
    assert.equal(res.id, 'h1');
    assert.equal(res.root, root);
    assert.ok(res.capabilities.includes('echo'));
    ws.close();
  });

  test('echo round-trips after hello', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await rpc(ws, { v: V, id: 'e1', t: 'echo', payload: 'ping' });
    assert.deepEqual({ t: res.t, id: res.id, payload: res.payload }, { t: 'echo.ok', id: 'e1', payload: 'ping' });
    ws.close();
  });

  test('a command before hello is refused and the socket closed', async () => {
    const ws = await connect();
    const res = await rpc(ws, { v: V, id: 'x1', t: 'echo', payload: 'sneaky' });
    assert.equal(res.t, 'error');
    assert.equal(res.code, 'AUTH_FAILED');
    await new Promise((r) => ws.once('close', r));
  });

  test('a version mismatch is refused and the socket closed', async () => {
    const ws = await connect();
    const res = await rpc(ws, { v: 99, id: 'v1', t: 'hello', token: TOKEN });
    assert.equal(res.t, 'error');
    assert.equal(res.code, 'PROTOCOL_MISMATCH');
    await new Promise((r) => ws.once('close', r));
  });

  test('malformed JSON is reported without killing the connection', async () => {
    const ws = await connect();
    const res = await new Promise((resolve) => {
      ws.once('message', (raw) => resolve(JSON.parse(String(raw))));
      ws.send('{not json');
    });
    assert.equal(res.code, 'BAD_REQUEST');
    assert.equal(ws.readyState, WebSocket.OPEN);
    ws.close();
  });

  test('a frame missing v/id/t is rejected', async () => {
    const ws = await connect();
    const res = await rpc(ws, { hello: 'there' });
    assert.equal(res.code, 'BAD_REQUEST');
    ws.close();
  });

  test('an unimplemented command errors rather than crashing', async () => {
    // turn.accept lands in Phase 6. (This used turn.submit until Phase 5
    // implemented it.) close() is in finally so a failure here cannot leave a
    // socket open and cascade into the client-count test below.
    const ws = await connect();
    try {
      await hello(ws);
      const res = await rpc(ws, { v: V, id: 't1', t: 'turn.accept', sessionId: 's', turnId: 't' });
      assert.equal(res.t, 'error');
      assert.equal(res.code, 'BAD_REQUEST');
    } finally {
      ws.close();
    }
  });

  test('hello advertises session.open', async () => {
    const ws = await connect();
    const res = await hello(ws);
    assert.ok(res.capabilities.includes('session.open'));
    ws.close();
  });

  test('clients are tracked and released', async () => {
    // Quiesce first: earlier tests close sockets without awaiting, so the
    // count is still settling when this test starts.
    await waitFor(() => daemon.clientCount === 0, 'all prior clients to disconnect');

    const ws = await connect();
    await hello(ws);
    assert.equal(daemon.clientCount, 1);

    ws.close();
    await waitFor(() => daemon.clientCount === 0, 'client to be released');
  });
});

describe('session.open', () => {
  const sel = (over = {}) => ({
    anchor: { id: 'ignored', file: 'src/Modal.tsx', line: 4, col: 7, tag: 'footer', ...over },
    rect: { x: 0, y: 0, w: 10, h: 10 },
    computed: { display: 'flex' },
    domSketch: '<footer class="foot">…</footer>',
    ancestors: [],
    domTag: 'footer',
  });

  const openSession = async (ws, selection) =>
    rpc(ws, { v: V, id: 's1', t: 'session.open', selection });

  test('resolves the anchor to an exact source range', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel());
    assert.equal(res.t, 'session.ok');
    assert.equal(res.range.file, 'src/Modal.tsx');
    assert.equal(res.range.startLine, 4);
    assert.match(res.range.text, /^<footer/);
    assert.match(res.range.text, /<\/footer>$/);
    ws.close();
  });

  test('returns a project profile alongside the range', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel());
    assert.equal(res.profile.stylingEngine, 'tailwind');
    assert.match(res.profile.tailwindTheme, /--color-brand/);
    assert.equal(res.profile.framework, 'react');
    ws.close();
  });

  test('issues a session id that the store knows about', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel());
    assert.ok(daemon.sessions.get(res.sessionId));
    ws.close();
  });

  test('records the source hash for the external-edit guard', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel());
    assert.match(daemon.sessions.get(res.sessionId).sourceHash, /^[0-9a-f]{40}$/);
    ws.close();
  });

  test('rejects a path outside the project — the jail, over the wire', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel({ file: '../../../etc/passwd.tsx' }));
    assert.equal(res.t, 'error');
    assert.equal(res.code, 'JAIL_VIOLATION');
    ws.close();
  });

  test('rejects a disallowed extension', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel({ file: 'package.json' }));
    assert.equal(res.code, 'JAIL_VIOLATION');
    ws.close();
  });

  test('rejects a malformed anchor', async () => {
    const ws = await connect();
    await hello(ws);
    for (const bad of [{ anchor: null }, { anchor: { file: 'src/Modal.tsx' } }, {}]) {
      const res = await rpc(ws, { v: V, id: 'b', t: 'session.open', selection: bad });
      assert.equal(res.code, 'BAD_REQUEST', JSON.stringify(bad));
    }
    ws.close();
  });

  test('reports a missing file rather than crashing', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel({ file: 'src/Nope.tsx' }));
    assert.equal(res.code, 'ANCHOR_NOT_FOUND');
    ws.close();
  });

  test('reports an anchor whose tag is not in the file', async () => {
    const ws = await connect();
    await hello(ws);
    const res = await openSession(ws, sel({ tag: 'table' }));
    assert.equal(res.code, 'ANCHOR_NOT_FOUND');
    ws.close();
  });

  test('session.open before hello is refused', async () => {
    const ws = await connect();
    const res = await openSession(ws, sel());
    assert.equal(res.code, 'AUTH_FAILED');
  });
});
