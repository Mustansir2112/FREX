import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mintToken, checkToken, checkOrigin, checkHost, gate } from '../dist/index.js';

describe('mintToken', () => {
  test('is 256 bits of hex', () => {
    assert.match(mintToken(), /^[0-9a-f]{64}$/);
  });

  test('does not repeat', () => {
    assert.equal(new Set(Array.from({ length: 100 }, mintToken)).size, 100);
  });
});

describe('checkToken', () => {
  const token = mintToken();

  test('accepts the exact token', () => {
    assert.equal(checkToken(token, token), true);
  });

  test('rejects a near-miss', () => {
    const off = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
    assert.equal(checkToken(token, off), false);
  });

  test('rejects a prefix — no truncation attack', () => {
    assert.equal(checkToken(token, token.slice(0, 32)), false);
  });

  test('rejects non-strings without throwing', () => {
    for (const bad of [null, undefined, 42, {}, [], Buffer.from(token)]) {
      assert.equal(checkToken(token, bad), false);
    }
  });
});

describe('checkOrigin', () => {
  test('accepts loopback dev servers', () => {
    for (const ok of [
      'http://localhost:5173',
      'http://127.0.0.1:3000',
      'http://[::1]:5173',
      'https://localhost:5173',
      'http://localhost',
    ]) {
      assert.equal(checkOrigin(ok), true, ok);
    }
  });

  test('accepts our own extension worker', () => {
    // A WebSocket opened from the background service worker carries the
    // EXTENSION origin, not the page origin. A loopback-only allowlist would
    // reject the one client FREX exists to serve.
    assert.equal(checkOrigin('chrome-extension://abcdefghijklmnop'), true);
    assert.equal(checkOrigin('moz-extension://abcd-1234'), true);
  });

  test('rejects ordinary websites — the core of lock L2', () => {
    for (const bad of [
      'https://evil.com',
      'http://evil.com:9999',
      'https://localhost.evil.com',
      'http://127.0.0.1.evil.com',
      'http://notlocalhost',
      'file://',
      'null',
      '',
      undefined,
    ]) {
      assert.equal(checkOrigin(bad), false, String(bad));
    }
  });

  test('rejects a hostname that merely contains a loopback name', () => {
    assert.equal(checkOrigin('http://localhost.attacker.net'), false);
    assert.equal(checkOrigin('http://evil.com/#localhost'), false);
  });
});

describe('checkHost — DNS rebinding defence', () => {
  test('accepts loopback literals', () => {
    for (const ok of ['127.0.0.1:9999', 'localhost:9999', '[::1]:9999', 'localhost']) {
      assert.equal(checkHost(ok), true, ok);
    }
  });

  test('rejects a rebound attacker hostname', () => {
    // After rebinding, evil.com resolves to 127.0.0.1 but the browser still
    // sends Host: evil.com — which is what gives the attack away.
    for (const bad of ['evil.com:9999', 'attacker.test', '0.0.0.0:9999', '192.168.1.5:9999', '']) {
      assert.equal(checkHost(bad), false, String(bad));
    }
  });
});

describe('gate', () => {
  const token = mintToken();
  const good = { host: '127.0.0.1:9999', origin: 'http://localhost:5173', token };

  test('passes when all three locks pass', () => {
    assert.deepEqual(gate(token, good), { ok: true });
  });

  test('names which lock failed, for logging', () => {
    assert.deepEqual(gate(token, { ...good, host: 'evil.com' }), { ok: false, reason: 'host' });
    assert.deepEqual(gate(token, { ...good, origin: 'https://evil.com' }), { ok: false, reason: 'origin' });
    assert.deepEqual(gate(token, { ...good, token: 'nope' }), { ok: false, reason: 'token' });
  });

  test('a valid token does not rescue a bad origin', () => {
    assert.equal(gate(token, { ...good, origin: 'https://evil.com' }).ok, false);
  });

  test('a valid origin does not rescue a missing token', () => {
    assert.equal(gate(token, { ...good, token: null }).ok, false);
  });

  test('handles duplicated headers by taking the first', () => {
    assert.equal(gate(token, { ...good, origin: ['http://localhost:5173', 'https://evil.com'] }).ok, true);
    assert.equal(gate(token, { ...good, origin: ['https://evil.com', 'http://localhost:5173'] }).ok, false);
  });
});
