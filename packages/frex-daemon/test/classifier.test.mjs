/**
 * diffFacts + classify: does a patch route to A (shadow CSS) or B (disk write)?
 *
 * The asymmetry these tests encode: Route B is always correct, just slower, so
 * a wrong 'B' costs a file write while a wrong 'A' previews something that is
 * not what the source says. Every ambiguous case must land on B.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, diffFacts } from '../dist/index.js';

const BASE = `import { useState } from 'react';
import { Button } from './Button.tsx';

export function Panel({ open }) {
  const [count, setCount] = useState(0);
  if (!open) return null;
  return (
    <div className="flex items-start gap-2">
      <span className="text-sm">Total</span>
      <Button onClick={() => setCount(count + 1)}>Add</Button>
    </div>
  );
}
`;

const route = (after, said = 'cosmetic') => classify(diffFacts(BASE, after, said));

test('a className-only change is Route A', () => {
  const after = BASE.replace('items-start', 'items-center');
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.deepEqual(facts.attrsChanged, ['className']);
  assert.equal(facts.treeShapeChanged, false);
  assert.equal(facts.textChanged, false);
  assert.equal(classify(facts), 'A');
});

test('a style attribute change is Route A', () => {
  const after = BASE.replace('<span className="text-sm">', '<span className="text-sm" style={{ opacity: 1 }}>');
  // A brand-new attribute counts as changed: absent -> present.
  assert.ok(diffFacts(BASE, after, 'cosmetic').attrsChanged.includes('style'));
});

test('an identical file changes nothing, so there is no attribute to preview', () => {
  const facts = diffFacts(BASE, BASE, 'cosmetic');
  assert.deepEqual(facts.attrsChanged, []);
  assert.deepEqual(facts.newIdentifiers, []);
  assert.equal(classify(facts), 'B'); // nothing to approximate
});

test('the model saying structural is respected even when the diff looks cosmetic', () => {
  const after = BASE.replace('items-start', 'items-center');
  assert.equal(classify(diffFacts(BASE, after, 'structural')), 'B');
});

test('changed text content is Route B — CSS cannot rewrite text', () => {
  const after = BASE.replace('>Total<', '>Sum<');
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.equal(facts.textChanged, true);
  assert.equal(classify(facts), 'B');
});

test('a new import is Route B', () => {
  const after = BASE.replace("import { Button }", "import { Badge, Button }");
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.equal(facts.importsChanged, true);
  assert.equal(classify(facts), 'B');
});

test('a new hook is Route B', () => {
  const after = BASE.replace(
    'const [count, setCount] = useState(0);',
    'const [count, setCount] = useState(0);\n  const ref = useRef(null);',
  );
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.equal(facts.hooksChanged, true);
  assert.equal(classify(facts), 'B');
});

test('a custom use* hook counts as a hook', () => {
  const after = BASE.replace(
    'const [count, setCount] = useState(0);',
    'const [count, setCount] = useState(0);\n  const theme = useProjectTheme();',
  );
  assert.equal(diffFacts(BASE, after, 'cosmetic').hooksChanged, true);
});

test('reordering imports alone is not a change', () => {
  const after = BASE.replace(
    "import { useState } from 'react';\nimport { Button } from './Button.tsx';",
    "import { Button } from './Button.tsx';\nimport { useState } from 'react';",
  );
  assert.equal(diffFacts(BASE, after, 'cosmetic').importsChanged, false);
});

test('a new element is Route B', () => {
  const after = BASE.replace('<span className="text-sm">Total</span>', '<span className="text-sm">Total</span>\n      <hr />');
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.equal(facts.treeShapeChanged, true);
  assert.equal(classify(facts), 'B');
});

test('a changed tag name is Route B', () => {
  const after = BASE.replace('<span className="text-sm">Total</span>', '<strong className="text-sm">Total</strong>');
  assert.equal(diffFacts(BASE, after, 'cosmetic').treeShapeChanged, true);
});

test('attributes are not compared once the tree shape differs', () => {
  // Indices no longer line up, so a className compare would pair up unrelated
  // elements and report a change that never happened.
  const after = BASE.replace('<div className="flex items-start gap-2">', '<section>\n      <div className="flex items-start gap-2">')
    .replace('</div>\n  );', '</div>\n    </section>\n  );');
  assert.deepEqual(diffFacts(BASE, after, 'cosmetic').attrsChanged, []);
});

test('a new handler identifier is Route B', () => {
  const after = BASE.replace('<span className="text-sm">', '<span className="text-sm" onMouseEnter={handleHover}>');
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.ok(facts.newIdentifiers.includes('handleHover'));
  assert.equal(classify(facts), 'B');
});

test('a non-cosmetic attribute is Route B even with no new identifiers', () => {
  const after = BASE.replace('<Button onClick=', '<Button disabled onClick=');
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.ok(facts.attrsChanged.includes('disabled'));
  assert.equal(classify(facts), 'B');
});

test('an unparseable side reports every fact as changed', () => {
  const facts = diffFacts(BASE, 'export function Broken( { <<< }', 'cosmetic');
  assert.equal(facts.treeShapeChanged, true);
  assert.equal(classify(facts), 'B');
});

test('adding or changing a JSXSpreadAttribute forces Route B', () => {
  const after = BASE.replace('<span className="text-sm">', '<span className="text-sm" {...extra}>');
  const facts = diffFacts(BASE, after, 'cosmetic');
  assert.equal(facts.logicOrStructureChanged, true);
  assert.equal(classify(facts), 'B');
});

test('changing a JSXMemberExpression tag forces Route B', () => {
  const before = 'export function C() { return <UI.Card><UI.Title className="a">x</UI.Title></UI.Card>; }';
  const after = 'export function C() { return <UI.Card><UI.Subtitle className="a">x</UI.Subtitle></UI.Card>; }';
  const facts = diffFacts(before, after, 'cosmetic');
  assert.equal(facts.treeShapeChanged, true);
  assert.equal(classify(facts), 'B');
});

test('changing a dynamic className expression conditional forces Route B', () => {
  const before = 'export function C({ ok }: { ok: boolean }) { return <div className={ok ? "a" : "b"} />; }';
  const after = 'export function C({ ok }: { ok: boolean }) { return <div className={!ok ? "a" : "c"} />; }';
  const facts = diffFacts(before, after, 'cosmetic');
  assert.equal(facts.logicOrStructureChanged, true);
  assert.equal(classify(facts), 'B');
});

test('changing hook arguments forces Route B', () => {
  const before = 'import { useState } from "react"; export function C() { const [n] = useState(0); return <div className="a">{n}</div>; }';
  const after = 'import { useState } from "react"; export function C() { const [n] = useState(1); return <div className="a">{n}</div>; }';
  const facts = diffFacts(before, after, 'cosmetic');
  assert.equal(facts.logicOrStructureChanged, true);
  assert.equal(classify(facts), 'B');
});

test('changing an inline handler body forces Route B', () => {
  const before = 'export function C() { return <button className="a" onClick={() => console.log("a")}>hi</button>; }';
  const after = 'export function C() { return <button className="a" onClick={() => console.log("b")}>hi</button>; }';
  const facts = diffFacts(before, after, 'cosmetic');
  assert.equal(facts.logicOrStructureChanged, true);
  assert.equal(classify(facts), 'B');
});
