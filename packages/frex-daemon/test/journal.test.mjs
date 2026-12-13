import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Journal, JournalError, sha1 } from '../dist/index.js';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-journal-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const ORIGINAL = 'export const A = () => <div className="a" />;\n';
const PATCHED = 'export const A = () => <div className="b" />;\n';

let n = 0;
let root, rel, abs, journal;

beforeEach(() => {
  root = path.join(base, `p${n++}`);
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  rel = 'src/A.tsx';
  abs = path.join(root, 'src', 'A.tsx');
  fs.writeFileSync(abs, ORIGINAL);
  journal = new Journal(root);
});

const read = () => fs.readFileSync(abs, 'utf8');
const writeTurn = (turnId = 't1', session = 's1', content = PATCHED) =>
  journal.write(turnId, session, rel, abs, content, sha1(read()));

describe('setup', () => {
  test('self-ignores .frex without touching the developer\'s .gitignore', () => {
    assert.equal(fs.readFileSync(path.join(root, '.frex', '.gitignore'), 'utf8'), '*\n');
    assert.equal(fs.existsSync(path.join(root, '.gitignore')), false);
  });

  test('does not clobber an existing .frex/.gitignore', () => {
    fs.writeFileSync(path.join(root, '.frex', '.gitignore'), 'custom\n');
    new Journal(root);
    assert.equal(fs.readFileSync(path.join(root, '.frex', '.gitignore'), 'utf8'), 'custom\n');
  });
});

