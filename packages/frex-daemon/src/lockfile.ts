/**
 * The pairing lockfile: ~/.frex/daemon-<port>.json
 *
 * This is the bridge that gets the token from the daemon to the browser
 * (docs/01-HLD.md §5.3). The daemon writes it; the Vite plugin reads it with
 * plain `fs` and injects the token into the dev HTML. The extension can never
 * read it directly, which is the point — the plugin's filesystem access IS the
 * authorization signal.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type LockData = {
  port: number;
  token: string;
  root: string;
  pid: number;
  startedAt: number;
};

export function frexHome(): string {
  return process.env.FREX_HOME?.trim() || path.join(os.homedir(), '.frex');
}

export function lockPath(port: number): string {
  return path.join(frexHome(), `daemon-${port}.json`);
}

export function writeLock(data: LockData): string {
  const dir = frexHome();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = lockPath(data.port);

  // mode on open, not a later chmod, so the file is never briefly world-readable.
  //
  // NOTE: on Windows this mode is largely advisory — NTFS ACLs, not POSIX bits,
  // govern access, and the file inherits the user profile's ACL. That default
  // already restricts it to this user, which is the boundary we want, but it is
  // worth knowing the 0o600 is doing nothing here.
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  return file;
}

export function readLock(port: number): LockData | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath(port), 'utf8')) as Partial<LockData>;
    if (typeof parsed.token !== 'string' || typeof parsed.port !== 'number') return null;
    if (typeof parsed.root !== 'string' || typeof parsed.pid !== 'number') return null;
    return parsed as LockData;
  } catch {
    return null;
  }
}

export function removeLock(port: number): void {
  try {
    fs.unlinkSync(lockPath(port));
  } catch {
    // Already gone, or never written. Nothing to do.
  }
}

/**
 * True when a lockfile refers to a process that is no longer running.
 *
 * A crashed daemon leaves its lockfile behind; the plugin would then inject a
 * token nothing is listening for. signal 0 tests liveness without signalling.
 */
export function isStale(data: LockData): boolean {
  try {
    process.kill(data.pid, 0);
    return false;
  } catch {
    return true;
  }
}
