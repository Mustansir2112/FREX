import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jail, isInsideJail, JailViolation } from '../dist/index.js';

let base, root, sibling, canSymlink;

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-jail-'));
  root = path.join(base, 'project');
  // Deliberately a name for which `root` is a string PREFIX. A naive
  // startsWith() check would let "project-evil" escape "project".
  sibling = path.join(base, 'project-evil');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'App.tsx'), 'x');
  fs.writeFileSync(path.join(sibling, 'evil.tsx'), 'x');

  try {
    fs.symlinkSync(sibling, path.join(root, 'src', 'link'), 'dir');
    canSymlink = true;
  } catch {
    canSymlink = false; // Windows without Developer Mode / admin
  }
});

after(() => fs.rmSync(base, { recursive: true, force: true }));

describe('accepts legitimate paths', () => {
  test('an existing file with an allowed extension', () => {
    assert.equal(jail(root, 'src/App.tsx'), path.join(root, 'src', 'App.tsx'));
  });

  test('a file that does not exist yet in an existing directory', () => {
    assert.equal(jail(root, 'src/New.tsx'), path.join(root, 'src', 'New.tsx'));
  });

  test('posix separators on any platform', () => {
    assert.ok(isInsideJail(root, 'src/App.tsx'));
  });

  test('a config read when the extension check is waived', () => {
    assert.ok(isInsideJail(root, 'package.json', { allowAnyExtension: true }));
    assert.ok(!isInsideJail(root, 'package.json'));
  });
});

describe('blocks traversal', () => {
  test('../ escape', () => {
    assert.throws(() => jail(root, '../project-evil/evil.tsx'), JailViolation);
  });

  test('deep ../ escape', () => {
    assert.throws(() => jail(root, 'src/../../../../../../tmp/evil.tsx'), JailViolation);
  });

  test('absolute path', () => {
    assert.throws(() => jail(root, path.join(sibling, 'evil.tsx')), JailViolation);
  });

  test('the prefix-sibling attack: "project-evil" must not pass for root "project"', () => {
    // The separator in the startsWith check is what stops this one.
    assert.throws(() => jail(root, '../project-evil/evil.tsx'), JailViolation);
    assert.ok(!isInsideJail(root, '../project-evil/evil.tsx'));
  });

  test('null byte', () => {
    assert.throws(() => jail(root, 'src/App.tsx\0.png'), JailViolation);
  });

  test('empty and non-string input', () => {
    for (const bad of ['', null, undefined, 42, {}]) {
      assert.throws(() => jail(root, bad), JailViolation);
    }
  });
});

describe('blocks symlink escape', () => {
  test('a symlinked directory pointing outside the root', { skip: !canSymlink && 'symlinks unavailable' }, () => {
    // path.resolve() alone cannot catch this — it is pure string math and has
    // no idea src/link leaves the project. Only realpath does.
    assert.ok(fs.existsSync(path.join(root, 'src', 'link', 'evil.tsx')));
    assert.throws(() => jail(root, 'src/link/evil.tsx'), JailViolation);
  });
});

describe('blocks dangerous paths inside the root', () => {
  test('.git — writing a hook is code execution on next commit', () => {
    assert.throws(() => jail(root, '.git/hooks/pre-commit.js'), JailViolation);
  });

  test('node_modules', () => {
    assert.throws(() => jail(root, 'node_modules/pkg/index.js'), JailViolation);
  });

  test('.frex — our own journal must not be client-writable', () => {
    assert.throws(() => jail(root, '.frex/journal.js'), JailViolation);
  });

  test('build/tooling configs (vite.config.ts, tailwind.config.js) are blocked for writes', () => {
    assert.throws(() => jail(root, 'vite.config.ts'), JailViolation);
    assert.throws(() => jail(root, 'tailwind.config.js'), JailViolation);
    assert.ok(isInsideJail(root, 'vite.config.ts', { allowAnyExtension: true }));
  });
});

describe('enforces the extension allowlist', () => {
  for (const bad of ['notes.md', 'data.json', 'Makefile', 'script.sh', 'app.tsx.bak', '.env']) {
    test(`rejects ${bad}`, () => {
      assert.throws(() => jail(root, `src/${bad}`), JailViolation);
    });
  }

  for (const good of ['App.tsx', 'util.ts', 'old.jsx', 'main.js', 'style.css', 'theme.scss']) {
    test(`accepts ${good}`, () => {
      assert.ok(isInsideJail(root, `src/${good}`));
    });
  }

  test('extension matching is case-insensitive', () => {
    assert.ok(isInsideJail(root, 'src/App.TSX'));
  });
});

describe('JailViolation carries context', () => {
  test('records the requested path and a code', () => {
    try {
      jail(root, '../project-evil/evil.tsx');
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof JailViolation);
      assert.equal(err.code, 'JAIL_VIOLATION');
      assert.equal(err.requested, '../project-evil/evil.tsx');
    }
  });
});