describe('write', () => {
  test('writes the new content', () => {
    writeTurn();
    assert.equal(read(), PATCHED);
  });

  test('backs up the original bytes before writing', () => {
    const e = writeTurn();
    assert.equal(fs.readFileSync(path.join(root, e.backup), 'utf8'), ORIGINAL);
  });

  test('records before and after hashes', () => {
    const e = writeTurn();
    assert.equal(e.state, 'written');
    assert.equal(e.sha1Before, sha1(ORIGINAL));
    assert.equal(e.sha1After, sha1(PATCHED));
  });

  test('REFUSES when the file changed since the model read it', () => {
    // The developer saved in their editor while the model was generating.
    // Writing now would silently discard their change.
    const stale = sha1(read());
    fs.writeFileSync(abs, `${ORIGINAL}// developer's unsaved thought\n`);
    assert.throws(
      () => journal.write('t1', 's1', rel, abs, PATCHED, stale),
      (e) => e instanceof JournalError && e.code === 'FILE_CHANGED',
    );
    assert.match(read(), /developer's unsaved thought/);
  });

  test('a refused write leaves no journal entry behind', () => {
    const stale = sha1(read());
    fs.writeFileSync(abs, 'changed');
    assert.throws(() => journal.write('t1', 's1', rel, abs, PATCHED, stale));
    assert.equal(journal.get('t1'), null);
  });

  test('leaves no temp files behind', () => {
    writeTurn();
    assert.deepEqual(fs.readdirSync(path.join(root, '.frex', 'tmp')), []);
  });

  test('never drops a temp file next to the source — the dev server would see it', () => {
    writeTurn();
    assert.deepEqual(fs.readdirSync(path.join(root, 'src')), ['A.tsx']);
  });

  test('preserves CRLF and BOM bytes exactly', () => {
    const bytes = '﻿line1\r\nline2\r\n';
    journal.write('t1', 's1', rel, abs, bytes, sha1(read()));
    assert.equal(fs.readFileSync(abs, 'utf8'), bytes);
  });
});

describe('rollback', () => {
  test('restores the original bytes', () => {
    writeTurn();
    journal.rollback('t1');
    assert.equal(read(), ORIGINAL);
    assert.equal(journal.get('t1').state, 'reverted');
  });

  test('REFUSES when the developer edited the file after FREX wrote it', () => {
    // Reverting now would destroy their edit along with ours.
    writeTurn();
    fs.writeFileSync(abs, `${PATCHED}// developer kept typing\n`);
    assert.throws(
      () => journal.rollback('t1'),
      (e) => e instanceof JournalError && e.code === 'FILE_CHANGED',
    );
    assert.match(read(), /developer kept typing/);
    assert.equal(journal.get('t1').state, 'written');
  });

  test('stacked previews unwind newest-first; the older one cannot jump the queue', () => {
    // Turn 2 is a refinement written on top of turn 1. Reverting turn 1 first
    // would restore the ORIGINAL and silently discard turn 2 — so it must refuse.
    writeTurn('t1', 's1', 'v1\n');
    writeTurn('t2', 's1', 'v2\n');

    assert.throws(() => journal.rollback('t1'), (e) => e.code === 'FILE_CHANGED');
    assert.equal(read(), 'v2\n');

    journal.rollback('t2');
    assert.equal(read(), 'v1\n');
    journal.rollback('t1');
    assert.equal(read(), ORIGINAL);
  });

  test('cannot roll back twice', () => {
    writeTurn();
    journal.rollback('t1');
    assert.throws(() => journal.rollback('t1'), (e) => e.code === 'BAD_STATE');
  });

  test('cannot roll back an unknown turn', () => {
    assert.throws(() => journal.rollback('nope'), (e) => e.code === 'NOT_FOUND');
  });

  test('cannot roll back a committed turn', () => {
    writeTurn();
    journal.commitSession('s1');
    assert.throws(() => journal.rollback('t1'), (e) => e.code === 'BAD_STATE');
  });

  test('reports a missing backup rather than writing garbage', () => {
    const e = writeTurn();
    fs.rmSync(path.join(root, e.backup));
    assert.throws(() => journal.rollback('t1'), (err) => err.code === 'IO');
    assert.equal(read(), PATCHED);
  });
});

describe('commit', () => {
  test('commits every written preview in the session', () => {
    writeTurn('t1', 's1', 'v1\n');
    writeTurn('t2', 's1', 'v2\n');
    const committed = journal.commitSession('s1');
    assert.deepEqual(committed.map((e) => e.turnId).sort(), ['t1', 't2']);
    assert.equal(read(), 'v2\n');
  });

  test('does not touch other sessions', () => {
    writeTurn('t1', 's1', 'v1\n');
    journal.commitSession('other');
    assert.equal(journal.get('t1').state, 'written');
  });

  test('returns nothing when there is nothing to commit', () => {
    assert.deepEqual(journal.commitSession('s1'), []);
  });
});

describe('persistence and crash recovery', () => {
  test('state survives a new Journal instance — i.e. a daemon restart', () => {
    writeTurn();
    assert.equal(new Journal(root).get('t1').state, 'written');
  });

  test('unreviewed previews are reported as pending after a restart', () => {
    writeTurn('t1', 's1');
    const fresh = new Journal(root);
    assert.deepEqual(fresh.pending().map((e) => e.turnId), ['t1']);
  });

  test('revertPending undoes orphans newest-first', () => {
    writeTurn('t1', 's1', 'v1\n');
    writeTurn('t2', 's1', 'v2\n');
    const { reverted, refused } = new Journal(root).revertPending();
    assert.equal(refused.length, 0);
    assert.deepEqual(reverted.map((e) => e.turnId), ['t2', 't1']);
    assert.equal(read(), ORIGINAL);
  });

  test('revertPending refuses orphans the developer has since edited', () => {
    writeTurn();
    fs.writeFileSync(abs, 'developer edit after the crash\n');
    const { reverted, refused } = new Journal(root).revertPending();
    assert.equal(reverted.length, 0);
    assert.equal(refused.length, 1);
    assert.equal(read(), 'developer edit after the crash\n');
  });

  test('keepPending commits orphans', () => {
    writeTurn();
    new Journal(root).keepPending();
    assert.equal(new Journal(root).pending().length, 0);
    assert.equal(read(), PATCHED);
  });

  test('a torn final line from a crash does not lose earlier entries', () => {
    writeTurn();
    fs.appendFileSync(path.join(root, '.frex', 'journal.jsonl'), '{"turnId":"t2","sta');
    assert.equal(new Journal(root).get('t1').state, 'written');
  });

  test('a crash between backup and write leaves a staged orphan that is safely abandoned', () => {
    // Simulate: the "staged" line was appended, then the process died.
    fs.appendFileSync(
      path.join(root, '.frex', 'journal.jsonl'),
      `${JSON.stringify({ turnId: 'tx', sessionId: 's', file: rel, state: 'staged', sha1Before: sha1(ORIGINAL), sha1After: null, backup: '.frex/backups/tx/src/A.tsx', ts: Date.now() })}\n`,
    );
    const j = new Journal(root);
    assert.equal(j.pending().length, 1);
    j.revertPending();
    assert.equal(j.get('tx').state, 'abandoned');
    assert.equal(read(), ORIGINAL);
  });
});

describe('gc', () => {
  test('keeps backups of the newest finished turns and drops older ones', () => {
    for (let i = 0; i < 5; i++) {
      writeTurn(`t${i}`, `s${i}`, `v${i}\n`);
      journal.commitSession(`s${i}`);
    }
    const removed = journal.gc(2);
    assert.equal(removed, 3);
    const left = fs.readdirSync(path.join(root, '.frex', 'backups'));
    assert.equal(left.length, 2);
  });

  test('never deletes the backup of an unreviewed preview', () => {
    writeTurn('keep', 'live');
    for (let i = 0; i < 3; i++) {
      writeTurn(`t${i}`, `s${i}`, `v${i}\n`);
      journal.commitSession(`s${i}`);
    }
    journal.gc(0);
    assert.ok(fs.existsSync(path.join(root, journal.get('keep').backup)));
  });
});

describe('multi-file batch failure recovery', () => {
  test('rejects duplicate canonical paths in writeBatch without writing disk', () => {
    assert.throws(
      () =>
        journal.writeBatch('dup1', 's1', [
          { rel: 'src/A.tsx', abs, content: PATCHED, expectedSha1: sha1(ORIGINAL) },
          { rel: 'src/../src/A.tsx', abs, content: 'x', expectedSha1: sha1(ORIGINAL) },
        ]),
      (e) => e instanceof JournalError && e.code === 'BAD_STATE',
    );
    assert.equal(read(), ORIGINAL);
  });

  test('rolls back earlier written file if second write fails mid-batch', () => {
    const absB = path.join(root, 'src', 'B.tsx');
    const origB = 'export const B = 1;\n';
    fs.writeFileSync(absB, origB);

    let writes = 0;
    assert.throws(
      () =>
        journal.writeBatch(
          'midfail',
          's1',
          [
            { rel: 'src/A.tsx', abs, content: PATCHED, expectedSha1: sha1(ORIGINAL) },
            { rel: 'src/B.tsx', abs: absB, content: 'export const B = 2;\n', expectedSha1: sha1(origB) },
          ],
          {
            writer: (dir, targetAbs, content) => {
              writes++;
              if (writes === 2) throw new Error('simulated ENOSPC on second file');
              fs.writeFileSync(targetAbs, content);
            },
          },
        ),
      (e) => e instanceof JournalError && e.code === 'IO',
    );

    assert.equal(read(), ORIGINAL);
    assert.equal(fs.readFileSync(absB, 'utf8'), origB);
    assert.equal(journal.pending().length, 0);
  });

  test('records recovery_required and preserves backups if partial rollback ALSO fails', () => {
    const absB = path.join(root, 'src', 'B.tsx');
    const origB = 'export const B = 1;\n';
    fs.writeFileSync(absB, origB);

    let writes = 0;
    assert.throws(
      () =>
        journal.writeBatch(
          'rb-fail',
          's1',
          [
            { rel: 'src/A.tsx', abs, content: PATCHED, expectedSha1: sha1(ORIGINAL) },
            { rel: 'src/B.tsx', abs: absB, content: 'export const B = 2;\n', expectedSha1: sha1(origB) },
          ],
          {
            writer: (_dir, targetAbs, content) => {
              writes++;
              if (writes === 1) {
                fs.writeFileSync(targetAbs, content);
                return;
              }
              throw new Error('simulated persistent I/O failure');
            },
          },
        ),
      (e) => e instanceof JournalError && e.message.includes('partial rollback failures'),
    );

    const rec = journal.recoveryRequired();
    assert.equal(rec.length, 1);
    assert.equal(rec[0].file, 'src/A.tsx');
    journal.gc(0);
    assert.ok(fs.existsSync(path.join(root, rec[0].backup)), 'backup of recovery_required tx must survive gc');
  });

  test('rollback refuses corrupted backup before overwriting disk', () => {
    const entry = writeTurn('corrupt-bkp', 's1');
    fs.writeFileSync(path.join(root, entry.backup), 'corrupted bytes');
    assert.throws(
      () => journal.rollbackTurn('corrupt-bkp'),
      (e) => e instanceof JournalError && e.message.includes('backup integrity'),
    );
    assert.equal(read(), PATCHED);
  });
});
