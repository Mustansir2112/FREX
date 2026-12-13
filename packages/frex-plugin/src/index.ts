/**
 * FREX Vite plugin.
 *
 * Injects data-frex-id / data-frex-loc into every JSX element during dev, so
 * the browser extension can map a clicked DOM node back to its source.
 *
 * Usage in a consuming project:
 *
 *   import { frex } from 'frex-plugin';
 *   export default defineConfig({ plugins: [frex(), react()] });
 *
 * See docs/02-LLD.md §3.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { annotate } from './annotate.js';
import { toRelPosix } from './collect.js';

export { annotate } from './annotate.js';
export { collectJsxElements, anchorId, toRelPosix } from './collect.js';
export type { JsxElementInfo } from './collect.js';

export type FrexOptions = {
  /**
   * Port the FREX daemon listens on. Defaults to $FREX_PORT, then 9999.
   * The env var lets a developer run the daemon on another port without
   * editing vite.config.ts — which matters when two projects are open.
   */
  port?: number;
  /** Extra logging during transform. Default false. */
  debug?: boolean;
};

const JSX_RE = /\.[jt]sx$/;

const DEFAULT_PORT = 9999;

function resolvePort(explicit?: number): number {
  if (Number.isInteger(explicit)) return explicit!;
  const fromEnv = Number(process.env.FREX_PORT);
  return Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_PORT;
}

function readDaemonToken(port: number): string | null {
  const home = process.env.FREX_HOME?.trim() || path.join(os.homedir(), '.frex');
  const lock = path.join(home, `daemon-${port}.json`);
  try {
    const parsed = JSON.parse(fs.readFileSync(lock, 'utf8')) as { token?: string };
    return typeof parsed.token === 'string' && /^[0-9a-f]{64}$/.test(parsed.token) ? parsed.token : null;
  } catch {
    return null;
  }
}

export function frex(opts: FrexOptions = {}): Plugin {
  const port = resolvePort(opts.port);
  const debug = opts.debug ?? false;

  let root = process.cwd();
  let enabled = false;
  let token: string | null = null;
  let count = 0;

  return {
    name: 'frex',

    apply: 'serve',
    enforce: 'pre',

    configResolved(config) {
      root = config.root;
      enabled = config.command === 'serve';
    },

    buildStart() {
      if (!enabled) return;
      token = readDaemonToken(port);
      count = 0;
      if (debug) {
        this.warn(token ? `[frex] paired with daemon on ${port}` : '[frex] no daemon lockfile; annotating anyway');
      }
    },

    transformIndexHtml() {
      if (!enabled) return;
      // Only expose the daemon port in DOM — NEVER put the secret pairing token
      // into page HTML where untrusted page scripts can read it. The extension
      // background worker fetches the token via the Origin-gated /__frex/pair
      // dev middleware instead.
      return [
        {
          tag: 'meta',
          attrs: { name: 'frex-port', content: String(port) },
          injectTo: 'head' as const,
        },
      ];
    },

    transform(code, id) {
      if (!enabled) return null;

      // Vite appends query params (?t=..., ?v=...) for HMR and deps.
      const file = id.split('?')[0];
      if (!JSX_RE.test(file)) return null;
      if (file.includes('node_modules')) return null;
      if (file.includes('/.frex/') || file.includes('\\.frex\\')) return null;

      const rel = toRelPosix(root, file);
      const result = annotate(code, rel);
      if (!result) return null;

      count++;
      if (debug) this.warn(`[frex] annotated ${rel}`);
      return result;
    },

    configureServer(server) {
      server.middlewares.use('/__frex/pair', (req, res) => {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
        const host = typeof req.headers.host === 'string' ? req.headers.host : '';
        const isExtensionOrigin = /^(?:chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(origin);
        const isLoopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);

        if (!isExtensionOrigin || !isLoopbackHost) {
          res.statusCode = 403;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'extension origin and loopback host required' }));
          return;
        }

        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
        res.setHeader('access-control-allow-headers', 'content-type');
        res.setHeader('cache-control', 'no-store');

        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        const activeToken = readDaemonToken(port) || token;
        if (!activeToken) {
          res.statusCode = 503;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'daemon lockfile unavailable' }));
          return;
        }
        token = activeToken;
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, port, root, token: activeToken }));
      });

      server.httpServer?.once('listening', () => {
        // Deferred so this prints after Vite's own banner.
        setTimeout(() => {
          server.config.logger.info(
            `  \x1b[35m➜\x1b[0m  \x1b[1mFREX\x1b[0m:    annotating JSX ${token ? '\x1b[32m(paired)\x1b[0m' : '\x1b[2m(daemon not running)\x1b[0m'}`,
          );
        }, 1);
      });
    },
  };
}

export default frex;
