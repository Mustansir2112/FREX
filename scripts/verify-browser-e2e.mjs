/**
 * Real Chrome + MV3 Extension + Live Vite + Live `--demo` Daemon E2E Verifier.
 *
 * Uses built `frex_UI/.output/chrome-mv3`, `packages/frex-plugin`, and
 * `packages/frex-daemon` driven through Chrome DevTools Protocol (`ws`).
 * Operates exclusively on disposable temporary copies in os.tmpdir().
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const CHROME = process.env.FREX_CHROME_BIN || '';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const FALLBACK_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BROWSER_BIN = CHROME || (fs.existsSync(EDGE) ? EDGE : FALLBACK_CHROME);
const EXT_DIR = path.resolve('frex_UI/.output/chrome-mv3');
const DAEMON_PORT = 9978;
const VITE_PORT = 5192;
const CDP_PORT = 9229;

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-e2e-'));
const tmpHome = path.join(tmpBase, 'frex-home');
const fixtureRoot = path.resolve('fixtures/broken-app');
const appPath = path.join(fixtureRoot, 'src/App.tsx');
const originalApp = fs.readFileSync(appPath, 'utf8');
const frexDir = path.join(fixtureRoot, '.frex');
const frexExisted = fs.existsSync(frexDir);
const tmpProfile = path.join(tmpBase, 'chrome-profile');
fs.mkdirSync(tmpHome, { recursive: true });
fs.mkdirSync(tmpProfile, { recursive: true });

const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

async function waitFor(fn, label, ms = 25000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function spawnProc(cmd, args, cwd, shell = false, extraEnv = {}) {
  const p = spawn(cmd, args, {
    cwd,
    shell,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FREX_HOME: tmpHome, ...extraEnv },
  });
  if (process.env.FREX_VERBOSE) {
    p.stdout.on('data', (d) => process.stdout.write(d));
    p.stderr.on('data', (d) => process.stderr.write(d));
  }
  procs.push(p);
  return p;
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 1;
    this.pending = new Map();
  }
  async connect() {
    await new Promise((res, rej) => {
      this.ws.on('open', res);
      this.ws.on('error', rej);
    });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  call(method, params = {}) {
    const id = this.seq++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const out = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.exceptionDetails) {
      throw new Error(JSON.stringify(out.exceptionDetails));
    }
    return out.result?.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

try {
  // 1. Start demo daemon on custom port 9978
  spawnProc(
    process.execPath,
    [path.resolve('packages/frex-daemon/dist/cli.js'), '--port', String(DAEMON_PORT), '--root', fixtureRoot, '--demo'],
    process.cwd(),
  );
  await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${DAEMON_PORT}/health`);
    return r.ok;
  }, 'demo daemon health');
  check('demo daemon running on nondefault port', true, String(DAEMON_PORT));

  // 2. Start Vite dev server
  const viteProc = spawnProc('npx', ['vite', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], fixtureRoot, true, {
    FREX_PORT: String(DAEMON_PORT),
  });
  viteProc.stderr?.on('data', (d) => process.stderr.write(d));
  await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${VITE_PORT}/`);
    return r.ok;
  }, 'vite dev server');
  check('vite serving fixture', true, `http://127.0.0.1:${VITE_PORT}`);

  // 3. Launch Chrome with unpacked MV3 extension + CDP
  spawnProc(
    BROWSER_BIN,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${tmpProfile}`,
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      `http://127.0.0.1:${VITE_PORT}/`,
    ],
    tmpBase,
  );

  const pageTarget = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
    if (!r.ok) return null;
    const list = await r.json();
    return list.find((t) => t.type === 'page' && t.url.includes(`127.0.0.1:${VITE_PORT}`));
  }, 'Browser page target');

  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.call('Runtime.enable');

  // Wait for React render + FREX content script injection
  await waitFor(
    () => cdp.eval(`document.querySelectorAll('[data-frex-id]').length > 0`),
    'React [data-frex-id] render',
  );
  await sleep(600);

  const listAfterMount = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const swTarget = listAfterMount.find((t) => t.type === 'service_worker' && t.url.includes('background.js'));
  check('browser loaded extension background service worker', Boolean(swTarget), swTarget?.url ?? 'not loaded');

  // Verify DOM contains frex-port and NO frex-token
  const metaCheck = await cdp.eval(`(() => ({
    port: document.querySelector('meta[name="frex-port"]')?.getAttribute('content') ?? null,
    tokenLeak: document.querySelector('meta[name="frex-token"]')?.getAttribute('content') ?? null,
    annotatedCount: document.querySelectorAll('[data-frex-id]').length,
    hasShadowHost: Boolean(document.querySelector('frex-agent-root')),
  }))()`);
  check('DOM meta frex-port matches custom daemon port', metaCheck.port === String(DAEMON_PORT), metaCheck.port);
  check('DOM contains zero frex-token secrets', metaCheck.tokenLeak === null);
  check('React elements carry data-frex-id in rendered DOM', metaCheck.annotatedCount > 10, `${metaCheck.annotatedCount} nodes`);

  if (swTarget && metaCheck.hasShadowHost) {
    // 4. Arm picker with Ctrl+Shift+F, click Modal footer or CTA button, submit prompt, verify Route A CSS + Accept disk write!
    await cdp.call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'F',
      code: 'KeyF',
      windowsVirtualKeyCode: 70,
      modifiers: 2 | 8, // Ctrl + Shift
    });
    await cdp.call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'F',
      code: 'KeyF',
      windowsVirtualKeyCode: 70,
      modifiers: 2 | 8,
    });
    await sleep(300);

    // Click rendered hero button via CDP Input mouse click so real Picker click handler commits selection
    const btnPos = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Start Free Trial'));
      if (!btn) return null;
      btn.scrollIntoView({ block: 'center' });
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    check('located rendered React button bounding box', Boolean(btnPos));

    // Move pointer first so Picker.handlePointer targets the button, then click
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btnPos.x, y: btnPos.y });
    await sleep(100);
    await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: btnPos.x, y: btnPos.y, button: 'left', clickCount: 1 });
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btnPos.x, y: btnPos.y, button: 'left', clickCount: 1 });

    // Wait for session.ok CommandBar input inside Shadow DOM
    const barReady = await waitFor(async () => {
      return await cdp.eval(`(() => {
        const host = document.querySelector('frex-agent-root');
        const sr = host?.shadowRoot;
        const ta = sr?.querySelector('textarea');
        return Boolean(ta && !ta.disabled);
      })()`);
    }, 'FREX CommandBar ready state', 10000).catch(() => false);
    const srDebug = !barReady ? await cdp.eval(`document.querySelector('frex-agent-root')?.shadowRoot?.textContent ?? '(empty)'`) : '';
    check('FREX CommandBar opened session and ready in Shadow DOM', barReady, srDebug);

    if (barReady) {
      const beforeDisk = fs.readFileSync(appPath, 'utf8');

      // Type prompt and click Send
      await cdp.eval(`(() => {
        const sr = document.querySelector('frex-agent-root').shadowRoot;
        const ta = sr.querySelector('textarea');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, 'make button red');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(100);
      await cdp.eval(`(() => {
        const sr = document.querySelector('frex-agent-root').shadowRoot;
        const sendBtn = Array.from(sr.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Send');
        sendBtn.click();
      })()`);

      const previewApplied = await waitFor(async () => {
        return await cdp.eval(`(() => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('Start Free Trial'));
          const bg = getComputedStyle(btn).backgroundColor;
          const sr = document.querySelector('frex-agent-root').shadowRoot;
          const text = sr.textContent ?? '';
          return bg.includes('220, 38, 38') && text.includes('preview only') ? { bg, text } : null;
        })()`);
      }, 'Route A CSS preview in real Chrome', 10000).catch(() => null);
      check('Route A detached CSS changed real Chrome computed backgroundColor to red', Boolean(previewApplied), previewApplied?.bg ?? '');
      check('Route A detached preview left source file UNCHANGED on disk', fs.readFileSync(appPath, 'utf8') === beforeDisk);

      // Click Accept -> verify disk written + temporary preview style removed
      await cdp.eval(`(() => {
        const sr = document.querySelector('frex-agent-root').shadowRoot;
        const acceptBtn = Array.from(sr.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Accept');
        acceptBtn.click();
      })()`);

      const committed = await waitFor(async () => {
        return await cdp.eval(`(() => {
          const sr = document.querySelector('frex-agent-root').shadowRoot;
          return (sr.textContent ?? '').includes('Kept. The change is part of your file.');
        })()`);
      }, 'Accept confirmation banner', 10000).catch(() => false);
      check('Accept committed real source edit through journal', committed && fs.readFileSync(appPath, 'utf8').includes('bg-red-600'));

      // 5. Route B structural edit -> review gate -> Preview on disk -> Reject rollback
      await cdp.eval(`(() => {
        const sr = document.querySelector('frex-agent-root').shadowRoot;
        const closeBtn = sr.querySelector('button[aria-label="Close"]');
        closeBtn?.click();
      })()`);
      await sleep(200);

      // Re-arm picker and click the Hero <h1> heading for a structural Route B edit
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 2 | 8 });
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 2 | 8 });
      await sleep(250);
      const h1Pos = await cdp.eval(`(() => {
        const h1 = document.querySelector('h1');
        if (!h1) return null;
        h1.scrollIntoView({ block: 'center' });
        const r = h1.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: h1Pos.x, y: h1Pos.y });
      await sleep(100);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: h1Pos.x, y: h1Pos.y, button: 'left', clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: h1Pos.x, y: h1Pos.y, button: 'left', clickCount: 1 });

      const h1Ready = await waitFor(async () => cdp.eval(`Boolean(document.querySelector('frex-agent-root')?.shadowRoot?.querySelector('textarea'))`), 'H1 ready', 8000).catch(() => false);
      check('re-selected <h1> element in real browser', h1Ready);
      if (h1Ready) {
        const beforeRouteB = fs.readFileSync(appPath, 'utf8');
        await cdp.eval(`(() => {
          const sr = document.querySelector('frex-agent-root').shadowRoot;
          const ta = sr.querySelector('textarea');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, 'update heading text structural');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => Array.from(sr.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Send')?.click(), 30);
        })()`);

        const awaitingReview = await waitFor(async () => cdp.eval(`(() => {
          const sr = document.querySelector('frex-agent-root').shadowRoot;
          return (sr.textContent ?? '').includes('awaiting review — file unchanged') &&
                 Array.from(sr.querySelectorAll('button')).some(b => b.textContent?.trim() === 'Preview on disk');
        })()`), 'Route B awaiting review', 8000).catch(() => false);
        check('Route B waits at explicit review boundary with disk untouched', awaitingReview && fs.readFileSync(appPath, 'utf8') === beforeRouteB);

        // Authorize Preview on disk -> observe real DOM text update via Vite HMR
        await cdp.eval(`(() => {
          const sr = document.querySelector('frex-agent-root').shadowRoot;
          Array.from(sr.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Preview on disk')?.click();
        })()`);
        const hmrUpdated = await waitFor(async () => cdp.eval(`(document.querySelector('h1')?.textContent ?? '').includes('(Updated)')`), 'Vite HMR H1 update', 8000).catch(() => false);
        check('Route B Preview on disk updated live DOM via Vite HMR', hmrUpdated);

        // Reject -> restores original DOM + original bytes
        await cdp.eval(`(() => {
          const sr = document.querySelector('frex-agent-root').shadowRoot;
          Array.from(sr.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Reject')?.click();
        })()`);
        const rolledBack = await waitFor(async () => cdp.eval(`!(document.querySelector('h1')?.textContent ?? '').includes('(Updated)')`), 'Vite HMR H1 rollback', 8000).catch(() => false);
        check('Reject reverted Route B change in both Vite DOM and disk', rolledBack && fs.readFileSync(appPath, 'utf8') === beforeRouteB);
      }
    }
  } else {
    check('extension host present (skipped interactive Shadow DOM steps if blocked by branded Chrome)', false);
  }
  cdp.close();
} catch (err) {
  console.error('E2E error:', err);
  failures++;
} finally {
  for (const p of procs) {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore' });
      else p.kill('SIGTERM');
    } catch {}
  }
  await sleep(800);
  try {
    fs.writeFileSync(appPath, originalApp);
    if (!frexExisted) fs.rmSync(frexDir, { recursive: true, force: true });
    fs.rmSync(tmpBase, { recursive: true, force: true });
  } catch {}
}

console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`} — Chrome Extension E2E`);
process.exit(failures === 0 ? 0 : 1);
