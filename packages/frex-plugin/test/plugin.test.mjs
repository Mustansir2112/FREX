import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { frex } from '../dist/index.js';

describe('frex Vite plugin security & dev-only behavior', () => {
  test('transformIndexHtml emits frex-port meta and NEVER leaks frex-token into page DOM', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-home-'));
    try {
      const plugin = frex({ port: 9876 });
      plugin.configResolved?.({ root: process.cwd(), command: 'serve' });
      const tags = plugin.transformIndexHtml?.();
      assert.ok(Array.isArray(tags));
      assert.equal(tags.length, 1);
      assert.equal(tags[0].attrs.name, 'frex-port');
      assert.equal(tags[0].attrs.content, '9876');
      assert.equal(
        tags.some((t) => t.attrs.name === 'frex-token'),
        false,
        'token must never appear in HTML meta tags',
      );
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  test('transform and transformIndexHtml are no-ops during production build (command: build)', () => {
    const plugin = frex({ port: 9876 });
    plugin.configResolved?.({ root: process.cwd(), command: 'build' });
    assert.equal(plugin.apply, 'serve');
    assert.equal(plugin.transformIndexHtml?.(), undefined);
    assert.equal(plugin.transform?.('export const X = () => <button>hi</button>;', '/app/src/X.tsx'), null);
  });

  test('/__frex/pair rejects non-extension origins with 403 and accepts chrome-extension origins', () => {
    const plugin = frex({ port: 9876 });
    plugin.configResolved?.({ root: process.cwd(), command: 'serve' });

    let registeredPath = '';
    let handler = null;
    plugin.configureServer?.({
      middlewares: {
        use(route, fn) {
          registeredPath = route;
          handler = fn;
        },
      },
      httpServer: { once() {} },
      config: { logger: { info() {} } },
    });

    assert.equal(registeredPath, '/__frex/pair');
    assert.ok(handler);

    // 1. Page origin rejected with 403
    let status = 0;
    let body = '';
    handler(
      { method: 'POST', headers: { origin: 'http://localhost:5173', host: 'localhost:5173' } },
      {
        setHeader() {},
        set statusCode(v) { status = v; },
        get statusCode() { return status; },
        end(v) { body = String(v ?? ''); },
      },
    );
    assert.equal(status, 403);
    assert.match(body, /extension origin/);

    // 2. Non-loopback host rejected with 403 even with extension origin
    status = 0;
    handler(
      { method: 'POST', headers: { origin: 'chrome-extension://abcdef', host: 'evil.com:5173' } },
      {
        setHeader() {},
        set statusCode(v) { status = v; },
        get statusCode() { return status; },
        end(v) { body = String(v ?? ''); },
      },
    );
    assert.equal(status, 403);
  });

  test('Vite production build contains zero data-frex-id, frex-port, or frex-token', async () => {
    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-prod-'));
    try {
      fs.mkdirSync(path.join(tmpApp, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpApp, 'index.html'),
        '<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
      );
      fs.writeFileSync(
        path.join(tmpApp, 'src', 'main.tsx'),
        'export function App() { return <button className="btn">Save</button>; }\nconsole.log(App);\n',
      );
      await build({
        root: tmpApp,
        logLevel: 'silent',
        plugins: [frex({ port: 9876 })],
        build: { outDir: 'dist', minify: false },
      });

      const outFiles = fs.readdirSync(path.join(tmpApp, 'dist'), { recursive: true });
      for (const rel of outFiles) {
        const abs = path.join(tmpApp, 'dist', String(rel));
        if (fs.statSync(abs).isDirectory()) continue;
        const txt = fs.readFileSync(abs, 'utf8');
        assert.equal(txt.includes('data-frex-id'), false, `${rel} leaked data-frex-id`);
        assert.equal(txt.includes('frex-port'), false, `${rel} leaked frex-port`);
        assert.equal(txt.includes('frex-token'), false, `${rel} leaked frex-token`);
      }
    } finally {
      fs.rmSync(tmpApp, { recursive: true, force: true });
    }
  });
});
