import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, reanchor } from '../dist/index.js';
import { collectJsxElements } from 'frex-plugin';

const REL = 'src/Modal.tsx';

const SRC = `export function Modal() {
  return (
    <div className="wrap">
      <header className="head">
        <h2>Title</h2>
      </header>
      <p><span>a</span> <span>b</span></p>
      <footer className="foot">
        <Button variant="ghost">Cancel</Button>
        <Button variant="primary">Delete</Button>
      </footer>
    </div>
  );
}`;

/** Build an anchor the way the browser would, from the plugin's own output. */
function anchorFor(code, tag, ordinal, rel = REL) {
  const el = collectJsxElements(code, rel).find((e) => e.tag === tag && e.ordinal === ordinal);
  return { id: el.id, file: rel, line: el.line, col: el.col, tag: el.tag };
}

describe('tier 1 — exact position', () => {
  test('resolves an unchanged file at tier 1', () => {
    const res = resolve(SRC, REL, anchorFor(SRC, 'footer', 1));
    assert.equal(res.tier, 1);
    assert.equal(res.drifted, false);
    assert.equal(res.range.startLine, 8);
  });

  test('returns the WHOLE element, opening tag through closing tag', () => {
    const res = resolve(SRC, REL, anchorFor(SRC, 'header', 1));
    assert.ok(res.range.text.startsWith('<header'));
    assert.ok(res.range.text.endsWith('</header>'));
    assert.ok(res.range.text.includes('<h2>Title</h2>'));
  });

  test('self-contained range for a leaf element', () => {
    const res = resolve(SRC, REL, anchorFor(SRC, 'h2', 1));
    assert.equal(res.range.text, '<h2>Title</h2>');
  });

  test('distinguishes same-line siblings by column', () => {
    const a = resolve(SRC, REL, anchorFor(SRC, 'span', 1));
    const b = resolve(SRC, REL, anchorFor(SRC, 'span', 2));
    assert.equal(a.range.startLine, b.range.startLine);
    assert.notEqual(a.range.startCol, b.range.startCol);
    assert.equal(a.range.text, '<span>a</span>');
    assert.equal(b.range.text, '<span>b</span>');
  });

  test('distinguishes two identical component usages', () => {
    const first = resolve(SRC, REL, anchorFor(SRC, 'Button', 1));
    const second = resolve(SRC, REL, anchorFor(SRC, 'Button', 2));
    assert.match(first.range.text, /Cancel/);
    assert.match(second.range.text, /Delete/);
  });

  test('end position covers a multi-line element', () => {
    const res = resolve(SRC, REL, anchorFor(SRC, 'header', 1));
    assert.ok(res.range.endLine > res.range.startLine);
  });
});

describe('tier 2 — the stable id after line drift', () => {
  const shifted = `import { useState } from 'react';\n// two lines added by a patch\n${SRC}`;

  test('a stale anchor still resolves via its id', () => {
    const stale = anchorFor(SRC, 'footer', 1); // line numbers from BEFORE the edit
    const res = resolve(shifted, REL, stale);
    assert.equal(res.tier, 2);
    assert.equal(res.drifted, true);
    assert.match(res.range.text, /Cancel/);
  });

  test('the resolved range points at the new line numbers', () => {
    const stale = anchorFor(SRC, 'h2', 1);
    const res = resolve(shifted, REL, stale);
    assert.equal(res.range.startLine, stale.line + 2);
    assert.equal(res.range.text, '<h2>Title</h2>');
  });

  test('tier 2 beats a coincidental tier-1 match at the same position', () => {
    // After the shift, some OTHER element now sits where the anchor points.
    // Tier 1 also requires the tag to match, so it must not fire here.
    const stale = anchorFor(SRC, 'footer', 1);
    const res = resolve(shifted, REL, stale);
    assert.equal(res.tier, 2);
  });
});

describe('tier 3 — nearest same-tag fallback', () => {
  test('falls back when both position and id are gone', () => {
    // A file rewritten enough that ordinals shifted: an extra <p> was inserted
    // before the one we anchored, so the old id belongs to nothing.
    const rewritten = SRC.replace('<p><span>a</span>', '<p>inserted</p>\n      <p><span>a</span>');
    const stale = anchorFor(SRC, 'p', 1);
    const res = resolve(rewritten, REL, { ...stale, id: 'deadbeef', line: 99 });
    assert.equal(res.tier, 3);
    assert.equal(res.range.file, REL);
  });

  test('picks the closest by line distance', () => {
    // Button#1 is on line 9, Button#2 on line 10. A dead id plus line 11
    // defeats tiers 1 and 2, so tier 3 must pick Button#2 as the nearer one.
    const stale = { ...anchorFor(SRC, 'Button', 2), id: 'deadbeef', line: 11 };
    const res = resolve(SRC, REL, stale);
    assert.equal(res.tier, 3);
    assert.match(res.range.text, /Delete/);
  });

  test('tier 1 requires the tag to match, not just the position', () => {
    // A <span> anchor pointing at a <Button>'s exact line/col must not match.
    const button = anchorFor(SRC, 'Button', 1);
    const res = resolve(SRC, REL, { ...button, id: 'deadbeef', tag: 'span' });
    assert.notEqual(res.tier, 1);
  });
});

describe('failure', () => {
  test('returns null when no element of that tag exists', () => {
    assert.equal(resolve(SRC, REL, { id: 'x', file: REL, line: 1, col: 1, tag: 'table' }), null);
  });

  test('returns null for a file with no JSX', () => {
    assert.equal(resolve('export const x = 1;', REL, anchorFor(SRC, 'div', 1)), null);
  });

  test('returns null for unparseable source', () => {
    assert.equal(resolve('export function ( { <<<', REL, anchorFor(SRC, 'div', 1)), null);
  });
});

describe('reanchor', () => {
  test('hands back corrected line and column after drift', () => {
    const shifted = `// one line\n${SRC}`;
    const stale = anchorFor(SRC, 'h2', 1);
    const fixed = reanchor(shifted, REL, stale);
    assert.equal(fixed.id, stale.id);
    assert.equal(fixed.line, stale.line + 1);
  });

  test('a reanchored anchor resolves at tier 1 again', () => {
    // This is the point of reanchoring: without it every later turn in the
    // session degrades to tier 2 forever.
    const shifted = `// one line\n${SRC}`;
    const stale = anchorFor(SRC, 'h2', 1);
    assert.equal(resolve(shifted, REL, stale).tier, 2);
    assert.equal(resolve(shifted, REL, reanchor(shifted, REL, stale)).tier, 1);
  });

  test('returns null when the id is gone', () => {
    assert.equal(reanchor(SRC, REL, { id: 'deadbeef', file: REL, line: 1, col: 1, tag: 'div' }), null);
  });
});
