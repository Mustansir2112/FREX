import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  readPageToken,
  observePageToken,
  isValidToken,
  TOKEN_META_NAME,
  readPagePort,
  observePagePort,
  isValidPort,
  PORT_META_NAME,
} from '../lib/pairing.js';

const GOOD = 'a1b2c3d4'.repeat(8); // 64 hex chars

const addMeta = (content: string) => {
  const m = document.createElement('meta');
  m.setAttribute('name', TOKEN_META_NAME);
  m.setAttribute('content', content);
  document.head.append(m);
  return m;
};

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('isValidToken', () => {
  it('accepts 64 hex characters', () => {
    expect(isValidToken(GOOD)).toBe(true);
  });

  it('rejects anything else', () => {
    for (const bad of ['', 'short', GOOD.toUpperCase(), GOOD + 'a', GOOD.slice(1) + 'z', null, 42, {}]) {
      expect(isValidToken(bad)).toBe(false);
    }
  });
});

describe('readPageToken', () => {
  it('returns null when the page has no meta tag', () => {
    // This is the ordinary case on a site FREX was never meant to touch.
    expect(readPageToken()).toBeNull();
  });

  it('reads a valid token', () => {
    addMeta(GOOD);
    expect(readPageToken()).toBe(GOOD);
  });

  it('refuses a malformed token rather than forwarding it', () => {
    // A page could inject its own meta tag; validating shape here means garbage
    // never reaches the background worker or the daemon.
    addMeta('not-a-token');
    expect(readPageToken()).toBeNull();
  });

  it('ignores a meta tag with no content', () => {
    const m = document.createElement('meta');
    m.setAttribute('name', TOKEN_META_NAME);
    document.head.append(m);
    expect(readPageToken()).toBeNull();
  });
});

describe('observePageToken', () => {
  it('fires immediately when the tag is already present', () => {
    addMeta(GOOD);
    const seen = vi.fn();
    observePageToken(seen);
    expect(seen).toHaveBeenCalledWith(GOOD);
  });

  it('fires when the tag appears later', async () => {
    const seen = vi.fn();
    observePageToken(seen);
    expect(seen).not.toHaveBeenCalled();

    addMeta(GOOD);
    await vi.waitFor(() => expect(seen).toHaveBeenCalledWith(GOOD));
  });

  it('fires only once', async () => {
    const seen = vi.fn();
    observePageToken(seen);
    addMeta(GOOD);
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));

    addMeta(GOOD);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('ignores a later malformed tag', async () => {
    const seen = vi.fn();
    observePageToken(seen);
    addMeta('garbage');
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).not.toHaveBeenCalled();
  });

  it('returns a disposer that stops observing', async () => {
    const seen = vi.fn();
    const stop = observePageToken(seen);
    stop();
    addMeta(GOOD);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).not.toHaveBeenCalled();
  });

  it('the immediate path returns a disposer that is safe to call', () => {
    addMeta(GOOD);
    expect(() => observePageToken(vi.fn())()).not.toThrow();
  });
});

describe('port discovery (no token in DOM)', () => {
  it('validates valid TCP port numbers', () => {
    expect(isValidPort(9999)).toBe(true);
    expect(isValidPort('9987')).toBe(true);
    expect(isValidPort(0)).toBe(false);
    expect(isValidPort(70000)).toBe(false);
    expect(isValidPort('abc')).toBe(false);
  });

  it('reads and observes <meta name="frex-port">', async () => {
    const m = document.createElement('meta');
    m.setAttribute('name', PORT_META_NAME);
    m.setAttribute('content', '9987');
    document.head.append(m);
    expect(readPagePort()).toBe(9987);

    const seen = vi.fn();
    observePagePort(seen);
    expect(seen).toHaveBeenCalledWith(9987);
  });
});
