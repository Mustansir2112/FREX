/**
 * Atomic file writer handling operating-system file locks and temp-file replacement.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Synchronous sleep without spinning the CPU using Atomics.wait. */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes to a temp file in `.frex/tmp`, then atomically renames over the target.
 *
 * Windows can refuse a rename while an editor or antivirus holds the file
 * open (EPERM/EBUSY), so it retries with exponential backoff before falling
 * back to a direct write.
 */
export function atomicWrite(frexDir: string, abs: string, content: string | Buffer): void {
  const tmp = path.join(frexDir, 'tmp', `${path.basename(abs)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, content);
  try {
    fs.chmodSync(tmp, fs.statSync(abs).mode);
  } catch {
    // Target may not exist yet, or chmod is a no-op on this platform.
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, abs);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      sleepSync(40 * (attempt + 1));
    }
  }

  // Still locked. A non-atomic write beats failing the turn outright.
  fs.writeFileSync(abs, content);
  fs.rmSync(tmp, { force: true });
}
