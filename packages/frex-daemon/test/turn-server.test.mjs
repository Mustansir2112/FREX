import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createDaemon, DemoProvider, mintToken, RecordedProvider } from '../dist/index.js';
import { collectJsxElements } from 'frex-plugin';

const TOKEN = mintToken();
const MODAL = `export function Modal() {
  return (
    <footer className="flex">
      <button>Cancel</button>
    </footer>
  );
}
`;
const PATCH = (from = '<footer className="flex">', to = '<footer className="flex justify-end">') => ({
  kind: 'structural',
  rationale: 'Right-aligns the footer.',
  shadow_css: null,
  edits: [{ search: from, replace: to }],
});

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-tsrv-'));
const daemons = [];
after(async () => {
  for (const d of daemons) await d.stop();
  fs.rmSync(base, { recursive: true, force: true });
});

let n = 0;
/** A fresh project + daemon per scenario, so no test sees another's writes. */
async function setup(recordings, { provider = true } = {}) {
  const root = path.join(base, `p${n++}`);
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'Modal.tsx'), MODAL);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } }));
  const rec = new RecordedProvider(recordings ?? []);
  const daemon = createDaemon({ root, port: 0, token: TOKEN, log: () => {}, provider: provider ? rec : undefined });
  await daemon.start();
  daemons.push(daemon);
  return { root, daemon, rec, file: path.join(root, 'src', 'Modal.tsx') };
}

