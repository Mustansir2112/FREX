/**
 * Project profile caching and fingerprint invalidation.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { ProjectProfile } from 'frex-shared';
import type { SniffOptions } from './types.js';

/**
 * Hash of config files' size and mtime.
 * Recompute the profile only when something it was derived from changed.
 */
export function fingerprint(files: string[]): string {
  const h = crypto.createHash('sha1');
  for (const f of [...files].sort()) {
    try {
      const st = fs.statSync(f);
      h.update(`${f}:${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      h.update(`${f}:missing`);
    }
  }
  return h.digest('hex').slice(0, 12);
}

/** Cached profile plus the exact files its fingerprint was computed from. */
const cache = new Map<string, { profile: ProjectProfile; sources: string[] }>();

export function getCachedProfile(
  key: string,
): { profile: ProjectProfile; sources: string[] } | undefined {
  return cache.get(key);
}

export function setCachedProfile(
  key: string,
  entry: { profile: ProjectProfile; sources: string[] },
): void {
  cache.set(key, entry);
}

export function clearProfileCache(): void {
  cache.clear();
}
