/**
 * Reset tool restricted strictly to the synthetic `fixtures/broken-app` directory.
 * Restores fixture source files and removes temporary `.frex/` transaction state.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const fixtureDir = path.resolve(process.cwd(), 'fixtures', 'broken-app');
const frexDir = path.join(fixtureDir, '.frex');

if (!fs.existsSync(path.join(fixtureDir, 'package.json'))) {
  console.error(`Refusing reset: fixtures/broken-app not found at ${fixtureDir}`);
  process.exit(1);
}

try {
  execFileSync('git', ['checkout', '--', 'fixtures/broken-app/src'], {
    cwd: process.cwd(),
    stdio: 'inherit',
  });
} catch (err) {
  console.error(`Failed to restore fixtures/broken-app/src via git: ${(err as Error).message}`);
  process.exit(1);
}

fs.rmSync(frexDir, { recursive: true, force: true });
console.log(`Reset synthetic fixture at ${fixtureDir}`);
