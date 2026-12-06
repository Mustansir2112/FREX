import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sniff, sniffCached, clearProfileCache, siblingStyles, extractThemeBlocks } from '../dist/index.js';

let base;

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-sniff-'));
});
after(() => fs.rmSync(base, { recursive: true, force: true }));
beforeEach(() => clearProfileCache());

let n = 0;
/** Build a throwaway project. `files` maps relative path -> contents. */
function project(pkg, files = {}) {
  const root = path.join(base, `p${n++}`);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

describe('styling engine detection', () => {
  test('tailwind v4 — CSS-first config, no config file at all', () => {
    // v4 moved configuration OUT of tailwind.config.js and into @theme blocks
    // in CSS. A v3-only sniffer finds nothing in a current project.
    const root = project(
      { dependencies: { react: '^19.0.0' }, devDependencies: { tailwindcss: '^4.1.0' } },
      { 'src/index.css': '@import "tailwindcss";\n\n@theme {\n  --color-brand: #ff0066;\n  --spacing-huge: 8rem;\n}\n' },
    );
    const p = sniff(root);
    assert.equal(p.stylingEngine, 'tailwind');
    assert.match(p.tailwindTheme, /--color-brand: #ff0066/);
    assert.match(p.tailwindTheme, /--spacing-huge/);
  });

  test('tailwind v3 — config file read as text, never evaluated', () => {
    const root = project(
      { devDependencies: { tailwindcss: '^3.4.0' } },
      { 'tailwind.config.js': 'module.exports = {\n  theme: { extend: { colors: { brand: "#abc" } } },\n};\n' },
    );
    const p = sniff(root);
    assert.equal(p.stylingEngine, 'tailwind');
    assert.match(p.tailwindTheme, /brand/);
  });

  test('a v3 config that would throw if executed is still read safely', () => {
    // The daemon never executes project content — a config is just text.
    const root = project(
      { devDependencies: { tailwindcss: '^3.4.0' } },
      { 'tailwind.config.js': 'throw new Error("pwned");\nmodule.exports = { theme: { colors: { x: 1 } } };' },
    );
    assert.doesNotThrow(() => sniff(root));
    assert.match(sniff(root).tailwindTheme, /theme/);
  });

  test('comments are stripped from a v3 config', () => {
    const root = project(
      { devDependencies: { tailwindcss: '^3.4.0' } },
      { 'tailwind.config.ts': '// a leading note\n/* block */\nexport default { theme: {} };\n' },
    );
    const theme = sniff(root).tailwindTheme;
    assert.ok(!theme.includes('a leading note'));
    assert.ok(!theme.includes('block'));
  });

  test('css modules, detected from the target file', () => {
    const root = project(
      { dependencies: { react: '^19.0.0' } },
      {
        'src/Card.tsx': "import s from './Card.module.css';\nexport const C = () => <div className={s.x} />;",
        'src/Card.module.css': '.x { color: red }',
      },
    );
    assert.equal(sniff(root, { targetFile: 'src/Card.tsx' }).stylingEngine, 'css-modules');
  });

  test('css modules is NOT reported for a file that does not import one', () => {
    const root = project(
      { dependencies: { react: '^19.0.0' } },
      { 'src/Plain.tsx': 'export const C = () => <div />;', 'src/app.css': 'body{}' },
    );
    assert.equal(sniff(root, { targetFile: 'src/Plain.tsx' }).stylingEngine, 'vanilla');
  });

  test('styled-components', () => {
    const root = project({ dependencies: { 'styled-components': '^6.0.0' } });
    assert.equal(sniff(root).stylingEngine, 'styled-components');
  });

  test('emotion counts as styled-components', () => {
    const root = project({ dependencies: { '@emotion/styled': '^11.0.0' } });
    assert.equal(sniff(root).stylingEngine, 'styled-components');
  });

  test('vanilla when only plain CSS exists', () => {
    const root = project({ dependencies: { react: '^19.0.0' } }, { 'src/app.css': 'body{}' });
    assert.equal(sniff(root).stylingEngine, 'vanilla');
  });

  test('unknown when there is nothing to go on', () => {
    assert.equal(sniff(project({})).stylingEngine, 'unknown');
  });

  test('tailwind wins when several engines are installed', () => {
    // Projects accumulate styling libraries; tailwind is the most likely to be
    // what the component actually uses.
    const root = project(
      { dependencies: { 'styled-components': '^6.0.0', tailwindcss: '^4.0.0' } },
      { 'src/index.css': '@theme { --color-x: red; }' },
    );
    assert.equal(sniff(root).stylingEngine, 'tailwind');
  });
});

describe('extractThemeBlocks', () => {
  test('pulls a single block', () => {
    assert.deepEqual(extractThemeBlocks('@theme {\n --a: 1;\n}'), ['@theme {\n --a: 1;\n}']);
  });

  test('pulls several blocks', () => {
    assert.equal(extractThemeBlocks('@theme { --a: 1; }\nbody{}\n@theme { --b: 2; }').length, 2);
  });

  test('handles nested braces', () => {
    const css = '@theme {\n  --a: 1;\n  @media (min-width: 40rem) { --b: 2; }\n}';
    assert.deepEqual(extractThemeBlocks(css), [css]);
  });

  test('handles @theme inline', () => {
    assert.equal(extractThemeBlocks('@theme inline { --a: 1; }').length, 1);
  });

  test('returns nothing when there is no theme', () => {
    assert.deepEqual(extractThemeBlocks('body { color: red }'), []);
  });
});

describe('dependencies and metadata', () => {
  test('lists known UI libraries, sorted for cache stability', () => {
    // Unsorted output would serialize differently between runs and silently
    // invalidate the prompt cache prefix.
    const root = project({
      dependencies: { 'lucide-react': '1', clsx: '2', '@mui/material': '3', 'not-a-ui-lib': '4' },
    });
    assert.deepEqual(sniff(root).uiLibraries, ['@mui/material', 'clsx', 'lucide-react']);
  });

  test('reads dependencies, devDependencies and peerDependencies', () => {
    const root = project({
      dependencies: { clsx: '1' },
      devDependencies: { 'lucide-react': '1' },
      peerDependencies: { react: '19' },
    });
    const p = sniff(root);
    assert.deepEqual(p.uiLibraries, ['clsx', 'lucide-react']);
    assert.equal(p.framework, 'react');
  });

  test('detects typescript from a tsconfig even without the dependency', () => {
    const root = project({}, { 'tsconfig.json': '{}' });
    assert.equal(sniff(root).typescript, true);
  });

  test('survives a malformed package.json', () => {
    const root = path.join(base, 'broken');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), '{ not json');
    assert.doesNotThrow(() => sniff(root));
    assert.equal(sniff(root).framework, 'unknown');
  });

  test('survives a missing package.json', () => {
    const root = path.join(base, 'empty');
    fs.mkdirSync(root, { recursive: true });
    assert.doesNotThrow(() => sniff(root));
  });
});

