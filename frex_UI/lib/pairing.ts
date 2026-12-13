/**
 * Page-side pairing discovery.
 *
 * Security model:
 *   The Vite plugin injects ONLY the non-secret <meta name="frex-port"> tag into
 *   dev HTML. The background service worker reads the daemon pairing token from
 *   the Vite dev middleware (`POST /__frex/pair`, gated on `Origin: chrome-extension://...`)
 *   so untrusted page scripts can never read the credential from the DOM.
 *
 * Legacy `TOKEN_META_NAME` helpers remain for older local plugin instances and tests.
 */
export const TOKEN_META_NAME = 'frex-token';
export const PORT_META_NAME = 'frex-port';
export const DEFAULT_DAEMON_PORT = 9999;

/** Tokens are 32 bytes of hex. Validate before sending anywhere. */
const TOKEN_RE = /^[0-9a-f]{64}$/;

export function isValidToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

export function isValidPort(value: unknown): value is number {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535;
}

export function readPagePort(doc: Document = document): number | null {
  const meta = doc.querySelector(`meta[name="${PORT_META_NAME}"]`);
  const content = meta?.getAttribute('content');
  if (!content) return null;
  const n = Number(content);
  return isValidPort(n) ? n : null;
}

export function observePagePort(
  onPort: (port: number) => void,
  doc: Document = document,
  timeoutMs = 10_000,
): () => void {
  const immediate = readPagePort(doc);
  if (immediate !== null) {
    onPort(immediate);
    return () => {};
  }

  const observer = new MutationObserver(() => {
    const port = readPagePort(doc);
    if (port !== null) {
      observer.disconnect();
      clearTimeout(timer);
      onPort(port);
    }
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });

  const timer = setTimeout(() => observer.disconnect(), timeoutMs);
  return () => {
    observer.disconnect();
    clearTimeout(timer);
  };
}

export function readPageToken(doc: Document = document): string | null {
  const meta = doc.querySelector(`meta[name="${TOKEN_META_NAME}"]`);
  const content = meta?.getAttribute('content');
  return isValidToken(content) ? content : null;
}

/**
 * The plugin injects at HTML-transform time, so the tag is present before the
 * content script runs at document_idle. But a dev server that restarts pairing
 * mid-session can add it later, so watch briefly rather than sampling once.
 */
export function observePageToken(
  onToken: (token: string) => void,
  doc: Document = document,
  timeoutMs = 10_000,
): () => void {
  const immediate = readPageToken(doc);
  if (immediate) {
    onToken(immediate);
    return () => {};
  }

  const observer = new MutationObserver(() => {
    const token = readPageToken(doc);
    if (token) {
      observer.disconnect();
      clearTimeout(timer);
      onToken(token);
    }
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });

  const timer = setTimeout(() => observer.disconnect(), timeoutMs);
  return () => {
    observer.disconnect();
    clearTimeout(timer);
  };
}
