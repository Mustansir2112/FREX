/**
 * The daemon connection, owned by the background service worker.
 *
 * Why here and not the content script (docs/01-HLD.md §3):
 *   1. page CSP cannot interfere with a worker's connections
 *   2. it survives page reloads — which Route B structural patches cause
 *   3. one socket per browser instead of one per tab
 *   4. the pairing token never enters a world the page can influence
 *
 * The socket is treated as disposable: MV3 evicts idle workers, so this
 * reconnects rather than assuming it stays up.
 */
import { PROTOCOL_VERSION, type ClientFrame, type ServerFrame } from 'frex-shared';

export type TransportStatus = 'idle' | 'connecting' | 'open' | 'closed';

/** The slice of WebSocket we use, so tests can supply a fake. */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type TransportOptions = {
  host?: string;
  port?: number;
  token: string;
  onFrame?: (frame: ServerFrame) => void;
  onStatus?: (status: TransportStatus, detail?: string) => void;
  factory?: (url: string) => SocketLike;
};

export const BACKOFF_MIN = 250;
export const BACKOFF_MAX = 4000;
/** Frames queued while the socket is down. Bounded so an offline daemon cannot grow memory without limit. */
export const QUEUE_LIMIT = 32;

const OPEN = 1;

export class Transport {
  private sock: SocketLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoff = BACKOFF_MIN;
  private stopped = false;
  private queue: ClientFrame[] = [];
  private seq = 0;

  private readonly host: string;
  private readonly port: number;
  private readonly token: string;
  private readonly factory: (url: string) => SocketLike;
  private readonly onFrame?: (frame: ServerFrame) => void;
  private readonly onStatus?: (status: TransportStatus, detail?: string) => void;

  status: TransportStatus = 'idle';

  constructor(opts: TransportOptions) {
    // 127.0.0.1 rather than localhost: on Windows `localhost` resolves to ::1
    // first, and spelling it explicitly removes that ambiguity. The daemon
    // binds both loopback addresses either way.
    this.host = opts.host ?? '127.0.0.1';
    this.port = opts.port ?? 9999;
    this.token = opts.token;
    this.onFrame = opts.onFrame;
    this.onStatus = opts.onStatus;
    this.factory = opts.factory ?? ((url) => new WebSocket(url) as unknown as SocketLike);
  }

  get url(): string {
    return `ws://${this.host}:${this.port}/?token=${encodeURIComponent(this.token)}`;
  }

  nextId(): string {
    return `c${++this.seq}`;
  }

  connect(): void {
    if (this.stopped || this.sock) return;
    this.setStatus('connecting');

    let sock: SocketLike;
    try {
      sock = this.factory(this.url);
    } catch (err) {
      this.scheduleReconnect(String(err));
      return;
    }
    this.sock = sock;

    sock.onopen = () => {
      this.backoff = BACKOFF_MIN; // a successful connection resets the ramp
      this.setStatus('open');
      // hello must be the first frame; the daemon closes the socket otherwise.
      this.write({ v: PROTOCOL_VERSION, id: this.nextId(), t: 'hello', token: this.token });
      const pending = this.queue;
      this.queue = [];
      for (const f of pending) this.write(f);
    };

    sock.onmessage = (ev) => {
      let frame: unknown;
      try {
        frame = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      this.onFrame?.(frame as ServerFrame);
    };

    sock.onerror = () => {
      // 'error' is always followed by 'close'; let close own the reconnect so
      // we never schedule two.
    };

    sock.onclose = (ev) => {
      this.sock = null;
      // 4001 is AUTH_FAILED. Retrying a rejected token just spins — the user
      // has to re-pair, so surface it and stop.
      if (ev?.code === 4001) {
        this.stopped = true;
        this.setStatus('closed', 'auth failed — re-pair FREX');
        return;
      }
      this.scheduleReconnect(ev?.reason);
    };
  }

  send(frame: Omit<ClientFrame, 'v' | 'id'> & Partial<Pick<ClientFrame, 'id'>>): string {
    const full = { v: PROTOCOL_VERSION, id: frame.id ?? this.nextId(), ...frame } as ClientFrame;
    if (this.sock && this.sock.readyState === OPEN) {
      this.write(full);
    } else {
      if (this.queue.length >= QUEUE_LIMIT) this.queue.shift();
      this.queue.push(full);
      this.connect();
    }
    return full.id;
  }

  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.sock?.close();
    this.sock = null;
    this.setStatus('closed');
  }

  /** Resume after close() — used when the user re-pairs. */
  reset(): void {
    this.stopped = false;
    this.backoff = BACKOFF_MIN;
    this.setStatus('idle');
  }

  get queued(): number {
    return this.queue.length;
  }

  get currentBackoff(): number {
    return this.backoff;
  }

  private write(frame: ClientFrame): void {
    try {
      this.sock?.send(JSON.stringify(frame));
    } catch {
      // Socket died between the readyState check and the send.
    }
  }

  private scheduleReconnect(detail?: string): void {
    if (this.stopped) return;
    this.setStatus('closed', detail);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX);
  }

  private setStatus(status: TransportStatus, detail?: string): void {
    this.status = status;
    this.onStatus?.(status, detail);
  }
}
