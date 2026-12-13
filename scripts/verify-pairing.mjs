/**
 * End-to-end pairing check for Phase 3.
 *
 * Proves the whole token chain works against real processes:
 *
 *   daemon mints token -> writes ~/.frex/daemon-<port>.json
 *     -> Vite plugin reads the lockfile at buildStart
 *       -> injects <meta name="frex-token"> into the dev HTML
 *         -> that exact token opens an authenticated WebSocket
 *
 * Unit tests cover each link; only this covers the chain.
 *
 * Run: node scripts/verify-pairing.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const PORT = 9987; // off the default, so a real daemon can keep running
const VITE_PORT = 5188;
const LOCK = path.join(os.homedir(), '.frex', `daemon-${PORT}.json`);
const root = process.cwd();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, ms = 20000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* keep polling */
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${label}`);
}

const procs = [];
/**
 * `shell` must be opt-in, not automatic: on Windows process.execPath is
 * "C:\Program Files\nodejs\node.exe", and a shell splits it at the space.
 * Only npx genuinely needs the shell here (it is a .cmd).
 */
const spawnBg = (cmd, args, cwd, shell = false, env = {}) => {
  const p = spawn(cmd, args, { cwd, shell, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  p.stderr.on('data', (d) => { if (process.env.FREX_VERBOSE) process.stderr.write(d); });
  procs.push(p);
  return p;
};

try {
  fs.rmSync(LOCK, { force: true });

  // 1. daemon -----------------------------------------------------------
  spawnBg(process.execPath, [path.join('packages', 'frex-daemon', 'dist', 'cli.js'),
    '--port', String(PORT), '--root', path.join('fixtures', 'broken-app')], root);

  const lock = await waitFor(() => {
    const raw = fs.readFileSync(LOCK, 'utf8');
    return JSON.parse(raw);
  }, 'the daemon lockfile');

  check('daemon writes a lockfile', true, LOCK);
  check('lockfile carries a 64-hex token', /^[0-9a-f]{64}$/.test(lock.token));
  check('lockfile records the project root', lock.root.endsWith(path.join('fixtures', 'broken-app')), lock.root);
  check('lockfile records a live pid', (() => {
    try { process.kill(lock.pid, 0); return true; } catch { return false; }
  })());

  const health = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`);
    return res.ok ? res.json() : null;
  }, 'daemon health');
  check('daemon answers /health', health.ok === true, `v${health.v}`);

  // 2. dev server, started AFTER the daemon so the plugin sees the lockfile
  // FREX_PORT tells the plugin which lockfile to read, so this check does not
  // have to collide with a real daemon on the default port.
  spawnBg('npx', ['vite', '--port', String(VITE_PORT), '--strictPort'],
    path.join(root, 'fixtures', 'broken-app'), true, { FREX_PORT: String(PORT) });

  const html = await waitFor(async () => {
    const res = await fetch(`http://localhost:${VITE_PORT}/`);
    return res.ok ? res.text() : null;
  }, 'the dev server');

  const portMeta = /<meta name="frex-port" content="(\d+)"/.exec(html);
  const tokenLeak = /<meta name="frex-token"/.test(html);
  check('plugin injects <meta name="frex-port"> into dev HTML', portMeta?.[1] === String(PORT));
  check('plugin does NOT expose pairing token in DOM HTML', !tokenLeak);

  // Page origin (or empty origin) must get 403 from /__frex/pair
  const deniedPageRes = await fetch(`http://localhost:${VITE_PORT}/__frex/pair`, {
    method: 'POST',
    headers: { Origin: `http://localhost:${VITE_PORT}` },
  });
  check('page-origin /__frex/pair is refused with 403', deniedPageRes.status === 403);

  // Extension origin gets the pairing token cleanly
  const extPairRes = await fetch(`http://localhost:${VITE_PORT}/__frex/pair`, {
    method: 'POST',
    headers: { Origin: 'chrome-extension://verifier' },
  });
  const extPairJson = extPairRes.ok ? await extPairRes.json() : null;
  check('extension-origin /__frex/pair returns 200 with exact lockfile token', extPairJson?.token === lock.token);

  // 3. the paired token must actually authenticate ---------------------
  const openWith = (token, origin) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/?token=${token}`, { origin });
      const done = (v) => { try { ws.terminate(); } catch {} resolve(v); };
      const timer = setTimeout(() => done('timeout'), 5000);
      ws.on('open', () => { clearTimeout(timer); done('open'); });
      ws.on('error', () => { clearTimeout(timer); done('rejected'); });
    });

  check('the paired token opens an authenticated socket',
    (await openWith(extPairJson?.token ?? 'x', 'chrome-extension://verifier')) === 'open');

  check('a wrong token is refused',
    (await openWith('b'.repeat(64), 'chrome-extension://verifier')) === 'rejected');

  check('a hostile origin is refused even with the real token',
    (await openWith(lock.token, 'https://evil.com')) === 'rejected');

  // 4. hello/echo over the live socket ----------------------------------
  const roundTrip = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/?token=${lock.token}`, {
      origin: 'chrome-extension://verifier',
    });
    const out = [];
    const timer = setTimeout(() => { try { ws.terminate(); } catch {} resolve(out); }, 5000);
    ws.on('open', () => ws.send(JSON.stringify({ v: 1, id: 'h', t: 'hello', token: lock.token })));
    ws.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      out.push(f);
      if (f.t === 'hello.ok') ws.send(JSON.stringify({ v: 1, id: 'e', t: 'echo', payload: 'pong' }));
      if (f.t === 'echo.ok') { clearTimeout(timer); ws.close(); resolve(out); }
    });
    ws.on('error', () => { clearTimeout(timer); resolve(out); });
  });

  const helloOk = roundTrip.find((f) => f.t === 'hello.ok');
  const echoOk = roundTrip.find((f) => f.t === 'echo.ok');
  check('hello returns the project root', helloOk?.root?.endsWith(path.join('fixtures', 'broken-app')),
    helloOk?.root ?? 'none');
  check('echo round-trips over the live socket', echoOk?.payload === 'pong');

  console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`} — full pairing chain`);
} catch (err) {
  console.error(`\nFAIL — ${err.message}`);
  failures++;
} finally {
  for (const p of procs) {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore' });
      else p.kill('SIGTERM');
    } catch {}
  }
  await sleep(800);
  fs.rmSync(LOCK, { force: true });
}

process.exit(failures === 0 ? 0 : 1);