describe('fingerprint and caching', () => {
  test('is stable across repeated sniffs of an unchanged project', () => {
    const root = project({ devDependencies: { tailwindcss: '^4.0.0' } }, { 'src/a.css': '@theme { --a: 1; }' });
    assert.equal(sniff(root).fingerprint, sniff(root).fingerprint);
  });

  test('changes when package.json changes', () => {
    const root = project({ dependencies: { clsx: '1' } });
    const before = sniff(root).fingerprint;
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ dependencies: { clsx: '1', 'lucide-react': '2' } }),
    );
    assert.notEqual(sniff(root).fingerprint, before);
  });

  test('sniffCached returns the identical object on a repeat call', () => {
    const root = project({ dependencies: { react: '19' } });
    assert.equal(sniffCached(root), sniffCached(root));
  });

  test('sniffCached re-sniffs after a config change', () => {
    const root = project({ dependencies: { clsx: '1' } });
    const first = sniffCached(root);
    // Ensure a different mtime on filesystems with coarse timestamps.
    const future = new Date(Date.now() + 2000);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { clsx: '1', antd: '5' } }));
    fs.utimesSync(path.join(root, 'package.json'), future, future);

    const second = sniffCached(root);
    assert.notEqual(second, first);
    assert.deepEqual(second.uiLibraries, ['antd', 'clsx']);
  });
});

describe('siblingStyles', () => {
  test('finds a co-located module stylesheet', () => {
    const root = project({}, { 'src/Card.tsx': 'x', 'src/Card.module.css': 'y' });
    assert.deepEqual(siblingStyles(root, 'src/Card.tsx'), ['src/Card.module.css']);
  });

  test('finds a plain co-located stylesheet', () => {
    const root = project({}, { 'src/Card.tsx': 'x', 'src/Card.css': 'y' });
    assert.deepEqual(siblingStyles(root, 'src/Card.tsx'), ['src/Card.css']);
  });

  test('returns nothing when there is no sibling', () => {
    const root = project({}, { 'src/Card.tsx': 'x' });
    assert.deepEqual(siblingStyles(root, 'src/Card.tsx'), []);
  });
});

describe('bounded scanning', () => {
  test('ignores node_modules when looking for CSS', () => {
    // A tailwind theme picked up from a dependency would be actively wrong,
    // and walking node_modules would stall the first turn.
    const root = project(
      { devDependencies: { tailwindcss: '^4.0.0' } },
      {
        'node_modules/pkg/theme.css': '@theme { --color-wrong: red; }',
        'src/index.css': '@theme { --color-right: blue; }',
      },
    );
    const theme = sniff(root).tailwindTheme;
    assert.match(theme, /--color-right/);
    assert.ok(!theme.includes('--color-wrong'));
  });
});
