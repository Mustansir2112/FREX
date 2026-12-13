/**
 * Reproducible micro-benchmark for core FREX CPU operations:
 *   1. JSX AST annotation (`annotate`)
 *   2. Fail-closed anchor resolution (`resolve`)
 *   3. Multi-file context graph (`buildComponentContext`)
 *   4. AST diff classification (`classifyMultiFile`)
 *   5. 3-tier patch matching (`applyEdits` exact vs normalized vs fuzzy)
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { annotate, collectJsxElements } from '../packages/frex-plugin/dist/index.js';
import {
  applyEdits,
  buildComponentContext,
  classifyMultiFile,
  resolve,
} from '../packages/frex-daemon/dist/index.js';

const root = path.resolve('fixtures/broken-app');
const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
const modalSrc = fs.readFileSync(path.join(root, 'src/Modal.tsx'), 'utf8');

function bench(name, iterations, fn) {
  for (let i = 0; i < 5; i++) fn(); // warmup
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const totalMs = performance.now() - start;
  const avgMs = totalMs / iterations;
  console.log(`${name.padEnd(42)} ${iterations}x  avg=${avgMs.toFixed(3)}ms  total=${totalMs.toFixed(1)}ms`);
}

console.log('FREX Pipeline Micro-Benchmark (Node ' + process.version + ')\n');

bench('1. frex-plugin annotate (App.tsx)', 100, () => annotate(appSrc, 'src/App.tsx'));

const els = collectJsxElements(modalSrc, 'src/Modal.tsx');
const footer = els.find((e) => e.tag === 'footer');
const anchor = { id: footer.id, file: 'src/Modal.tsx', line: footer.line, col: footer.col, tag: 'footer', fp: footer.fp };

bench('2. resolver exact Tier 1 (Modal.tsx)', 200, () => resolve(modalSrc, 'src/Modal.tsx', anchor));

const resolved = resolve(modalSrc, 'src/Modal.tsx', anchor);
bench('3. context graph (Modal + Button + CSS)', 50, () =>
  buildComponentContext(
    root,
    {
      anchor,
      rect: { x: 0, y: 0, w: 100, h: 40 },
      computed: {},
      domSketch: '<footer/>',
      ancestors: [],
      domTag: 'footer',
    },
    resolved.range,
  ),
);

const patchedModal = modalSrc.replace('<footer className="flex">', '<footer className="flex justify-end">');
bench('4. AST diff classifier (Modal.tsx)', 100, () =>
  classifyMultiFile([{ file: 'src/Modal.tsx', before: modalSrc, after: patchedModal }], 'src/Modal.tsx', 'cosmetic'),
);

bench('5a. patcher Tier 1 exact', 500, () =>
  applyEdits(appSrc, [{ file: 'src/App.tsx', search: '<h1 className="text-5xl font-bold text-gray-900 leading-tight">', replace: '<h1 className="text-4xl">' }]),
);

bench('5b. patcher Tier 3 fuzzy (5-line window)', 100, () =>
  applyEdits(modalSrc, [
    {
      file: 'src/Modal.tsx',
      search: '<footer className="flex">\n  <Button variant="ghost" onClick={onClose}>Cancle</Button>\n  <Button variant="primary" onClick={onClose}>you are fired</Button>\n</footer>',
      replace: '<footer className="flex gap-2">\n  <Button variant="ghost" onClick={onClose}>Cancel</Button>\n  <Button variant="primary" onClick={onClose}>Delete</Button>\n</footer>',
    },
  ]),
);
