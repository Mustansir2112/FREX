import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildComponentContext, findComponentUsages, resolveComponentDefinition } from '../dist/index.js';

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-ctx-'));
  fs.mkdirSync(path.join(dir, 'src/components/Button'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/pages'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'src/components/Button/Button.styles.ts'),
    'export const btnBase = "px-4 py-2 rounded bg-blue-600 text-white";\n',
  );
  fs.writeFileSync(
    path.join(dir, 'src/components/Button/Button.types.ts'),
    'export type ButtonProps = { children: string; className?: string };\n',
  );
  fs.writeFileSync(
    path.join(dir, 'src/components/Button/Button.tsx'),
    `import { btnBase } from './Button.styles';
import type { ButtonProps } from './Button.types';
export function Button({ children, className = '' }: ButtonProps) {
  return <button className={\`\${btnBase} \${className}\`}>{children}</button>;
}
`,
  );
  fs.writeFileSync(
    path.join(dir, 'src/components/Button/index.ts'),
    `export { Button } from './Button';\n`,
  );
  fs.writeFileSync(
    path.join(dir, 'src/pages/PricingPage.tsx'),
    `import { Button } from '../components/Button';
export function PricingPage() {
  return <section><Button>Buy</Button></section>;
}
`,
  );
  fs.writeFileSync(
    path.join(dir, 'src/pages/HomePage.tsx'),
    `import { Button } from '../components/Button';
export function HomePage() {
  return <main><Button>Start</Button></main>;
}
`,
  );
  return dir;
}

describe('multi-file context & usage finder', () => {
  test('resolves component definition through barrel index.ts', () => {
    const dir = makeTempProject();
    try {
      const def = resolveComponentDefinition(dir, 'src/pages/PricingPage.tsx', 'Button');
      assert.equal(def, 'src/components/Button/Button.tsx');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('counts component usages across project pages', () => {
    const dir = makeTempProject();
    try {
      const usages = findComponentUsages(dir, 'src/components/Button/Button.tsx');
      assert.equal(usages.usageCount, 2);
      assert.deepEqual(usages.sampleUsageFiles, [
        'src/pages/HomePage.tsx',
        'src/pages/PricingPage.tsx',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('gathers segregated dependencies and call-site file when clicked inside Button.tsx', () => {
    const dir = makeTempProject();
    try {
      const ctx = buildComponentContext(
        dir,
        {
          anchor: { id: 'aaaa1111', file: 'src/components/Button/Button.tsx', line: 4, col: 10, tag: 'button' },
          rect: { x: 0, y: 0, w: 100, h: 40 },
          computed: {},
          domSketch: '<button>Buy</button>',
          ancestors: [],
          domTag: 'button',
          callSiteChain: [
            {
              anchor: { id: 'bbbb2222', file: 'src/pages/PricingPage.tsx', line: 3, col: 20, tag: 'Button' },
              componentName: 'Button',
              file: 'src/pages/PricingPage.tsx',
              line: 3,
              col: 20,
            },
          ],
        },
        { file: 'src/components/Button/Button.tsx', startLine: 4, startCol: 10, endLine: 4, endCol: 76, text: '<button />' },
      );

      assert.equal(ctx.primaryFile, 'src/components/Button/Button.tsx');
      assert.equal(ctx.callSiteFile, 'src/pages/PricingPage.tsx');
      assert.equal(ctx.scopeInfo.canScopeToInstance, true);
      assert.equal(ctx.scopeInfo.instanceTargetFile, 'src/pages/PricingPage.tsx');
      assert.equal(ctx.scopeInfo.globalTargetFile, 'src/components/Button/Button.tsx');
      assert.equal(ctx.scopeInfo.usageCount, 2);
      assert.ok(ctx.allFiles.includes('src/components/Button/Button.styles.ts'));
      assert.ok(ctx.allFiles.includes('src/components/Button/Button.types.ts'));
      assert.ok(ctx.allFiles.includes('src/pages/PricingPage.tsx'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('gathers component definition and its styles when clicked at call-site <Button> in PricingPage.tsx', () => {
    const dir = makeTempProject();
    try {
      const ctx = buildComponentContext(
        dir,
        {
          anchor: { id: 'bbbb2222', file: 'src/pages/PricingPage.tsx', line: 3, col: 20, tag: 'Button' },
          rect: { x: 0, y: 0, w: 100, h: 40 },
          computed: {},
          domSketch: '<button>Buy</button>',
          ancestors: [],
          domTag: 'button',
        },
        { file: 'src/pages/PricingPage.tsx', startLine: 3, startCol: 20, endLine: 3, endCol: 40, text: '<Button>Buy</Button>' },
      );

      assert.equal(ctx.primaryFile, 'src/pages/PricingPage.tsx');
      assert.equal(ctx.definitionFile, 'src/components/Button/Button.tsx');
      assert.equal(ctx.scopeInfo.instanceTargetFile, 'src/pages/PricingPage.tsx');
      assert.equal(ctx.scopeInfo.globalTargetFile, 'src/components/Button/Button.tsx');
      assert.equal(ctx.scopeInfo.usageCount, 2);
      assert.ok(ctx.allFiles.includes('src/components/Button/Button.tsx'));
      assert.ok(ctx.allFiles.includes('src/components/Button/Button.styles.ts'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
