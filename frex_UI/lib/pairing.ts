/**
 * Reading the pairing token out of the page.
 *
 * The Vite plugin injects <meta name="frex-token"> into the dev HTML, and only
 * into pages served by the dev server the daemon is paired with. That is the
 * authorization signal: a random website has no meta tag, so it has no token.
 * See docs/01-HLD.md §5.3.
 */
export const TOKEN_META_NAME = 'frex-token';

/** Tokens are 32 bytes of hex. Validate before sending anywhere. */
const TOKEN_RE = /^[0-9a-f]{64}$/;

export function isValidToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value);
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
