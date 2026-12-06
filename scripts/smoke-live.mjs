/**
 * LIVE smoke test against the real model provider API (Groq / Gemini).
 *
 * The recorded-provider tests prove the pipeline logic. They cannot prove that
 * the real API ACCEPTS our request shape. This checks:
 *   1. the request is accepted (strict tool, forced tool_choice)
 *   2. the model returns a patch that passes validation
 *   3. every `search` string actually exists in the file
 *
 * Run: GROQ_API_KEY=gsk_... node scripts/smoke-live.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  GroqProvider,
  SessionStore,
  clearHistory,
  hashSource,
  loadConfig,
  resolve,
  runTurn,
  sniff,
} from '../packages/frex-daemon/dist/index.js';
import { collectJsxElements } from 'frex-plugin';

const config = loadConfig();
if (!config.apiKey) {
  console.error('No API key. Set GROQ_API_KEY (or GEMINI_API_KEY) or add groqApiKey to ~/.frex/config.json.');
  console.error('This script spends tokens and is never part of `npm test`.');
  process.exit(2);
}

const root = path.resolve('fixtures/broken-app');
const rel = 'src/Modal.tsx';
const source = fs.readFileSync(path.join(root, rel), 'utf8');

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const el = collectJsxElements(source, rel).find((e) => e.tag === 'footer');
const anchor = { id: el.id, file: rel, line: el.line, col: el.col, tag: 'footer' };
const sessions = new SessionStore(clearHistory);
const session = sessions.open({
  anchor,
  selection: {
    anchor,
    rect: { x: 0, y: 0, w: 480, h: 40 },
    computed: { display: 'flex', justifyContent: 'normal', gap: 'normal' },
    domSketch: '<footer class="flex"><button>Cancel</button><button>Delete workspace</button></footer>',
    ancestors: [],
    domTag: 'footer',
  },
  range: resolve(source, rel, anchor).range,
  profile: sniff(root, { targetFile: rel }),
  sourceHash: hashSource(source),
});

const provider =
  config.provider === 'gemini'
    ? new GroqProvider({
        apiKey: config.apiKey,
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        name: 'gemini',
      })
    : new GroqProvider(config.apiKey);

const deps = {
  root,
  provider,
  model: config.model,
  effort: config.effort,
  sessions,
};

console.log(`\nprovider ${config.provider} · model ${config.model} · effort ${config.effort}\n`);

try {
  const t0 = Date.now();
  const first = await runTurn(session, 'Right-align the footer buttons and add spacing between them', deps);
  check('turn 1: request accepted and patch validated', true, `${Date.now() - t0}ms`);
  check('turn 1: produced at least one edit', first.patch.edits.length > 0, `${first.patch.edits.length} edit(s), ${first.patch.kind}`);

  // Normalize CRLF: on Windows the file is CRLF and the model emits LF.
  const norm = (s) => s.replace(/\r\n/g, '\n');
  for (const [i, e] of first.patch.edits.entries()) {
    const exact = source.includes(e.search);
    const normalized = norm(source).includes(norm(e.search));
    check(
      `turn 1: edit ${i} search text exists in the file`,
      exact || normalized,
      exact ? 'exact match' : normalized ? 'match after CRLF normalization (tier 2)' : 'NOT FOUND — the patcher would fail',
    );
  }
  console.log(`         usage: in=${first.usage.inputTokens} out=${first.usage.outputTokens}`);

  const second = await runTurn(session, 'Make the spacing a little larger', deps);
  console.log(`         usage: in=${second.usage.inputTokens} out=${second.usage.outputTokens}`);
  check('turn 2: refinement turn completed', second.patch.edits.length > 0);

  check('nothing was written to disk', fs.readFileSync(path.join(root, rel), 'utf8') === source);
} catch (err) {
  check('live turn', false, err.message);
}

console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`} — live API smoke test`);
process.exit(failures === 0 ? 0 : 1);