function connect(daemon) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/?token=${TOKEN}`, { origin: 'chrome-extension://t' });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

/** Send a frame; collect replies until one of `terminal` arrives. */
function collect(ws, frame, terminal) {
  return new Promise((resolve, reject) => {
    const frames = [];
    const timer = setTimeout(() => reject(new Error(`timeout; got ${frames.map((f) => f.t)}`)), 5000);
    const onMsg = (raw) => {
      const f = JSON.parse(String(raw));
      frames.push(f);
      if (terminal.includes(f.t)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(frames);
      }
    };
    ws.on('message', onMsg);
    ws.send(JSON.stringify(frame));
  });
}

async function openSession(daemon) {
  const ws = await connect(daemon);
  const helloFrames = await collect(ws, { v: 1, id: 'h', t: 'hello', token: TOKEN }, ['hello.ok']);
  const el = collectJsxElements(MODAL, 'src/Modal.tsx').find((e) => e.tag === 'footer');
  const anchor = { id: el.id, file: 'src/Modal.tsx', line: el.line, col: el.col, tag: 'footer' };
  const [ok] = await collect(
    ws,
    { v: 1, id: 's', t: 'session.open', selection: { anchor, rect: { x: 0, y: 0, w: 1, h: 1 }, computed: {}, domSketch: '', ancestors: [], domTag: 'footer' } },
    ['session.ok', 'error'],
  );
  return { ws, sessionId: ok.sessionId, helloFrames };
}

const submit = (ws, sessionId, prompt = 'right-align', id = 't') =>
  collect(ws, { v: 1, id, t: 'turn.submit', sessionId, prompt }, ['turn.done', 'error']);
const preview = (ws, sessionId, turnId) =>
  collect(ws, { v: 1, id: 'p', t: 'turn.preview', sessionId, turnId }, ['preview.disk', 'error']);
const accept = (ws, sessionId, turnId) =>
  collect(ws, { v: 1, id: 'a', t: 'turn.accept', sessionId, turnId }, ['turn.committed', 'error']);
const reject = (ws, sessionId, turnId) =>
  collect(ws, { v: 1, id: 'r', t: 'turn.reject', sessionId, turnId }, ['turn.reverted', 'error']);

// ---------------------------------------------------------------------------

describe('without an API key', () => {
  test('turn.submit reports NO_API_KEY; picking still works', async () => {
    const { daemon } = await setup([], { provider: false });
    const { ws, sessionId, helloFrames } = await openSession(daemon);
    assert.ok(!helloFrames[0].capabilities.includes('turn.submit'));
    assert.ok(sessionId, 'session.open works without a key');
    const [res] = await submit(ws, sessionId);
    assert.equal(res.code, 'NO_API_KEY');
    ws.close();
  });
});

describe('Route B — review first, then authorize preview, then accept or reject', () => {
  test('turn.submit leaves disk UNCHANGED; explicit turn.preview writes and announces it', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);

    assert.deepEqual(frames.map((f) => f.t), ['turn.patch', 'turn.done']);
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL, 'disk must stay untouched before turn.preview');

    const { turnId } = frames.find((f) => f.t === 'turn.patch');
    const [disk] = await preview(ws, sessionId, turnId);
    assert.equal(disk.t, 'preview.disk');
    assert.deepEqual(disk.files, ['src/Modal.tsx']);
    assert.deepEqual(disk.tiers, [1]);
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);

    // Duplicate turn.preview is idempotent and does not error or double-write
    const [dup] = await preview(ws, sessionId, turnId);
    assert.equal(dup.t, 'preview.disk');
    ws.close();
  });

  test('reject restores the original bytes exactly', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const { turnId } = frames.find((f) => f.t === 'turn.patch');
    await preview(ws, sessionId, turnId);

    const [res] = await reject(ws, sessionId, turnId);
    assert.equal(res.t, 'turn.reverted');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
    ws.close();
  });

  test('accept keeps the change and clears it from pending', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const { turnId } = frames.find((f) => f.t === 'turn.patch');
    await preview(ws, sessionId, turnId);

    const [res] = await accept(ws, sessionId, turnId);
    assert.equal(res.t, 'turn.committed');
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);
    assert.equal(daemon.journal.pending().length, 0);
    ws.close();
  });

  test('reject is REFUSED if the developer edited the file after the preview', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const { turnId } = frames.find((f) => f.t === 'turn.patch');
    await preview(ws, sessionId, turnId);

    fs.appendFileSync(file, '// the developer kept working\n');
    const [res] = await reject(ws, sessionId, turnId);
    assert.equal(res.t, 'error');
    assert.equal(res.code, 'FILE_CHANGED');
    assert.match(fs.readFileSync(file, 'utf8'), /the developer kept working/);
    ws.close();
  });

  test('a refinement stacks on the preview, and rejects unwind in order', async () => {
    const { daemon, file } = await setup([
      { toolInput: PATCH('<footer className="flex">', '<footer className="flex gap-2">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-4">') },
    ]);
    const { ws, sessionId } = await openSession(daemon);

    const t1 = (await submit(ws, sessionId, 'add gap', 'a')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t1);
    const t2 = (await submit(ws, sessionId, 'bigger', 'b')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t2);
    assert.match(fs.readFileSync(file, 'utf8'), /gap-4/);

    // The older preview may not jump the queue.
    assert.equal((await reject(ws, sessionId, t1))[0].code, 'FILE_CHANGED');

    assert.equal((await reject(ws, sessionId, t2))[0].t, 'turn.reverted');
    assert.match(fs.readFileSync(file, 'utf8'), /gap-2/);
    assert.equal((await reject(ws, sessionId, t1))[0].t, 'turn.reverted');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
    ws.close();
  });

  test('a refinement shows the model the CURRENT file, not the stale listing', async () => {
    const { daemon, rec } = await setup([
      { toolInput: PATCH('<footer className="flex">', '<footer className="flex gap-2">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-4">') },
    ]);
    const { ws, sessionId } = await openSession(daemon);
    const t1 = (await submit(ws, sessionId, 'add gap', 'a')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t1);
    await submit(ws, sessionId, 'bigger', 'b');

    // Turn 2's search text only exists in the patched file. Without the
    // current file in the turn block, the model would quote the stale listing.
    const second = rec.calls[1].blocks.turnBlock;
    assert.match(second, /<current_file path="src\/Modal.tsx">/);
    assert.match(second, /flex gap-2/);
    ws.close();
  });

  test('the current file is not re-sent when the model has already seen it', async () => {
    const { daemon, rec } = await setup([
      { toolInput: PATCH('<footer className="flex">', '<footer className="flex gap-2">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-4">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-2 pt-2">') },
    ]);
    const { ws, sessionId } = await openSession(daemon);
    const t1 = (await submit(ws, sessionId, 'add gap', 'a')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t1);
    const two = await submit(ws, sessionId, 'bigger', 'b');
    const t2 = two.find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t2);
    assert.match(rec.calls[1].blocks.turnBlock, /<current_file/, 'turn 2 saw the file change');

    await reject(ws, sessionId, t2);
    await submit(ws, sessionId, 'padding too', 'c');
    assert.doesNotMatch(rec.calls[2].blocks.turnBlock, /<current_file/, 'turn 3 had nothing new to show');
    ws.close();
  });

  test('a reject is reported to the model on the next turn', async () => {
    const { daemon, rec } = await setup([{ toolInput: PATCH() }, { toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const t1 = (await submit(ws, sessionId, 'x', 'a')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t1);
    await reject(ws, sessionId, t1);
    await submit(ws, sessionId, 'try again', 'b');
    assert.match(rec.calls[1].blocks.turnBlock, /rejected and has been reverted/);
    ws.close();
  });

  test('the write is REFUSED if the file changed while the model was thinking or reviewing', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const { turnId } = frames.find((f) => f.t === 'turn.patch');

    // Developer edits the file during review BEFORE authorizing turn.preview
    fs.writeFileSync(file, MODAL.replace('Cancel', 'Cancel (edited during review)'));
    const [res] = await preview(ws, sessionId, turnId);
    assert.equal(res.code, 'FILE_CHANGED');
    assert.match(fs.readFileSync(file, 'utf8'), /edited during review/);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('justify-end'));
    ws.close();
  });

  test('turn lease fences out stale concurrent turn even if provider ignores abort', async () => {
    const { daemon, rec } = await setup([
      { toolInput: PATCH('<footer className="flex">', '<footer className="stale-1">') },
      { toolInput: PATCH('<footer className="flex">', '<footer className="fresh-2">') },
    ]);
    let releaseFirst;
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });
    const orig = rec.proposePatch.bind(rec);
    let callN = 0;
    rec.proposePatch = async (req, h) => {
      const idx = callN++;
      const res = await orig(req, h);
      if (idx === 0) {
        // Ignore req.signal intentionally to simulate a non-cooperative SDK resolving late
        await firstGate;
      }
      return res;
    };

    const { ws, sessionId } = await openSession(daemon);
    const seenPatches = [];
    ws.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      if (f.t === 'turn.patch') seenPatches.push(f.patch.edits[0].replace);
    });

    ws.send(JSON.stringify({ v: 1, id: 't1', t: 'turn.submit', sessionId, prompt: 'first' }));
    await new Promise((r) => setTimeout(r, 20));
    const t2Frames = await submit(ws, sessionId, 'second', 't2');
    assert.ok(t2Frames.some((f) => f.t === 'turn.patch'));
    releaseFirst();
    await new Promise((r) => setTimeout(r, 80));

    assert.deepEqual(seenPatches, ['<footer className="fresh-2">']);
    ws.close();
  });
});

describe('unmatched patches', () => {
  test('a patch that does not apply is retried with the failure quoted', async () => {
    const { daemon, rec, file } = await setup([
      { toolInput: PATCH('<footer className="nope">', 'x') },
      { toolInput: PATCH() },
    ]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const { turnId } = frames.find((f) => f.t === 'turn.patch');
    await preview(ws, sessionId, turnId);
    assert.match(rec.calls[1].blocks.turnBlock, /previous_attempt_failed/);
    assert.match(rec.calls[1].blocks.turnBlock, /footer className="nope"/);
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);
    ws.close();
  });

  test('two unappliable patches fail with PATCH_UNMATCHED and write nothing', async () => {
    const { daemon, file } = await setup([
      { toolInput: PATCH('<nope1>', 'x') },
      { toolInput: PATCH('<nope2>', 'x') },
    ]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    assert.equal(frames.at(-1).code, 'PATCH_UNMATCHED');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
    assert.equal(daemon.journal.pending().length, 0);
    ws.close();
  });
});

describe('orphans', () => {
  test('hello warns about unreviewed changes left by a previous run', async () => {
    const { daemon, root } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    await preview(ws, sessionId, frames.find((f) => f.t === 'turn.patch').turnId);
    ws.close();

    // A new daemon on the same project = a restart after a crash.
    const restarted = createDaemon({ root, port: 0, token: TOKEN, log: () => {} });
    await restarted.start();
    daemons.push(restarted);

    const ws2 = await connect(restarted);
    const orphanFrames = await collect(ws2, { v: 1, id: 'h', t: 'hello', token: TOKEN }, ['notice']);
    const notice = orphanFrames.find((f) => f.t === 'notice');
    assert.equal(notice.kind, 'orphan-journal');
    assert.match(notice.detail, /src\/Modal.tsx/);
    ws2.close();
  });
});

describe('validation', () => {
  test('accept with nothing written is refused', async () => {
    const { daemon } = await setup([]);
    const { ws, sessionId } = await openSession(daemon);
    const [res] = await accept(ws, sessionId, 'nope');
    assert.equal(res.code, 'BAD_REQUEST');
    ws.close();
  });

  test('a session cannot reject another session\'s write', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const a = await openSession(daemon);
    const b = await openSession(daemon);
    const turnId = (await submit(a.ws, a.sessionId)).find((f) => f.t === 'turn.patch').turnId;
    await preview(a.ws, a.sessionId, turnId);

    const [res] = await reject(b.ws, b.sessionId, turnId);
    assert.equal(res.code, 'BAD_REQUEST');
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);
    a.ws.close();
    b.ws.close();
  });

  test('an unknown session is refused', async () => {
    const { daemon } = await setup([]);
    const ws = await connect(daemon);
    await collect(ws, { v: 1, id: 'h', t: 'hello', token: TOKEN }, ['hello.ok']);
    const [res] = await submit(ws, 'nope');
    assert.equal(res.code, 'BAD_REQUEST');
    ws.close();
  });

  test('no frame ever contains an API key prefix', async () => {
    const { daemon } = await setup([{ toolInput: PATCH() }]);
    const ws = await connect(daemon);
    const seen = [];
    ws.on('message', (raw) => seen.push(String(raw)));
    await collect(ws, { v: 1, id: 'h', t: 'hello', token: TOKEN }, ['hello.ok']);
    assert.ok(!seen.join('\n').includes('sk-ant-'));
    ws.close();
  });
});

describe('discard all', () => {
  test("turnId '*' unwinds every stacked preview back to the original", async () => {
    const { daemon, file } = await setup([
      { toolInput: PATCH('<footer className="flex">', '<footer className="flex gap-2">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-4">') },
    ]);
    const { ws, sessionId } = await openSession(daemon);
    const t1 = (await submit(ws, sessionId, 'a', 'a')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t1);
    const t2 = (await submit(ws, sessionId, 'b', 'b')).find((f) => f.t === 'turn.patch').turnId;
    await preview(ws, sessionId, t2);

    const [res] = await reject(ws, sessionId, '*');
    assert.equal(res.t, 'turn.reverted');
    assert.equal(res.turnId, '*');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
    assert.equal(daemon.journal.pending().length, 0);
    ws.close();
  });

  test('discard all stops at an edited file and reports it', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    await preview(ws, sessionId, frames.find((f) => f.t === 'turn.patch').turnId);
    fs.appendFileSync(file, '// developer edit\n');

    const [res] = await reject(ws, sessionId, '*');
    assert.equal(res.code, 'FILE_CHANGED');
    assert.match(fs.readFileSync(file, 'utf8'), /developer edit/);
    ws.close();
  });

  test('discard all with nothing written is a harmless no-op', async () => {
    const { daemon } = await setup([]);
    const { ws, sessionId } = await openSession(daemon);
    const [res] = await reject(ws, sessionId, '*');
    assert.equal(res.t, 'turn.reverted');
    assert.deepEqual(res.files, []);
    ws.close();
  });
});

describe('Route A — preview as CSS, write only on accept', () => {
  // A className-only edit: the AST diff finds one changed cosmetic attribute
  // and nothing else, which is the only shape classify() lets through to A.
  const COSMETIC = {
    kind: 'cosmetic',
    rationale: 'Right-aligns the footer.',
    shadow_css: 'justify-content: flex-end;',
    edits: [{ search: '<footer className="flex">', replace: '<footer className="flex justify-end">' }],
  };

  test('sends CSS and leaves the file untouched', async () => {
    const { daemon, file } = await setup([{ toolInput: COSMETIC }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const patch = frames.find((f) => f.t === 'turn.patch');
    assert.equal(patch.route, 'A');
    assert.equal(frames.find((f) => f.t === 'preview.css').css, 'justify-content: flex-end;');
    assert.ok(!frames.some((f) => f.t === 'preview.disk'), 'nothing was written');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
    ws.close();
  });

  test('accepting writes the real edit — CSS was only an approximation', async () => {
    const { daemon, file } = await setup([{ toolInput: COSMETIC }]);
    const { ws, sessionId } = await openSession(daemon);
    const { turnId } = (await submit(ws, sessionId)).find((f) => f.t === 'turn.patch');
    const [committed] = await accept(ws, sessionId, turnId);
    assert.equal(committed.t, 'turn.committed');
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);
    ws.close();
  });

  test('rejecting drops it without ever touching the file', async () => {
    const { daemon, file } = await setup([{ toolInput: COSMETIC }]);
    const { ws, sessionId } = await openSession(daemon);
    const { turnId } = (await submit(ws, sessionId)).find((f) => f.t === 'turn.patch');
    const [reverted] = await reject(ws, sessionId, turnId);
    assert.equal(reverted.t, 'turn.reverted');
    assert.deepEqual(reverted.files, [], 'no file was reverted because none was written');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
    ws.close();
  });

  test('a lost CSS preview reports preview-lost notice and NEVER auto-writes to disk', async () => {
    const { daemon, file } = await setup([{ toolInput: COSMETIC }]);
    const { ws, sessionId } = await openSession(daemon);
    const { turnId } = (await submit(ws, sessionId)).find((f) => f.t === 'turn.patch');
    const [notice] = await collect(ws, { v: 1, id: 'l', t: 'preview.lost', sessionId, turnId }, ['notice', 'error']);
    assert.equal(notice.t, 'notice');
    assert.equal(notice.kind, 'preview-lost');
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL, 'preview loss must never touch disk silently');
    ws.close();
  });

  test('a second preview.lost for an already-decided turn is ignored', async () => {
    const { daemon, file } = await setup([{ toolInput: COSMETIC }]);
    const { ws, sessionId } = await openSession(daemon);
    const { turnId } = (await submit(ws, sessionId)).find((f) => f.t === 'turn.patch');
    await reject(ws, sessionId, turnId);
    ws.send(JSON.stringify({ v: 1, id: 'l2', t: 'preview.lost', sessionId, turnId }));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL, 'a rejected patch is never resurrected');
    ws.close();
  });
});

describe('session.resume across reconnect', () => {
  test('restores session state and authoritative journal stack on a new WebSocket without replaying writes', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const first = await openSession(daemon);
    const { turnId } = (await submit(first.ws, first.sessionId)).find((f) => f.t === 'turn.patch');
    await preview(first.ws, first.sessionId, turnId);
    const bytesBeforeReconnect = fs.readFileSync(file, 'utf8');
    first.ws.close();

    // New socket reconnects and resumes existing session
    const ws2 = await connect(daemon);
    await collect(ws2, { v: 1, id: 'h2', t: 'hello', token: TOKEN }, ['hello.ok']);
    const [resumed] = await collect(
      ws2,
      { v: 1, id: 'r1', t: 'session.resume', sessionId: first.sessionId },
      ['session.ok', 'error'],
    );
    assert.equal(resumed.t, 'session.ok');
    assert.equal(resumed.sessionId, first.sessionId);
    assert.equal(resumed.resumed?.stack, 1);
    assert.equal(resumed.resumed?.pendingTurnId, turnId);
    assert.equal(fs.readFileSync(file, 'utf8'), bytesBeforeReconnect);

    // Unknown session fails closed
    const [bad] = await collect(
      ws2,
      { v: 1, id: 'r2', t: 'session.resume', sessionId: 'missing-session' },
      ['session.ok', 'error'],
    );
    assert.equal(bad.t, 'error');
    assert.equal(bad.code, 'BAD_REQUEST');
    ws2.close();
  });
});

describe('DemoProvider offline end-to-end pipeline', () => {
  test('generates real cosmetic patch + Route A preview + atomic commit without cloud keys', async () => {
    const root = path.join(base, `demo-${n++}`);
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'Modal.tsx'), MODAL);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } }));
    const demoDaemon = createDaemon({
      root,
      port: 0,
      token: TOKEN,
      log: () => {},
      provider: new DemoProvider(),
    });
    await demoDaemon.start();
    daemons.push(demoDaemon);

    const { ws, sessionId } = await openSession(demoDaemon);
    const frames = await submit(ws, sessionId, 'right-align footer');
    const patch = frames.find((f) => f.t === 'turn.patch');
    assert.equal(patch.route, 'A');
    assert.match(patch.patch.rationale, /\[DEMO MODE\]/);
    assert.equal(fs.readFileSync(path.join(root, 'src', 'Modal.tsx'), 'utf8'), MODAL);

    const [committed] = await accept(ws, sessionId, patch.turnId);
    assert.equal(committed.t, 'turn.committed');
    assert.match(fs.readFileSync(path.join(root, 'src', 'Modal.tsx'), 'utf8'), /justify-end gap-2/);
    ws.close();
  });

  test('DemoProvider targets exact repeated className heading uniquely without PATCH_UNMATCHED', async () => {
    const root = path.join(base, `demo-rep-${n++}`);
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    const repeatedApp = [
      'export function App() {',
      '  return (',
      '    <main>',
      '      <h2 className="text-4xl font-bold text-center text-gray-900 mb-12">Section One</h2>',
      '      <h2 className="text-4xl font-bold text-center text-gray-900 mb-12">Simple, Transparent Pricing</h2>',
      '      <h2 className="text-4xl font-bold text-center text-gray-900 mb-12">Section Three</h2>',
      '    </main>',
      '  );',
      '}',
    ].join('\n');
    fs.writeFileSync(path.join(root, 'src', 'App.tsx'), repeatedApp);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } }));
    const demoDaemon = createDaemon({
      root,
      port: 0,
      token: TOKEN,
      log: () => {},
      provider: new DemoProvider(),
    });
    await demoDaemon.start();
    daemons.push(demoDaemon);

    const ws = await connect(demoDaemon);
    await collect(ws, { v: 1, id: 'h', t: 'hello', token: TOKEN }, ['hello.ok']);
    const el = collectJsxElements(repeatedApp, 'src/App.tsx').filter((e) => e.tag === 'h2')[1];
    const anchor = { id: el.id, file: 'src/App.tsx', line: el.line, col: el.col, tag: 'h2', fp: el.fp };
    const [ok] = await collect(
      ws,
      { v: 1, id: 's', t: 'session.open', selection: { anchor, rect: { x: 0, y: 0, w: 100, h: 40 }, computed: {}, domSketch: '', ancestors: [], domTag: 'h2' } },
      ['session.ok', 'error'],
    );
    const frames = await submit(ws, ok.sessionId, 'make heading red');
    const patch = frames.find((f) => f.t === 'turn.patch');
    assert.ok(patch, 'expected unique turn.patch rather than PATCH_UNMATCHED');
    assert.match(patch.patch.edits[0].search, /Simple, Transparent Pricing/);
    ws.close();
  });
});
