/**
 * End-to-end check: plugin -> Vite transform -> React -> real DOM attributes.
 *
 * The unit tests prove the plugin emits the right source text and that the
 * picker handles the right attribute shapes. This closes the gap between them
 * by loading the actual fixture components through Vite (with the plugin in the
 * pipeline) and rendering them, then asserting the attributes survived into
 * rendered HTML.
 *
 * Run: node verify-dom.mjs
 */
import { createServer } from 'vite';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';

const server = await createServer({
  configFile: './vite.config.ts',
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  // We only SSR two modules; the dep pre-bundler would race our shutdown and
  // print an unrelated scan error.
  optimizeDeps: { noDiscovery: true, include: [] },
});

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

try {
  const { Modal } = await server.ssrLoadModule('/src/Modal.tsx');
  const html = renderToStaticMarkup(React.createElement(Modal, { open: true, onClose() {} }));

  const ids = [...html.matchAll(/data-frex-id="([0-9a-f]{8})"/g)].map((m) => m[1]);
  const locs = [...html.matchAll(/data-frex-loc="([^"]+)"/g)].map((m) => m[1]);
  const tags = [...html.matchAll(/data-frex-tag="([^"]+)"/g)].map((m) => m[1]);

  check('attributes reach rendered DOM', ids.length > 0, `${ids.length} annotated nodes`);
  check('ids are unique', new Set(ids).size === ids.length);
  check('every id has a matching loc', ids.length === locs.length);
  check('every id has a matching tag', ids.length === tags.length);
  // Modal renders Button, so both source files legitimately appear.
  check(
    'every loc points at a real fixture source file',
    locs.every((l) => l.startsWith('src/Modal.tsx:') || l.startsWith('src/Button.tsx:')),
    [...new Set(locs.map((l) => l.split(':')[0]))].join(', '),
  );

  // <Button> spreads {...rest}, so its JSX tag must survive onto a <button>.
  check(
    'component usage site keeps its JSX tag through prop spreading',
    /<button[^>]*data-frex-tag="Button"/.test(html),
    'Button -> <button>',
  );

  // The SAME <button> node is annotated twice: once by Button.tsx's own
  // <button> element, and once by the id Modal.tsx passed down as a prop.
  // Our attributes are injected immediately after the tag name, so any
  // {...rest} spread necessarily comes later and wins — which means the
  // USAGE SITE beats the definition. That is the behaviour we want: clicking
  // the button should edit Modal.tsx, not Button.tsx.
  const buttonTag = /<button[^>]*>/.exec(html)?.[0] ?? '';
  check(
    'usage site overrides component definition on the same node',
    buttonTag.includes('src/Modal.tsx:') && !buttonTag.includes('src/Button.tsx:'),
    buttonTag.match(/data-frex-loc="([^"]+)"/)?.[1] ?? 'none',
  );
  check(
    'the overriding id, loc and tag stay a consistent triple',
    (buttonTag.match(/data-frex-loc="([^"]+)"/g) ?? []).length === 1 &&
      (buttonTag.match(/data-frex-tag="([^"]+)"/g) ?? []).length === 1,
  );

  // <Badge> does NOT spread, so its attributes must be absent — the documented
  // fallback path where the picker walks up to the nearest annotated ancestor.
  const badge = /<span class="ml-2[^"]*"[^>]*>/.exec(html)?.[0] ?? '';
  check('non-spreading component drops the attribute as documented', !badge.includes('data-frex-id'), badge.slice(0, 60));

  // The two same-line spans must be distinguishable by column.
  const spanLocs = locs.filter((l) => /:48:/.test(l));
  check('same-line siblings differ by column', new Set(spanLocs).size === spanLocs.length && spanLocs.length === 2, spanLocs.join(' | '));

  check('self-closing hr is annotated', /<hr[^>]*data-frex-id=/.test(html));

  console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`} — ${ids.length} annotated nodes rendered`);
} finally {
  await server.close();
}

process.exit(failures === 0 ? 0 : 1);
