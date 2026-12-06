import { test } from 'node:test';
import assert from 'node:assert/strict';
import { annotate, collectJsxElements, anchorId } from '../dist/index.js';

const REL = 'src/Demo.tsx';
const ids = (code, rel = REL) => collectJsxElements(code, rel).map((e) => e.id);

test('ordinals count per tag in document order', () => {
  const code = `export const A = () => (
  <div>
    <span>one</span>
    <div><span>two</span></div>
  </div>
);`;
  const els = collectJsxElements(code, REL);
  assert.deepEqual(
    els.map((e) => `${e.tag}#${e.ordinal}`),
    ['div#1', 'span#1', 'div#2', 'span#2'],
  );
});

test('same-line siblings get distinct ids and distinct columns', () => {
  const code = `export const A = () => <p><span>a</span> <span>b</span></p>;`;
  const els = collectJsxElements(code, REL).filter((e) => e.tag === 'span');
  assert.equal(els.length, 2);
  assert.notEqual(els[0].id, els[1].id);
  assert.equal(els[0].line, els[1].line, 'same line');
  assert.notEqual(els[0].col, els[1].col, 'different columns');
});

test('anchor ids survive line drift — the property the design depends on', () => {
  // docs/01-HLD.md §4: after an accepted patch shifts lines, previously issued
  // anchors must still resolve. Ids are ordinal-based, so they must not move.
  const before = `export const A = () => (
  <div>
    <span>hi</span>
  </div>
);`;
  const after = `import { useState } from 'react';
// a comment the patch added
export const A = () => (
  <div>
    <span>hi</span>
  </div>
);`;

  assert.deepEqual(ids(after), ids(before), 'ids unchanged by inserted lines');

  const spanBefore = collectJsxElements(before, REL).find((e) => e.tag === 'span');
  const spanAfter = collectJsxElements(after, REL).find((e) => e.tag === 'span');
  assert.notEqual(spanAfter.line, spanBefore.line, 'line DID move');
  assert.equal(spanAfter.id, spanBefore.id, 'id did NOT move');
});

test('ids change when same-tag elements are inserted above (re-anchor required)', () => {
  // The documented failure mode: structural insertion shifts ordinals. This is
  // acceptable because that is exactly when re-anchoring is needed anyway.
  const before = `export const A = () => (<div><span>b</span></div>);`;
  const after = `export const A = () => (<div><span>a</span><span>b</span></div>);`;
  const spanBefore = collectJsxElements(before, REL).filter((e) => e.tag === 'span');
  const spanAfter = collectJsxElements(after, REL).filter((e) => e.tag === 'span');
  assert.equal(spanBefore[0].id, spanAfter[0].id, 'first span keeps ordinal 1');
  assert.equal(spanAfter.length, 2);
  assert.notEqual(spanBefore[0].id, spanAfter[1].id);
});

test('ids are namespaced by file path', () => {
  const code = `export const A = () => <div />;`;
  assert.notEqual(ids(code, 'src/A.tsx')[0], ids(code, 'src/B.tsx')[0]);
});

test('anchorId is a pure function of (file, tag, ordinal)', () => {
  assert.equal(anchorId('src/A.tsx', 'div', 3), anchorId('src/A.tsx', 'div', 3));
  assert.notEqual(anchorId('src/A.tsx', 'div', 3), anchorId('src/A.tsx', 'div', 4));
});

test('self-closing elements are annotated before the slash', () => {
  const code = `export const A = () => <input value="x" />;`;
  const out = annotate(code, REL).code;
  assert.match(out, /<input data-frex-id="[0-9a-f]{8}" data-frex-loc="src\/Demo\.tsx:1:24" data-frex-tag="input" value="x" \/>/);
});

test('component usage sites are annotated', () => {
  const code = `export const A = () => <Button variant="primary">go</Button>;`;
  const out = annotate(code, REL).code;
  assert.match(out, /<Button data-frex-id="[0-9a-f]{8}"/);
});

test('member-expression and fragment names are skipped', () => {
  const code = `export const A = () => (<><Foo.Bar>x</Foo.Bar><div /></>);`;
  const els = collectJsxElements(code, REL);
  assert.deepEqual(els.map((e) => e.tag), ['div'], 'only the plain identifier is collected');
});

test('transform is purely additive — original bytes are preserved', () => {
  const code = `export const A = () => (
  <div   className='keep'   /* comment */ >
    {  /* spacing */  }
  </div>
);`;
  const out = annotate(code, REL).code;
  // Strip only what we injected; the result must equal the input byte for byte.
  const stripped = out.replace(/ data-frex-id="[0-9a-f]{8}" data-frex-loc="[^"]*" data-frex-tag="[^"]*"/g, '');
  assert.equal(stripped, code);
});

test('the JSX tag name is emitted, not the DOM tag name', () => {
  // <Button> renders as <button>; the picker needs the JSX name.
  const out = annotate(`export const A = () => <Button>go</Button>;`, REL).code;
  assert.match(out, /data-frex-tag="Button"/);
});

test('a sourcemap is produced', () => {
  const out = annotate(`export const A = () => <div />;`, REL);
  assert.ok(out.map);
  assert.ok(out.map.mappings.length > 0);
});

test('unparseable source returns null rather than throwing', () => {
  assert.equal(collectJsxElements(`export const A = () => (<div`, REL), null);
});

test('a file with no JSX returns null', () => {
  assert.equal(annotate(`export const x = 1;`, REL), null);
});
