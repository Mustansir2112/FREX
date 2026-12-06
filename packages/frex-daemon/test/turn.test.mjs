import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  runTurn,
  historySize,
  clearHistory,
  RecordedProvider,
  SessionStore,
  TurnError,
  hashSource,
  resolve,
  sniff,
} from '../dist/index.js';
import { collectJsxElements } from 'frex-plugin';

const MODAL = `export function Modal() {
  return (
    <div className="wrap">
      <footer className="flex">
        <button>Cancel</button>
      </footer>
    </div>
  );
}`;

const COSMETIC = {
  kind: 'cosmetic',
  rationale: 'Right-aligns the footer.',
  shadow_css: 'justify-content: flex-end;',
  edits: [{ search: '<footer className="flex">', replace: '<footer className="flex justify-end">' }],
};

let root, file;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-turn-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } }));
  file = path.join(root, 'src', 'Modal.tsx');
});
after(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => fs.writeFileSync(file, MODAL));

/** Open a real session against the fixture file, exactly as session.open would. */
function openSession(store) {
  const source = fs.readFileSync(file, 'utf8');
  const el = collectJsxElements(source, 'src/Modal.tsx').find((e) => e.tag === 'footer');
  const anchor = { id: el.id, file: 'src/Modal.tsx', line: el.line, col: el.col, tag: 'footer' };
  return store.open({
    anchor,
    selection: { anchor, rect: { x: 0, y: 0, w: 1, h: 1 }, computed: { display: 'flex' }, domSketch: '', ancestors: [], domTag: 'footer' },
    range: resolve(source, 'src/Modal.tsx', anchor).range,
    profile: sniff(root),
    sourceHash: hashSource(source),
  });
}

const deps = (provider, sessions) => ({ root, provider, model: 'claude-opus-5', effort: 'high', sessions });

describe('happy path', () => {
  test('returns a validated patch', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const out = await runTurn(s, 'right-align', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions));
    assert.equal(out.patch.kind, 'cosmetic');
    assert.equal(out.patch.edits[0].file, 'src/Modal.tsx');
    assert.match(out.turnId, /^[0-9a-f-]{36}$/);
  });

  test('forwards streamed deltas', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const seen = [];
    await runTurn(
      s,
      'right-align',
      deps(new RecordedProvider([{ toolInput: COSMETIC, deltas: ['think', 'ing'] }]), sessions),
      { onDelta: (d) => seen.push(d) },
    );
    assert.deepEqual(seen, ['think', 'ing']);
  });

  test('runTurn itself never writes — the journal owns every write', async () => {
    // Keeps the turn pipeline testable without touching the filesystem.
    const sessions = new SessionStore();
    const s = openSession(sessions);
    await runTurn(s, 'right-align', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions));
    assert.equal(fs.readFileSync(file, 'utf8'), MODAL);
  });

  test('a className-only edit routes to A', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const out = await runTurn(s, 'x', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions));
    assert.equal(out.route, 'A');
  });

  test('an edit that adds an element routes to B despite a cosmetic claim', async () => {
    // The model's self-assessment is a prior, not the decision: the AST says
    // this changes the tree, so scoped CSS could not reproduce it.
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const out = await runTurn(
      s,
      'x',
      deps(
        new RecordedProvider([
          {
            ...COSMETIC,
            edits: [{ search: '<button>Cancel</button>', replace: '<button>Cancel</button>\n        <button>OK</button>' }],
          },
        ].map((toolInput) => ({ toolInput }))),
        sessions,
      ),
    );
    assert.equal(out.route, 'B');
  });

  test('sends the composed context to the provider', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([{ toolInput: COSMETIC }]);
    await runTurn(s, 'right-align please', deps(provider, sessions));
    const { blocks } = provider.calls[0];
    assert.match(blocks.profileBlock, /styling_engine: tailwind/);
    assert.match(blocks.fileBlock, /<file path="src\/Modal.tsx">/);
    assert.match(blocks.turnBlock, /right-align please/);
    assert.match(blocks.turnBlock, /jsx_tag: footer/);
  });
});

