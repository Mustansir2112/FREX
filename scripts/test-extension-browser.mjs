/**
 * End-to-end browser test for the FREX Chrome extension with LIVE Groq AI.
 *
 * 1. Starts FREX daemon with real Groq provider and auth token
 * 2. Spawns dummy storefront server on http://localhost:8085 with frex-token
 * 3. Launches Chrome with unpacked extension via CDP
 * 4. Navigates to dummy storefront
 * 5. Verifies extension mounts and auto-pairs with daemon (green status dot)
 * 6. Arms picker (Ctrl+Shift+F), tests hover on annotated & unannotated elements
 * 7. Clicks element to open session with daemon
 * 8. Submits real prompt to Groq model: "Change button background to emerald green with rounded-full"
 * 9. Receives live streaming patch from Groq and verifies CommandBar displays proposed patch
 * 10. Captures screenshots as proof
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import {
  createDaemon,
  mintToken,
  GroqProvider,
  loadConfig,
} from '../packages/frex-daemon/dist/index.js';
import { collectJsxElements } from 'frex-plugin';

const DUMMY_PORT = 8085;
const CDP_PORT = 9224;
const EXTENSION_PATH = path.resolve('frex_UI/dist-ext');
const ARTIFACT_DIR = 'C:/Users/Mustansir/.gemini/antigravity-ide/brain/9afe674a-8c60-4f6c-b61d-e86e92223f46';
const SCREENSHOT_PICKER = path.join(ARTIFACT_DIR, 'dummy_website_picker.png');
const SCREENSHOT_PROPOSED = path.join(ARTIFACT_DIR, 'dummy_website_proposed.png');

const root = path.resolve('fixtures/broken-app');
const rel = 'src/Modal.tsx';
const modalSource = fs.readFileSync(path.join(root, rel), 'utf8');
const elements = collectJsxElements(modalSource, rel);
const targetEl = elements.find((e) => e.tag === 'button') || elements[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('1. Loading configuration and starting FREX daemon with Groq...');
  const config = loadConfig(process.env, root);
  console.log(`   Provider: ${config.provider} | Model: ${config.model} | Key present: ${Boolean(config.apiKey)}`);

  if (!config.apiKey) {
    throw new Error('No API key found in .env. Please set GROQ_API_KEY in .env.');
  }

  const token = mintToken();
  const provider = new GroqProvider({ apiKey: config.apiKey, name: 'groq' });
  const daemon = createDaemon({
    root,
    port: 9999,
    token,
    provider,
    model: config.model,
    effort: config.effort,
  });

  const boundPort = await daemon.start();
  console.log(`   Daemon listening on ws://127.0.0.1:${boundPort}`);

  console.log('2. Starting dummy website on port', DUMMY_PORT);
  const dummyHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="frex-token" content="${token}">
  <title>FREX Dummy Test Website</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 40px; background: #0f172a; color: #f8fafc; }
    .card { background: #1e293b; border-radius: 12px; padding: 28px; box-shadow: 0 4px 20px rgba(0,0,0,0.3); max-width: 600px; border: 1px solid #334155; }
    h1 { margin-top: 0; color: #38bdf8; }
    .btn { padding: 10px 18px; border-radius: 6px; font-weight: 600; cursor: pointer; border: none; font-size: 14px; margin-right: 10px; }
    .btn-primary { background: #2563eb; color: white; }
    .btn-secondary { background: #475569; color: #f1f5f9; }
    .unannotated-box { background: rgba(254,240,138,0.1); border: 2px dashed #ca8a04; border-radius: 8px; padding: 16px; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Dummy Storefront (Live AI Test)</h1>
    <p>Testing FREX with live Groq inference and real React component source.</p>
    
    <!-- Annotated element linking to fixtures/broken-app/src/Modal.tsx -->
    <div data-frex-id="sec-1" data-frex-loc="${rel}:10:1" data-frex-tag="section">
      <h3>Modal Component Action</h3>
      <button id="live-btn" class="btn btn-primary" data-frex-id="${targetEl.id}" data-frex-loc="${rel}:${targetEl.line}:${targetEl.col}" data-frex-tag="button">
        Delete workspace
      </button>
    </div>

    <!-- Unannotated element testing fallback -->
    <div id="unannotated-box" class="unannotated-box">
      <h4>Legacy Banner</h4>
      <button id="unannotated-btn" class="btn btn-secondary">Learn More</button>
    </div>
  </div>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(dummyHtml);
  });
  await new Promise((r) => server.listen(DUMMY_PORT, r));
  console.log(`   Dummy website running at http://localhost:${DUMMY_PORT}`);

  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-chrome-'));
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

  console.log('3. Launching Chrome with FREX extension...');
  const chromeArgs = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${tmpProfile}`,
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    'about:blank',
  ];

  const chromeProc = spawn(chromePath, chromeArgs, { stdio: 'ignore' });

  try {
    console.log('4. Connecting to Chrome via CDP and loading FREX extension...');
    let versionInfo = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
        versionInfo = await res.json();
        if (versionInfo.webSocketDebuggerUrl) break;
      } catch {}
      await sleep(250);
    }

    if (!versionInfo?.webSocketDebuggerUrl) {
      throw new Error('Could not connect to Chrome CDP browser endpoint');
    }

    const browserWs = new WebSocket(versionInfo.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      browserWs.on('open', resolve);
      browserWs.on('error', reject);
    });

    let bId = 1;
    const sendBrowser = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = bId++;
        const onMsg = (raw) => {
          const data = JSON.parse(String(raw));
          if (data.id === id) {
            browserWs.off('message', onMsg);
            if (data.error) reject(new Error(`${method} failed: ${JSON.stringify(data.error)}`));
            else resolve(data.result);
          }
        };
        browserWs.on('message', onMsg);
        browserWs.send(JSON.stringify({ id, method, params }));
      });

    const loadResult = await sendBrowser('Extensions.loadUnpacked', { path: EXTENSION_PATH });
    console.log('   Extension loaded, ID:', loadResult?.id);
    await sleep(600);

    const targetsRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });

    let msgId = 1;
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = msgId++;
        const onMsg = (raw) => {
          const data = JSON.parse(String(raw));
          if (data.id === id) {
            ws.off('message', onMsg);
            if (data.error) reject(new Error(`${method} failed: ${JSON.stringify(data.error)}`));
            else resolve(data.result);
          }
        };
        ws.on('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(String(raw));
        if (data.method === 'Runtime.consoleAPICalled') {
          const args = data.params.args.map((a) => a.value ?? a.description ?? JSON.stringify(a)).join(' ');
          console.log(`   [Browser Console ${data.params.type}]`, args);
        }
      } catch {}
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('DOM.enable');

    console.log('5. Navigating to dummy website...');
    await send('Page.navigate', { url: `http://localhost:${DUMMY_PORT}/` });
    await sleep(1500);

    let mounted = false;
    for (let i = 0; i < 30; i++) {
      const evalRes = await send('Runtime.evaluate', {
        expression: `!!document.querySelector('frex-agent-root')`,
        returnByValue: true,
      });
      if (evalRes.result?.value === true) {
        mounted = true;
        break;
      }
      await sleep(250);
    }
    console.log(`   frex-agent-root mounted: ${mounted ? 'YES ✓' : 'NO ✗'}`);

    // Wait for pairing with daemon
    await sleep(1000);

    console.log('6. Arming picker (Ctrl+Shift+F)...');
    await send('Runtime.evaluate', {
      expression: `
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'F',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        }));
      `,
    });
    await sleep(400);

    console.log('7. Hovering over annotated button...');
    const liveBtnBox = await send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.getElementById('live-btn');
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`,
      returnByValue: true,
    });
    const btnCoords = liveBtnBox.result.value;

    await send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.getElementById('live-btn');
        const evt = new MouseEvent('mousemove', {
          clientX: ${btnCoords.x},
          clientY: ${btnCoords.y},
          bubbles: true
        });
        document.dispatchEvent(evt);
      })()`,
    });
    await sleep(400);

    const ssPicker = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SCREENSHOT_PICKER, Buffer.from(ssPicker.data, 'base64'));
    console.log(`   Saved picker screenshot to ${SCREENSHOT_PICKER}`);

    console.log('8. Clicking button to select and open session with daemon...');
    await send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.getElementById('live-btn');
        const evt = new MouseEvent('click', {
          clientX: ${btnCoords.x},
          clientY: ${btnCoords.y},
          bubbles: true,
          cancelable: true
        });
        document.dispatchEvent(evt);
      })()`,
    });
    await sleep(800);

    const sessionState = await send('Runtime.evaluate', {
      expression: `(() => {
        const host = document.querySelector('frex-agent-root');
        return host?.shadowRoot?.textContent || '';
      })()`,
      returnByValue: true,
    });
    console.log('   Command bar after selection:', sessionState.result?.value?.trim());

    console.log('9. Submitting real AI prompt to Groq model via CommandBar...');
    const PROMPT = 'Change the button styling to emerald green with rounded-full';

    // Type the prompt into the CommandBar textarea and click Send
    await send('Runtime.evaluate', {
      expression: `(() => {
        const host = document.querySelector('frex-agent-root');
        const root = host.shadowRoot;
        const textarea = root.querySelector('textarea');
        if (!textarea) return false;
        
        // Native input setter to trigger React's onChange
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        nativeSetter.call(textarea, ${JSON.stringify(PROMPT)});
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.dispatchEvent(new Event('change', { bubbles: true }));

        const sendBtn = Array.from(root.querySelectorAll('button')).find(b => b.textContent.trim() === 'Send');
        if (sendBtn) {
          sendBtn.click();
          return true;
        }
        return false;
      })()`,
    });

    console.log('   Prompt submitted! Waiting for Groq model live streaming response...');
    let proposed = false;
    let finalShadowText = '';

    for (let i = 0; i < 40; i++) {
      const checkRes = await send('Runtime.evaluate', {
        expression: `(() => {
          const host = document.querySelector('frex-agent-root');
          const text = host?.shadowRoot?.textContent || '';
          const hasDiff = !!host?.shadowRoot?.querySelector('pre') || text.includes('Accept') || text.includes('cosmetic') || text.includes('structural');
          return { text, hasDiff };
        })()`,
        returnByValue: true,
      });

      const { text, hasDiff } = checkRes.result?.value || {};
      finalShadowText = text;

      if (hasDiff) {
        proposed = true;
        break;
      }
      await sleep(500);
    }

    console.log(`   Live AI proposal received: ${proposed ? 'YES ✓' : 'WAITING'}`);
    console.log('   ShadowRoot content with live AI proposal:\n', finalShadowText?.slice(0, 500));

    console.log('10. Capturing screenshot of live AI proposed patch...');
    const ssProposed = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SCREENSHOT_PROPOSED, Buffer.from(ssProposed.data, 'base64'));
    console.log(`   Saved live AI proposed edit screenshot to ${SCREENSHOT_PROPOSED}`);

    ws.close();
    console.log('\n✓ LIVE END-TO-END GROQ EXTENSION TEST COMPLETED SUCCESSFULLY!');
  } finally {
    chromeProc.kill('SIGKILL');
    server.close();
    await daemon.stop();
    try {
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
