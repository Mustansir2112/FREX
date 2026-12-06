import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createDaemon, mintToken, RecordedProvider } from '../dist/index.js';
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

describe('Route B — write, then accept or reject', () => {
  test('a turn writes the patch to disk and announces it', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);

    assert.deepEqual(frames.map((f) => f.t), ['turn.patch', 'preview.disk', 'turn.done']);
    const disk = frames.find((f) => f.t === 'preview.disk');
    assert.deepEqual(disk.files, ['src/Modal.tsx']);
    assert.deepEqual(disk.tiers, [1]);
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);
    ws.close();
  });

  test('reject restores the original bytes exactly', async () => {
    const { daemon, file } = await setup([{ toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const { turnId } = frames.find((f) => f.t === 'turn.patch');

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
    const t2 = (await submit(ws, sessionId, 'bigger', 'b')).find((f) => f.t === 'turn.patch').turnId;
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
    await submit(ws, sessionId, 'add gap', 'a');
    await submit(ws, sessionId, 'bigger', 'b');

    // Turn 2's search text only exists in the patched file. Without the
    // current file in the turn block, the model would quote the stale listing.
    const second = rec.calls[1].blocks.turnBlock;
    assert.match(second, /<current_file path="src\/Modal.tsx">/);
    assert.match(second, /flex gap-2/);
    ws.close();
  });

  test('the current file is not re-sent when the model has already seen it', async () => {
    // Turn 2 is shown the file because turn 1 wrote it, then turn 2 is
    // reverted — putting the file back to exactly what turn 2 was shown. Turn
    // 3 has nothing new to show, and re-embedding it would add a full file
    // copy per turn for the rest of the session.
    const { daemon, rec } = await setup([
      { toolInput: PATCH('<footer className="flex">', '<footer className="flex gap-2">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-4">') },
      { toolInput: PATCH('<footer className="flex gap-2">', '<footer className="flex gap-2 pt-2">') },
    ]);
    const { ws, sessionId } = await openSession(daemon);
    await submit(ws, sessionId, 'add gap', 'a');
    const two = await submit(ws, sessionId, 'bigger', 'b');
    assert.match(rec.calls[1].blocks.turnBlock, /<current_file/, 'turn 2 saw the file change');

    await reject(ws, sessionId, two.find((f) => f.t === 'turn.patch').turnId);
    await submit(ws, sessionId, 'padding too', 'c');
    assert.doesNotMatch(rec.calls[2].blocks.turnBlock, /<current_file/, 'turn 3 had nothing new to show');
    ws.close();
  });

  test('a reject is reported to the model on the next turn', async () => {
    const { daemon, rec } = await setup([{ toolInput: PATCH() }, { toolInput: PATCH() }]);
    const { ws, sessionId } = await openSession(daemon);
    const t1 = (await submit(ws, sessionId, 'x', 'a')).find((f) => f.t === 'turn.patch').turnId;
    await reject(ws, sessionId, t1);
    await submit(ws, sessionId, 'try again', 'b');
    assert.match(rec.calls[1].blocks.turnBlock, /rejected and has been reverted/);
    ws.close();
  });

  test('the write is REFUSED if the file changed while the model was thinking', async () => {
    // Hold the recorded response until after we edit the file.
    const { daemon, file, rec } = await setup([{ toolInput: PATCH() }]);
    const original = rec.proposePatch.bind(rec);
    rec.proposePatch = async (req, h) => {
      fs.writeFileSync(file, MODAL.replace('Cancel', 'Cancel (edited mid-turn)'));
      return original(req, h);
    };
    const { ws, sessionId } = await openSession(daemon);
    const frames = await submit(ws, sessionId);
    const err = frames.find((f) => f.t === 'error');
    assert.equal(err.code, 'FILE_CHANGED');
    assert.match(fs.readFileSync(file, 'utf8'), /edited mid-turn/);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('justify-end'));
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
    assert.ok(frames.some((f) => f.t === 'preview.disk'));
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
    await submit(ws, sessionId);
    ws.close();

    // A new daemon on the same project = a restart after a crash.
    const restarted = createDaemon({ root, port: 0, token: TOKEN, log: () => {} });
    await restarted.start();
    daemons.push(restarted);

    const ws2 = await connect(restarted);
    const frames = await collect(ws2, { v: 1, id: 'h', t: 'hello', token: TOKEN }, ['notice']);
    const notice = frames.find((f) => f.t === 'notice');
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
    await submit(ws, sessionId, 'a', 'a');
    await submit(ws, sessionId, 'b', 'b');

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
    await submit(ws, sessionId);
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

  test('a lost CSS preview escalates to a real write', async () => {
    // A React re-render wipes injected CSS. Rather than show the developer a
    // change that silently vanished, write the file so screen matches source.
    const { daemon, file } = await setup([{ toolInput: COSMETIC }]);
    const { ws, sessionId } = await openSession(daemon);
    const { turnId } = (await submit(ws, sessionId)).find((f) => f.t === 'turn.patch');
    const [disk] = await collect(ws, { v: 1, id: 'l', t: 'preview.lost', sessionId, turnId }, ['preview.disk', 'error']);
    assert.equal(disk.t, 'preview.disk');
    assert.match(fs.readFileSync(file, 'utf8'), /justify-end/);
    // Now that it IS on disk, rejecting must actually revert it.
    await reject(ws, sessionId, turnId);
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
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
