/**
 * Live Route B check: does the dev server actually SEE a journal write?
 *
 * The journal writes atomically — a temp file renamed over the target. Rename
 * is exactly the kind of save file watchers are known to miss (the target's
 * inode is replaced rather than modified), and Route B is worthless if HMR
 * never fires. Unit tests cannot observe this; only a real Vite process can.
 *
 * Against fixtures/broken-app, with a real `vite` process:
 *   1. journal.write a change                → HMR fires, served module changes
 *   2. journal.rollback                      → HMR fires, served module reverts
 *   3. the file is byte-identical afterwards
 *
 * The fixture file is restored in `finally` no matter what happens.
 *
 * Run: node scripts/verify-routeb.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { Journal, sha1 } from '../packages/frex-daemon/dist/index.js';

const PORT = 5189;
const root = path.resolve('fixtures/broken-app');
const rel = 'src/Modal.tsx';
const abs = path.join(root, rel);
const original = fs.readFileSync(abs, 'utf8');
// Restore .frex exactly as found. It usually already exists — any daemon
// rooted at the fixture (verify:pairing does this) creates it — so "delete it
// if we made it" is not enough: this run's journal lines and backup must go.
const frexDir = path.join(root, '.frex');
const frexDirExisted = fs.existsSync(frexDir);
const journalFile = path.join(frexDir, 'journal.jsonl');
const journalBefore = fs.existsSync(journalFile) ? fs.readFileSync(journalFile) : null;

// Must be UNIQUE in the file. The first version of this script replaced plain
// 'items-start' — whose first occurrence is inside the doc comment, not the
// className — so the served module never changed and the rollback check
// passed vacuously. The same ambiguity the patcher refuses to resolve.
const BEFORE = 'flex items-start justify-center';
const AFTER = 'flex items-center justify-center';
const occurrences = original.split(BEFORE).length - 1;
if (occurrences !== 1) {
  console.error(`expected "${BEFORE}" exactly once in the fixture, found ${occurrences} — update this script`);
  process.exit(2);
}

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(fn, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  return null;
}

const served = async () => (await fetch(`http://localhost:${PORT}/src/Modal.tsx`)).text();

let vite;
let hmr;
const hmrMessages = [];

try {
  vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    cwd: root,
    shell: true, // npx is a .cmd on Windows
    stdio: 'ignore',
  });

  const baseline = await poll(async () => {
    const t = await served();
    return t.includes(BEFORE) ? t : null;
  });
  check('dev server serves the fixture', !!baseline);

  // Vite 6+ requires a token on the HMR socket; the client script embeds it.
  const client = await (await fetch(`http://localhost:${PORT}/@vite/client`)).text();
  const token = /wsToken\s*=\s*["']([^"']+)["']/.exec(client)?.[1];
  const url = `ws://localhost:${PORT}/${token ? `?token=${encodeURIComponent(token)}` : ''}`;

  hmr = await new Promise((resolve) => {
    const ws = new WebSocket(url, 'vite-hmr');
    const timer = setTimeout(() => resolve(null), 5000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      hmrMessages.push(msg);
      if (msg.type === 'connected') {
        clearTimeout(timer);
        resolve(ws);
      }
    });
    ws.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
  check('connected to the Vite HMR socket', !!hmr, token ? 'with token' : 'no token required');

  const sawHmrFor = (since) =>
    hmrMessages
      .slice(since)
      .some(
        (m) =>
          m.type === 'full-reload' ||
          (m.type === 'update' && m.updates?.some((u) => String(u.path).includes('Modal.tsx'))),
      );

  // --- 1. write -----------------------------------------------------------
  const journal = new Journal(root);
  const patched = original.replace(BEFORE, AFTER);
  let mark = hmrMessages.length;
  const entry = journal.write('verify-routeb', 'verify', rel, abs, patched, sha1(fs.readFileSync(abs)));
  check('journal wrote the patch', fs.readFileSync(abs, 'utf8') === patched);

  if (hmr) {
    const fired = await poll(() => sawHmrFor(mark), 8000);
    check('HMR fired after the atomic write', !!fired,
      fired ? hmrMessages.slice(mark).map((m) => m.type).join(', ') : 'no update — the watcher missed the rename');
  }
  const afterWrite = await poll(async () => ((await served()).includes(AFTER) ? true : null), 8000);
  check('served module reflects the write', !!afterWrite);

  // --- 2. rollback --------------------------------------------------------
  mark = hmrMessages.length;
  journal.rollback(entry.turnId);
  if (hmr) {
    const fired = await poll(() => sawHmrFor(mark), 8000);
    check('HMR fired after the rollback', !!fired);
  }
  const afterRollback = await poll(async () => {
    const t = await served();
    return t.includes(BEFORE) && !t.includes(AFTER) ? true : null;
  }, 8000);
  // Only meaningful if the write was observed: otherwise stale content would
  // "reflect the rollback" without anything having updated.
  check('served module reflects the rollback', !!afterWrite && !!afterRollback,
    afterWrite ? '' : 'vacuous — the write was never observed');

  // --- 3. bytes -----------------------------------------------------------
  check('file is byte-identical to the original', fs.readFileSync(abs, 'utf8') === original);
  check('no stray temp file next to the source', !fs.readdirSync(path.dirname(abs)).some((f) => f.endsWith('.tmp')));
} catch (err) {
  check('route B live check', false, err.message);
} finally {
  try { hmr?.close(); } catch {}
  if (vite?.pid) {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(vite.pid), '/t', '/f'], { stdio: 'ignore' });
    else vite.kill('SIGTERM');
  }
  if (fs.readFileSync(abs, 'utf8') !== original) {
    fs.writeFileSync(abs, original);
    console.log('  (restored fixture from memory)');
  }
  if (!frexDirExisted) {
    fs.rmSync(frexDir, { recursive: true, force: true });
  } else {
    fs.rmSync(path.join(frexDir, 'backups', 'verify-routeb'), { recursive: true, force: true });
    if (journalBefore === null) fs.rmSync(journalFile, { force: true });
    else fs.writeFileSync(journalFile, journalBefore);
  }
  await sleep(500);
}

console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`} — Route B against a live dev server`);
process.exit(failures === 0 ? 0 : 1);