describe('retry policy', () => {
  test('retries once on a retryable failure, feeding the error back', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([
      { throws: 'invalid patch: edits must be a non-empty array', retryable: true },
      { toolInput: COSMETIC },
    ]);
    const out = await runTurn(s, 'x', deps(provider, sessions));
    assert.equal(out.patch.kind, 'cosmetic');
    assert.equal(provider.calls.length, 2);
    assert.match(provider.calls[1].blocks.turnBlock, /previous_attempt_failed/);
    assert.match(provider.calls[1].blocks.turnBlock, /edits must be a non-empty array/);
  });

  test('the retry does not alter the cached blocks', async () => {
    // Feedback goes into the turn block only; touching profile or file would
    // throw away the cache on exactly the request that is already failing.
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([{ throws: 'bad', retryable: true }, { toolInput: COSMETIC }]);
    await runTurn(s, 'x', deps(provider, sessions));
    assert.equal(provider.calls[0].blocks.profileBlock, provider.calls[1].blocks.profileBlock);
    assert.equal(provider.calls[0].blocks.fileBlock, provider.calls[1].blocks.fileBlock);
  });

  test('does NOT retry a non-retryable failure', async () => {
    // Retrying a refusal or a 401 burns time and money for a guaranteed repeat.
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([{ throws: 'the model declined this request', retryable: false }, { toolInput: COSMETIC }]);
    await assert.rejects(runTurn(s, 'x', deps(provider, sessions)), (e) => e instanceof TurnError && e.code === 'LLM_FAILED');
    assert.equal(provider.calls.length, 1);
  });

  test('gives up after a single retry', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([
      { throws: 'bad 1', retryable: true },
      { throws: 'bad 2', retryable: true },
      { toolInput: COSMETIC },
    ]);
    await assert.rejects(runTurn(s, 'x', deps(provider, sessions)), /bad 2/);
    assert.equal(provider.calls.length, 2);
  });

  test('a schema-invalid response is retried', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([{ toolInput: { kind: 'nonsense' } }, { toolInput: COSMETIC }]);
    const out = await runTurn(s, 'x', deps(provider, sessions));
    assert.equal(out.patch.kind, 'cosmetic');
    assert.equal(provider.calls.length, 2);
  });
});

describe('external edits', () => {
  test('re-resolves when the file changed but the element still exists', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const oldLine = s.range.startLine;
    fs.writeFileSync(file, `// edited in the IDE\n// another line\n${MODAL}`);

    const provider = new RecordedProvider([{ toolInput: COSMETIC }]);
    await runTurn(s, 'x', deps(provider, sessions));

    const updated = sessions.get(s.id);
    assert.equal(updated.range.startLine, oldLine + 2);
    assert.equal(updated.sourceHash, hashSource(fs.readFileSync(file, 'utf8')));
    // And the model saw the CURRENT file, not the stale one.
    assert.match(provider.calls[0].blocks.fileBlock, /edited in the IDE/);
  });

  test('fails with FILE_CHANGED when the element is gone', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    fs.writeFileSync(file, 'export const Modal = () => <div>no footer anymore</div>;');
    await assert.rejects(
      runTurn(s, 'x', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions)),
      (e) => e instanceof TurnError && e.code === 'FILE_CHANGED',
    );
  });

  test('an unchanged file does not trigger re-resolution', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const before = sessions.get(s.id).range;
    await runTurn(s, 'x', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions));
    assert.equal(sessions.get(s.id).range, before);
  });
});

describe('conversation history', () => {
  test('a second turn in the same session carries the first turn forward', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const provider = new RecordedProvider([{ toolInput: COSMETIC }, { toolInput: COSMETIC }]);
    await runTurn(s, 'first', deps(provider, sessions));
    await runTurn(s, 'refine', deps(provider, sessions));
    assert.equal(provider.calls[0].history.length, 0);
    assert.ok(provider.calls[1].history.length > 0);
  });

  test('separate sessions do not share history', async () => {
    const sessions = new SessionStore();
    const a = openSession(sessions);
    const b = openSession(sessions);
    const provider = new RecordedProvider([{ toolInput: COSMETIC }, { toolInput: COSMETIC }]);
    await runTurn(a, 'one', deps(provider, sessions));
    await runTurn(b, 'two', deps(provider, sessions));
    assert.equal(provider.calls[1].history.length, 0);
  });

  test('closing a session releases its history — no leak per session', async () => {
    const sessions = new SessionStore(clearHistory);
    const s = openSession(sessions);
    await runTurn(s, 'x', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions));
    const before = historySize();
    sessions.close(s.id);
    assert.equal(historySize(), before - 1);
  });
});

describe('jail', () => {
  test('a session whose anchor escapes the root is refused', async () => {
    const sessions = new SessionStore();
    const s = openSession(sessions);
    const hostile = { ...s, anchor: { ...s.anchor, file: '../../etc/passwd.tsx' } };
    await assert.rejects(runTurn(hostile, 'x', deps(new RecordedProvider([{ toolInput: COSMETIC }]), sessions)));
  });
});
