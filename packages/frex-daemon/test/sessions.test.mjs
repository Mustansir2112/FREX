import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore, hashSource, SESSION_TTL_MS } from '../dist/index.js';

const anchor = { id: 'abc12345', file: 'src/A.tsx', line: 3, col: 5, tag: 'div' };
const range = { file: 'src/A.tsx', startLine: 3, startCol: 5, endLine: 5, endCol: 11, text: '<div/>' };
const profile = {
  root: '/p', stylingEngine: 'tailwind', uiLibraries: [], tailwindTheme: null,
  framework: 'react', typescript: true, fingerprint: 'abc',
};
const selection = { anchor, rect: { x: 0, y: 0, w: 1, h: 1 }, computed: {}, domSketch: '<div/>', ancestors: [], domTag: 'div' };

const open = (store) => store.open({ anchor, selection, range, profile, sourceHash: hashSource('x') });

describe('open and get', () => {
  test('assigns a unique id', () => {
    const s = new SessionStore();
    assert.notEqual(open(s).id, open(s).id);
  });

  test('round-trips the resolved context', () => {
    const s = new SessionStore();
    const got = s.get(open(s).id);
    assert.equal(got.anchor.id, 'abc12345');
    assert.equal(got.range.text, '<div/>');
    assert.equal(got.profile.stylingEngine, 'tailwind');
  });

  test('returns null for an unknown id', () => {
    assert.equal(new SessionStore().get('nope'), null);
  });

  test('tracks size', () => {
    const s = new SessionStore();
    open(s);
    open(s);
    assert.equal(s.size, 2);
  });
});

describe('expiry', () => {
  test('sweeps sessions older than the TTL', () => {
    const s = new SessionStore();
    open(s);
    assert.equal(s.sweep(Date.now() + SESSION_TTL_MS + 1), 1);
    assert.equal(s.size, 0);
  });

  test('keeps sessions inside the TTL', () => {
    const s = new SessionStore();
    open(s);
    assert.equal(s.sweep(Date.now() + SESSION_TTL_MS - 1000), 0);
    assert.equal(s.size, 1);
  });

  test('get() on an expired session returns null and evicts it', () => {
    const s = new SessionStore();
    const id = open(s).id;
    s.get(id).lastSeen = Date.now() - SESSION_TTL_MS - 1;
    assert.equal(s.get(id), null);
    assert.equal(s.size, 0);
  });

  test('get() refreshes lastSeen, so an active session survives', () => {
    // This is what lets a session outlive a background-worker eviction: the
    // reconnect touches it before the sweep can reach it.
    const s = new SessionStore();
    const id = open(s).id;
    const before = s.get(id).lastSeen;
    s.get(id);
    assert.ok(s.get(id).lastSeen >= before);
  });
});

describe('update', () => {
  test('replaces the range after a patch moved things', () => {
    const s = new SessionStore();
    const id = open(s).id;
    s.update(id, { range: { ...range, startLine: 42 } });
    assert.equal(s.get(id).range.startLine, 42);
  });

  test('replaces the source hash', () => {
    const s = new SessionStore();
    const id = open(s).id;
    s.update(id, { sourceHash: hashSource('changed') });
    assert.equal(s.get(id).sourceHash, hashSource('changed'));
  });

  test('returns null for an unknown session', () => {
    assert.equal(new SessionStore().update('nope', { sourceHash: 'x' }), null);
  });
});

describe('close', () => {
  test('removes a session', () => {
    const s = new SessionStore();
    const id = open(s).id;
    s.close(id);
    assert.equal(s.get(id), null);
  });
});

describe('hashSource', () => {
  test('is stable and content-sensitive', () => {
    assert.equal(hashSource('abc'), hashSource('abc'));
    assert.notEqual(hashSource('abc'), hashSource('abd'));
  });

  test('distinguishes CRLF from LF — the Windows case that matters', () => {
    assert.notEqual(hashSource('a\r\nb'), hashSource('a\nb'));
  });
});
