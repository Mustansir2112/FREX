import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMultiFileEdits,
  classifyMultiFile,
  hashSource,
  Journal,
  RecordedProvider,
  resolve,
  runTurn,
  SessionStore,
  sniff,
} from '../dist/index.js';
import { collectJsxElements } from 'frex-plugin';

describe('multi-file patching, journal atomic rollback, and instance scoping', () => {
  test('applyMultiFileEdits applies across multiple files atomically or fails cleanly', () => {
    const sources = new Map([
      ['src/Button.tsx', '<button className="bg-blue-600">{children}</button>'],
      ['src/Pricing.tsx', '<Button>Buy</Button>'],
    ]);

    const ok = applyMultiFileEdits(sources, [
      { file: 'src/Button.tsx', search: '{children}', replace: '{children}' },
      { file: 'src/Pricing.tsx', search: '<Button>', replace: '<Button className="bg-red-600">' },
    ]);
    assert.equal(ok.ok, true);
    assert.equal(ok.outputs.get('src/Pricing.tsx').after, '<Button className="bg-red-600">Buy</Button>');

    const fail = applyMultiFileEdits(sources, [
      { file: 'src/Button.tsx', search: 'nonexistent', replace: 'x' },
      { file: 'src/Pricing.tsx', search: '<Button>', replace: '<Button className="bg-red-600">' },
    ]);
    assert.equal(fail.ok, false);
    assert.equal(fail.outputs.size, 0);
  });

  test('classifyMultiFile forces Route B whenever >1 file or a non-anchor file is edited', () => {
    const before = '<button className="a">x</button>';
    const after = '<button className="b">x</button>';
    assert.equal(
      classifyMultiFile([{ file: 'src/Button.tsx', before, after }], 'src/Button.tsx', 'cosmetic'),
      'A',
    );
    assert.equal(
      classifyMultiFile([{ file: 'src/Pricing.tsx', before, after }], 'src/Button.tsx', 'cosmetic'),
      'B',
    );
    assert.equal(
      classifyMultiFile(
        [
          { file: 'src/Button.tsx', before, after },
          { file: 'src/Pricing.tsx', before, after },
        ],
        'src/Button.tsx',
        'cosmetic',
      ),
      'B',
    );
  });

  test('Journal writes and rolls back ALL files in a multi-file turn', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-mf-jrn-'));
    try {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      const f1 = path.join(root, 'src/Button.tsx');
      const f2 = path.join(root, 'src/Pricing.tsx');
      fs.writeFileSync(f1, 'orig-button');
      fs.writeFileSync(f2, 'orig-pricing');

      const journal = new Journal(root);
      const turnId = 'turn-multi-1';
      const sessionId = 'sess-multi-1';

      journal.write(turnId, sessionId, 'src/Button.tsx', f1, 'new-button', hashSource('orig-button'));
      journal.write(turnId, sessionId, 'src/Pricing.tsx', f2, 'new-pricing', hashSource('orig-pricing'));

      assert.equal(fs.readFileSync(f1, 'utf8'), 'new-button');
      assert.equal(fs.readFileSync(f2, 'utf8'), 'new-pricing');
      assert.equal(journal.pending().length, 2);

      const reverted = journal.rollbackTurn(turnId);
      assert.equal(reverted.length, 2);
      assert.equal(fs.readFileSync(f1, 'utf8'), 'orig-button');
      assert.equal(fs.readFileSync(f2, 'utf8'), 'orig-pricing');
      assert.equal(journal.pending().length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('runTurn edits both component definition and call-site file when scoped to instance', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-mf-turn-'));
    try {
      fs.mkdirSync(path.join(root, 'src/components'), { recursive: true });
      fs.mkdirSync(path.join(root, 'src/pages'), { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } }));

      const btnPath = path.join(root, 'src/components/Button.tsx');
      const pricingPath = path.join(root, 'src/pages/Pricing.tsx');
      const homePath = path.join(root, 'src/pages/Home.tsx');

      const btnSrc = `export function Button({ children }: { children: string }) {
  return <button className="bg-blue-600 text-white px-4 py-2">{children}</button>;
}\n`;
      const pricingSrc = `import { Button } from '../components/Button';
export function Pricing() {
  return <section><Button>Buy</Button></section>;
}\n`;
      const homeSrc = `import { Button } from '../components/Button';
export function Home() {
  return <main><Button>Start</Button></main>;
}\n`;

      fs.writeFileSync(btnPath, btnSrc);
      fs.writeFileSync(pricingPath, pricingSrc);
      fs.writeFileSync(homePath, homeSrc);

      const el = collectJsxElements(btnSrc, 'src/components/Button.tsx').find((e) => e.tag === 'button');
      const anchor = { id: el.id, file: 'src/components/Button.tsx', line: el.line, col: el.col, tag: 'button' };

      const sessions = new SessionStore();
      const s = sessions.open({
        anchor,
        selection: {
          anchor,
          rect: { x: 0, y: 0, w: 100, h: 40 },
          computed: { backgroundColor: 'rgb(37, 99, 235)' },
          domSketch: '<button>Buy</button>',
          ancestors: [],
          domTag: 'button',
          callSiteChain: [
            {
              anchor: { id: 'cccc3333', file: 'src/pages/Pricing.tsx', line: 3, col: 20, tag: 'Button' },
              componentName: 'Button',
              file: 'src/pages/Pricing.tsx',
              line: 3,
              col: 20,
            },
          ],
          instanceKey: 'body > section > button:nth-of-type(1)',
        },
        range: resolve(btnSrc, 'src/components/Button.tsx', anchor).range,
        profile: sniff(root),
        sourceHash: hashSource(btnSrc),
      });

      const recorded = new RecordedProvider([
        {
          toolInput: {
            kind: 'structural',
            rationale: 'Add optional className prop to Button and override background only in Pricing page.',
            shadow_css: null,
            edits: [
              {
                file: 'src/components/Button.tsx',
                search: `export function Button({ children }: { children: string }) {\n  return <button className="bg-blue-600 text-white px-4 py-2">{children}</button>;`,
                replace: `export function Button({ children, className = '' }: { children: string; className?: string }) {\n  return <button className={\`bg-blue-600 text-white px-4 py-2 \${className}\`}>{children}</button>;`,
              },
              {
                file: 'src/pages/Pricing.tsx',
                search: '<Button>Buy</Button>',
                replace: '<Button className="bg-red-600">Buy</Button>',
              },
            ],
          },
        },
      ]);

      const outcome = await runTurn(
        s,
        'make only this button red',
        { root, provider: recorded, model: 'claude-3-7-sonnet-20250219', effort: 'high', sessions },
        {},
        undefined,
        'instance',
      );

      assert.equal(outcome.route, 'B');
      assert.equal(outcome.instanceScoped, true);
      assert.equal(outcome.fileOutputs.length, 2);
      assert.ok(recorded.calls[0].blocks.turnBlock.includes('<scope mode="instance">'));
      assert.ok(recorded.calls[0].blocks.turnBlock.includes('shared_usage_count: 2'));
      assert.ok(recorded.calls[0].blocks.fileBlock.includes('<related_file path="src/pages/Pricing.tsx" role="call-site">'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('instance scope REJECTS editing shared component when it already forwards className', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-mf-scope-'));
    try {
      fs.mkdirSync(path.join(root, 'src/components'), { recursive: true });
      fs.mkdirSync(path.join(root, 'src/pages'), { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } }));

      const btnPath = path.join(root, 'src/components/Button.tsx');
      const pricingPath = path.join(root, 'src/pages/Pricing.tsx');
      const homePath = path.join(root, 'src/pages/Home.tsx');

      const btnSrc = `export function Button({ children, className = '' }: { children: string; className?: string }) {
  return <button className={\`bg-blue-600 text-white \${className}\`}>{children}</button>;
}\n`;
      const pricingSrc = `import { Button } from '../components/Button';
export function Pricing() {
  return <section><Button>Buy</Button></section>;
}\n`;
      const homeSrc = `import { Button } from '../components/Button';
export function Home() {
  return <main><Button>Start</Button></main>;
}\n`;

      fs.writeFileSync(btnPath, btnSrc);
      fs.writeFileSync(pricingPath, pricingSrc);
      fs.writeFileSync(homePath, homeSrc);

      const el = collectJsxElements(btnSrc, 'src/components/Button.tsx').find((e) => e.tag === 'button');
      const anchor = { id: el.id, file: 'src/components/Button.tsx', line: el.line, col: el.col, tag: 'button' };

      const sessions = new SessionStore();
      const s = sessions.open({
        anchor,
        selection: {
          anchor,
          rect: { x: 0, y: 0, w: 100, h: 40 },
          computed: { backgroundColor: 'rgb(37, 99, 235)' },
          domSketch: '<button>Buy</button>',
          ancestors: [],
          domTag: 'button',
          callSiteChain: [
            {
              anchor: { id: 'cccc3333', file: 'src/pages/Pricing.tsx', line: 3, col: 20, tag: 'Button' },
              componentName: 'Button',
              file: 'src/pages/Pricing.tsx',
              line: 3,
              col: 20,
            },
          ],
          instanceKey: 'body > section > button:nth-of-type(1)',
        },
        range: resolve(btnSrc, 'src/components/Button.tsx', anchor).range,
        profile: sniff(root),
        sourceHash: hashSource(btnSrc),
      });

      // Attempt to mutate shared Button.tsx globally even though scope is 'instance' (and retry also violates)
      const unauthorizedEdit = {
        toolInput: {
          kind: 'cosmetic',
          rationale: 'Attempt global background mutation',
          shadow_css: 'background-color: red;',
          edits: [
            {
              file: 'src/components/Button.tsx',
              search: 'bg-blue-600 text-white',
              replace: 'bg-red-600 text-white',
            },
          ],
        },
      };
      const recorded = new RecordedProvider([unauthorizedEdit, unauthorizedEdit, unauthorizedEdit]);

      await assert.rejects(
        () =>
          runTurn(
            s,
            'make this button red',
            { root, provider: recorded, model: 'claude-3-7-sonnet-20250219', effort: 'high', sessions },
            {},
            undefined,
            'instance',
          ),
        (err) => err && err.code === 'PATCH_UNMATCHED',
      );
      assert.equal(fs.readFileSync(btnPath, 'utf8'), btnSrc);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
