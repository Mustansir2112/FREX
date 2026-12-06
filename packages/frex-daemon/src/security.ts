/**
 * Locks L1-L3 from docs/01-HLD.md §2. (L4, the path jail, lives in fsjail.ts.)
 *
 * Each function here answers exactly one question and is pure, because these
 * are the checks that must never be "probably right".
 */
import crypto from 'node:crypto';

/** L3 — a 256-bit pairing token, minted once per daemon process. */
export function mintToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Constant-time token comparison.
 *
 * The length check short-circuits because timingSafeEqual throws on unequal
 * lengths. Leaking the length is fine — the length is not secret, the bytes are.
 */
export function checkToken(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * L2 — origin allowlist.
 *
 * Two families are allowed, for different reasons:
 *
 *   loopback http(s)  — a dev server page. This is the lock that stops
 *                       https://evil.com reaching the daemon from a tab.
 *
 *   *-extension://    — OUR OWN background service worker. A WebSocket opened
 *                       from an extension worker carries the extension's
 *                       origin, not the page's, so a loopback-only allowlist
 *                       would reject the one client we exist to serve.
 *
 * Allowing the extension scheme does mean *any* installed extension passes L2.
 * That is intentional and is precisely why L3 exists: the token is what makes
 * the daemon serve exactly one paired client. L2's job is only to keep ordinary
 * web pages out.
 */
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;
const EXTENSION_ORIGIN = /^(chrome-extension|moz-extension|safari-web-extension):\/\/[a-z0-9-]+$/i;

export function checkOrigin(origin: unknown): boolean {
  if (typeof origin !== 'string' || origin.length === 0) return false;
  return LOOPBACK_ORIGIN.test(origin) || EXTENSION_ORIGIN.test(origin);
}

/**
 * L2b — DNS-rebinding defence via the Host header.
 *
 * A rebound request arrives with the attacker's hostname in Host (the browser
 * still believes it is talking to evil.com, which now resolves to 127.0.0.1).
 * Requiring a loopback literal rejects it before any handler runs.
 *
 * `localhost` is allowed because rebinding cannot produce it: to send
 * Host: localhost the victim must already be on a loopback origin.
 */
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

export function checkHost(host: unknown): boolean {
  if (typeof host !== 'string' || host.length === 0) return false;
  return LOOPBACK_HOST.test(host);
}

export type GateInput = {
  host?: string | string[];
  origin?: string | string[];
  token?: string | null;
};

export type GateResult = { ok: true } | { ok: false; reason: 'host' | 'origin' | 'token' };

/**
 * The full pre-upgrade gate. Order matters only for diagnostics; all three must
 * pass. Returns a reason rather than throwing so the caller can log it without
 * telling the client which lock it tripped.
 */
export function gate(expectedToken: string, input: GateInput): GateResult {
  const one = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);
  if (!checkHost(one(input.host))) return { ok: false, reason: 'host' };
  if (!checkOrigin(one(input.origin))) return { ok: false, reason: 'origin' };
  if (!checkToken(expectedToken, input.token)) return { ok: false, reason: 'token' };
  return { ok: true };
}
