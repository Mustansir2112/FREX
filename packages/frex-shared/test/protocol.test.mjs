import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isClientFrame, DEFAULT_PROVIDERS } from '../dist/index.js';

test('DEFAULT_PROVIDERS defaults to user-specified priority order', () => {
  const ids = DEFAULT_PROVIDERS.map((p) => p.id);
  assert.deepEqual(ids, ['claude', 'gemini', 'openai', 'groq']);
  assert.equal(DEFAULT_PROVIDERS[0].priority, 1);
  assert.equal(DEFAULT_PROVIDERS[1].priority, 2);
  assert.equal(DEFAULT_PROVIDERS[2].priority, 3);
  assert.equal(DEFAULT_PROVIDERS[3].priority, 4);
});

test('isClientFrame recognises config.set and config.get frames', () => {
  assert.equal(
    isClientFrame({
      v: 1,
      id: 'req_1',
      t: 'config.set',
      config: { providers: DEFAULT_PROVIDERS },
    }),
    true
  );

  assert.equal(
    isClientFrame({
      v: 1,
      id: 'req_3',
      t: 'config.get',
    }),
    true
  );

  assert.equal(isClientFrame({ t: 'config.set' }), false);
  assert.equal(isClientFrame(null), false);
});

test('isClientFrame recognises scoped turn.submit frames', () => {
  assert.equal(
    isClientFrame({
      v: 1,
      id: 'req_4',
      t: 'turn.submit',
      sessionId: 'sess_1',
      prompt: 'make this button red',
      scope: 'instance',
    }),
    true
  );

  // Reject malformed payloads, missing fields, bad scopes, unknown frames
  assert.equal(
    isClientFrame({ v: 1, id: 'r', t: 'turn.submit', sessionId: 's', prompt: 123 }),
    false
  );
  assert.equal(
    isClientFrame({ v: 1, id: 'r', t: 'turn.submit', sessionId: 's', prompt: 'ok', scope: 'admin' }),
    false
  );
  assert.equal(isClientFrame({ v: 1, id: 'r', t: 'turn.preview', sessionId: 's', turnId: 't' }), true);
  assert.equal(isClientFrame({ v: 1, id: 'r', t: 'turn.preview', sessionId: 's' }), false);
  assert.equal(isClientFrame({ v: 1, id: 'r', t: 'session.resume', sessionId: 's' }), true);
  assert.equal(isClientFrame({ v: 1, id: 'r', t: 'unknown.cmd' }), false);
});
