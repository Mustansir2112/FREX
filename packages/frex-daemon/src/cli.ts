#!/usr/bin/env node
/**
 * `npx frex` — start the daemon for the project in the current directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createDaemon } from './server.js';
import { mintToken } from './security.js';
import { isStale, readLock, removeLock, writeLock } from './lockfile.js';
import { loadConfig } from './config.js';
import { createProviderChain } from './providers/factory.js';
import { DemoProvider } from './providers/demo.js';
import type { Provider } from './providers/types.js';
import { Journal } from './journal.js';

const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};

const port = Number(flag('port', '9999'));
const root = path.resolve(flag('root', process.cwd()));

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`frex: invalid port "${port}"`);
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'package.json'))) {
  console.error(`frex: no package.json in ${root}`);
  console.error('       run this from your project root, or pass --root <dir>');
  process.exit(1);
}

// A crashed daemon leaves its lockfile behind; the plugin would then inject a
// token nothing is listening for. Clear it rather than refusing to start.
const existing = readLock(port);
if (existing && isStale(existing)) {
  console.log(`frex: clearing stale lockfile from pid ${existing.pid}`);
  removeLock(port);
} else if (existing) {
  console.error(`frex: a daemon is already running on port ${port} (pid ${existing.pid})`);
  process.exit(1);
}

// Previews left unreviewed by a previous run (crash, Ctrl-C mid-review). Never
// silently keep OR silently revert them: both lose something. Ask, via flags.
const journal = new Journal(root);
const pending = journal.pending();
if (pending.length > 0) {
  if (args.includes('--revert-orphans')) {
    const { reverted, refused } = journal.revertPending();
    console.log(`frex: reverted ${reverted.length} unreviewed change(s)`);
    for (const r of refused) console.log(`frex: could not revert ${r.entry.file}: ${r.reason}`);
  } else if (args.includes('--keep-orphans')) {
    console.log(`frex: kept ${journal.keepPending().length} unreviewed change(s)`);
  } else {
    const files = [...new Set(pending.map((e) => e.file))].join(', ');
    console.log(`\n  \x1b[33mfrex: ${pending.length} unreviewed change(s) from a previous run\x1b[0m: ${files}`);
    console.log('  \x1b[2mRestart with --revert-orphans to undo them, or --keep-orphans to keep them.\x1b[0m');
  }
}

const token = mintToken();
const demoMode = args.includes('--demo') || process.env.FREX_DEMO === '1';
const config = loadConfig(process.env, root);

// Priority chain provider (claude -> gemini -> openai -> groq), or deterministic DemoProvider in --demo mode
const chain = demoMode ? null : config.runtimeConfig ? createProviderChain(config.runtimeConfig.providers) : null;
const provider: Provider | undefined = demoMode
  ? new DemoProvider()
  : chain && chain.entries.length > 0
    ? chain
    : undefined;

const daemon = createDaemon({ root, port, token, provider, model: config.model, effort: config.effort });

try {
  const bound = await daemon.start();
  const lock = writeLock({ port: bound, token, root, pid: process.pid, startedAt: Date.now() });

  const providerSummary = demoMode
    ? 'demo-recorded (deterministic offline demo — real Vite + patcher + journal, synthetic LLM)'
    : chain && chain.entries.length > 0
      ? `${chain.name} (${chain.entries.length} active in priority order)`
      : `(none active — configure in extension settings)`;

  console.log('');
  console.log('  \x1b[35mFREX\x1b[0m daemon');
  console.log(`  \x1b[2mroot\x1b[0m    ${root}`);
  console.log(`  \x1b[2mlisten\x1b[0m  127.0.0.1:${bound} + [::1]:${bound}`);
  console.log(`  \x1b[2mlock\x1b[0m    ${lock}`);
  console.log(`  \x1b[2mtoken\x1b[0m   ${token.slice(0, 8)}…  \x1b[2m(paste in the FREX popup if auto-pairing fails)\x1b[0m`);
  console.log(
    provider
      ? `  \x1b[2mchain\x1b[0m   ${providerSummary}`
      : `  \x1b[2mchain\x1b[0m   \x1b[33mno active providers\x1b[0m \x1b[2m— add API keys directly via the extension settings (⚙️)\x1b[0m`,
  );
  console.log('');
  console.log('  \x1b[2mRestart your dev server so the plugin picks up the token.\x1b[0m');
  console.log('');
} catch (err) {
  const e = err as NodeJS.ErrnoException;
  if (e.code === 'EADDRINUSE') {
    console.error(`frex: port ${port} is already in use. Try --port <other>.`);
  } else {
    console.error(`frex: failed to start — ${e.message}`);
  }
  process.exit(1);
}

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  removeLock(port);
  await daemon.stop();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
