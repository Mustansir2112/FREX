/**
 * Project styling and dependency sniffer.
 *
 * docs/02-LLD.md §6.
 * Reads files as pure text without evaluating or importing project code.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectProfile } from 'frex-shared';
import { readJson } from './fs-walker.js';
import { detectTailwind } from './tailwind.js';
import { detectEngine } from './engine.js';
import {
  fingerprint,
  getCachedProfile,
  setCachedProfile,
  clearProfileCache,
} from './cache.js';
import {
  UI_LIBRARIES,
  type Pkg,
  type SniffOptions,
} from './types.js';

export * from './types.js';
export * from './fs-walker.js';
export * from './tailwind.js';
export * from './engine.js';
export * from './cache.js';

export function sniff(root: string, opts: SniffOptions = {}): ProjectProfile {
  return sniffWithSources(root, opts).profile;
}

/** Reports both the profile and the list of source files it was derived from. */
export function sniffWithSources(
  root: string,
  opts: SniffOptions = {},
): { profile: ProjectProfile; sources: string[] } {
  const pkgPath = path.join(root, 'package.json');
  const pkg = readJson<Pkg>(pkgPath) ?? {};

  const deps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
  };
  const has = (name: string) => Object.hasOwn(deps, name);

  const tailwind = detectTailwind(root, deps);
  const stylingEngine = detectEngine(root, has, tailwind.present, opts.targetFile);

  const sources = [pkgPath, ...tailwind.sources];

  return {
    profile: {
      root,
      stylingEngine,
      uiLibraries: UI_LIBRARIES.filter(has).sort(),
      tailwindTheme: tailwind.theme,
      framework: has('react') ? 'react' : 'unknown',
      typescript: has('typescript') || fs.existsSync(path.join(root, 'tsconfig.json')),
      fingerprint: fingerprint(sources),
    },
    sources,
  };
}

/**
 * Cached sniff. Recomputed only when source config files change.
 */
export function sniffCached(root: string, opts: SniffOptions = {}): ProjectProfile {
  const key = `${root} ${opts.targetFile ?? ''}`;
  const hit = getCachedProfile(key);
  if (hit && fingerprint(hit.sources) === hit.profile.fingerprint) {
    return hit.profile;
  }
  const { profile, sources } = sniffWithSources(root, opts);
  setCachedProfile(key, { profile, sources });
  return profile;
}
