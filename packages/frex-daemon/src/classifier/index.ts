/**
 * Route classifier module entry.
 *
 * Decides whether a patch can be previewed as instant scoped CSS (Route A)
 * or requires writing to disk and triggering dev-server HMR (Route B).
 */
export * from './types.js';
export * from './policy.js';
export * from './ast-diff.js';
