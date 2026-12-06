import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ServerFrame } from 'frex-shared';
import {
  Transport,
  BACKOFF_MIN,
  BACKOFF_MAX,
  QUEUE_LIMIT,
  type SocketLike,
  type TransportStatus,
} from '../lib/transport.js';

const TOKEN = 'a'.repeat(64);

class FakeSocket implements SocketLike {
  static made: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  constructor(public url: string) {
    FakeSocket.made.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  /** test helper: server accepted the connection */
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }
  /** test helper: server dropped us */
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  deliver(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  get frames() {
    return this.sent.map((s) => JSON.parse(s));
  }
}

const factory = (url: string) => new FakeSocket(url);
const last = () => FakeSocket.made[FakeSocket.made.length - 1]!;

beforeEach(() => {
  FakeSocket.made = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('connection', () => {
  it('puts the token in the query string', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    expect(last().url).toBe(`ws://127.0.0.1:9999/?token=${TOKEN}`);
  });

  it('defaults to 127.0.0.1 rather than localhost', () => {
    // localhost resolves to ::1 first on Windows; spelling the IP removes the
    // ambiguity. The daemon binds both, but the client should not gamble.
    expect(new Transport({ token: TOKEN, factory }).url).toContain('127.0.0.1');
  });

  it('sends hello as the very first frame', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    last().accept();
    expect(last().frames[0]).toMatchObject({ t: 'hello', v: 1, token: TOKEN });
  });

  it('reports status transitions', () => {
    const seen: TransportStatus[] = [];
    const t = new Transport({ token: TOKEN, factory, onStatus: (s) => seen.push(s) });
    t.connect();
    last().accept();
    expect(seen).toEqual(['connecting', 'open']);
  });

  it('does not open a second socket while one exists', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    t.connect();
    expect(FakeSocket.made).toHaveLength(1);
  });
});

describe('queueing', () => {
  it('holds frames sent before the socket opens, then flushes them in order', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.send({ t: 'echo', payload: 'one' } as never);
    t.send({ t: 'echo', payload: 'two' } as never);
    expect(t.queued).toBe(2);

    last().accept();
    const types = last().frames.map((f) => f.payload ?? f.t);
    // hello first, then the queued frames in order.
    expect(types).toEqual(['hello', 'one', 'two']);
    expect(t.queued).toBe(0);
  });

  it('send() triggers a connection attempt on its own', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.send({ t: 'echo', payload: 'x' } as never);
    expect(FakeSocket.made).toHaveLength(1);
  });

  it('bounds the queue so an offline daemon cannot grow memory', () => {
    const t = new Transport({ token: TOKEN, factory });
    for (let i = 0; i < QUEUE_LIMIT + 10; i++) t.send({ t: 'echo', payload: String(i) } as never);
    expect(t.queued).toBe(QUEUE_LIMIT);

    last().accept();
    const payloads = last().frames.slice(1).map((f) => f.payload);
    // Oldest dropped, newest kept.
    expect(payloads[0]).toBe('10');
    expect(payloads.at(-1)).toBe(String(QUEUE_LIMIT + 9));
  });

  it('assigns each frame a unique id', () => {
    const t = new Transport({ token: TOKEN, factory });
    const a = t.send({ t: 'echo', payload: 'a' } as never);
    const b = t.send({ t: 'echo', payload: 'b' } as never);
    expect(a).not.toBe(b);
  });
});

describe('reconnect', () => {
  it('doubles the delay and caps it', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();

    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      delays.push(t.currentBackoff);
      last().drop();
      vi.advanceTimersByTime(BACKOFF_MAX);
    }
    expect(delays.slice(0, 5)).toEqual([250, 500, 1000, 2000, 4000]);
    expect(Math.max(...delays)).toBe(BACKOFF_MAX);
  });

  it('resets the ramp after a successful connection', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    last().drop();
    vi.advanceTimersByTime(BACKOFF_MIN);
    last().drop();
    vi.advanceTimersByTime(1000);
    expect(t.currentBackoff).toBeGreaterThan(BACKOFF_MIN);

    last().accept();
    expect(t.currentBackoff).toBe(BACKOFF_MIN);
  });

  it('actually reconnects when the timer fires', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    expect(FakeSocket.made).toHaveLength(1);
    last().drop();
    vi.advanceTimersByTime(BACKOFF_MIN);
    expect(FakeSocket.made).toHaveLength(2);
  });

  it('stops retrying on AUTH_FAILED — a bad token will never succeed', () => {
    const seen: Array<[TransportStatus, string | undefined]> = [];
    const t = new Transport({ token: TOKEN, factory, onStatus: (s, d) => seen.push([s, d]) });
    t.connect();
    last().drop(4001);

    vi.advanceTimersByTime(BACKOFF_MAX * 4);
    expect(FakeSocket.made).toHaveLength(1);
    expect(seen.at(-1)![1]).toMatch(/auth failed/i);
  });

  it('close() stops retrying', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    t.close();
    vi.advanceTimersByTime(BACKOFF_MAX * 4);
    expect(FakeSocket.made).toHaveLength(1);
  });

  it('reset() allows reconnecting after close()', () => {
    const t = new Transport({ token: TOKEN, factory });
    t.connect();
    t.close();
    t.reset();
    t.connect();
    expect(FakeSocket.made).toHaveLength(2);
  });
});

describe('inbound frames', () => {
  it('parses and forwards server frames', () => {
    const got: ServerFrame[] = [];
    const t = new Transport({ token: TOKEN, factory, onFrame: (f) => got.push(f) });
    t.connect();
    last().accept();
    last().deliver({ v: 1, id: 'h1', t: 'hello.ok', root: '/p', capabilities: ['echo'] });
    expect(got).toHaveLength(1);
    expect(got[0]!.t).toBe('hello.ok');
  });

  it('ignores malformed JSON rather than throwing', () => {
    const got: ServerFrame[] = [];
    const t = new Transport({ token: TOKEN, factory, onFrame: (f) => got.push(f) });
    t.connect();
    last().accept();
    expect(() => last().onmessage!({ data: '{not json' })).not.toThrow();
    expect(got).toHaveLength(0);
  });
});
