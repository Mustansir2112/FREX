import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEdits,
  shouldAcceptFuzzy,
  fuzzyScores,
  normalizeWithMap,
  levenshtein,
  detectEol,
  validatePatchedSyntax,
  FUZZY_PREFILTER,
} from '../dist/index.js';

const F = 'src/Modal.tsx';
const edit = (search, replace) => ({ file: F, search, replace });

const MODAL = [
  'export function Modal() {',
  '  return (',
  '    <div className="wrap">',
  '      <footer className="flex">',
  '        <button>Cancel</button>',
  '        <button>Delete</button>',
  '      </footer>',
  '    </div>',
  '  );',
  '}',
  '',
].join('\n');

const crlf = (s) => s.replace(/\n/g, '\r\n');

/** Does this string mix CRLF with bare LF? */
const mixedEol = (s) => s.includes('\r\n') && /(^|[^\r])\n/.test(s);

// ---------------------------------------------------------------------------

describe('tier 1 — exact', () => {
  test('applies a unique exact match', () => {
    const r = applyEdits(MODAL, [edit('<footer className="flex">', '<footer className="flex justify-end gap-2">')]);
    assert.equal(r.ok, true);
    assert.equal(r.applied[0].tier, 1);
    assert.match(r.output, /<footer className="flex justify-end gap-2">/);
  });

  test('changes nothing outside the matched region', () => {
    const r = applyEdits(MODAL, [edit('<footer className="flex">', '<footer className="x">')]);
    assert.equal(r.output, MODAL.replace('<footer className="flex">', '<footer className="x">'));
  });

  test('applies a multi-line exact match', () => {
    const r = applyEdits(MODAL, [edit('        <button>Cancel</button>\n        <button>Delete</button>', '        <button>Only</button>')]);
    assert.equal(r.ok, true);
    assert.ok(!r.output.includes('Cancel'));
  });

  test('can delete a region with an empty replacement', () => {
    const r = applyEdits(MODAL, [edit('        <button>Cancel</button>\n', '')]);
    assert.equal(r.ok, true);
    assert.ok(!r.output.includes('Cancel'));
  });
});

describe('ambiguity is failure — no tier may pick one of several matches', () => {
  test('two exact occurrences refuse', () => {
    // `<button>` appears twice. Picking the first is how a patcher silently
    // edits the wrong element.
    const r = applyEdits(MODAL, [edit('<button>', '<button type="button">')]);
    assert.equal(r.ok, false);
    assert.match(r.unmatched[0].reason, /ambiguous.*2 times/);
    assert.equal(r.output, MODAL);
  });

  test('overlapping occurrences count as ambiguous', () => {
    const r = applyEdits('aaa', [edit('aa', 'b')]);
    assert.equal(r.ok, false);
    assert.match(r.unmatched[0].reason, /ambiguous/);
  });

  test('ambiguity after normalization also refuses', () => {
    const src = 'a  \nb\n\na\nb\n';
    const r = applyEdits(src, [edit('a\r\nb', 'X')]);
    assert.equal(r.ok, false);
    assert.match(r.unmatched[0].reason, /ambiguous/);
  });
});

describe('tier 2 — line endings and trailing whitespace', () => {
  test('an LF search matches a CRLF file — the Windows case', () => {
    // The file on disk is CRLF; the model always emits LF. Without tier 2
    // essentially every multi-line edit on Windows fails.
    const r = applyEdits(crlf(MODAL), [
      edit('      <footer className="flex">\n        <button>Cancel</button>', '      <footer className="flex gap-2">\n        <button>Cancel</button>'),
    ]);
    assert.equal(r.ok, true);
    assert.equal(r.applied[0].tier, 2);
    assert.match(r.output, /gap-2/);
  });

  test('the replacement adopts CRLF — no mixed line endings are introduced', () => {
    const r = applyEdits(crlf(MODAL), [
      edit('      <footer className="flex">\n        <button>Cancel</button>', '      <footer className="flex gap-2">\n        <button>Cancel</button>\n        <button>New</button>'),
    ]);
    assert.equal(r.ok, true);
    assert.equal(mixedEol(r.output), false);
    assert.equal(detectEol(r.output), '\r\n');
  });

  test('a single-line exact match in a CRLF file still keeps CRLF in a multi-line replacement', () => {
    const r = applyEdits(crlf(MODAL), [edit('<footer className="flex">', '<footer\n  className="flex">')]);
    assert.equal(r.ok, true);
    assert.equal(mixedEol(r.output), false);
  });

  test('trailing whitespace differences are ignored', () => {
    const src = MODAL.replace('<footer className="flex">', '<footer className="flex">   ');
    const r = applyEdits(src, [edit('      <footer className="flex">\n        <button>Cancel</button>', '      <footer className="z">\n        <button>Cancel</button>')]);
    assert.equal(r.ok, true);
    assert.equal(r.applied[0].tier, 2);
  });
});

describe('tier 2 — indentation', () => {
  test('a search with the wrong indentation still matches', () => {
    const r = applyEdits(MODAL, [
      edit('<footer className="flex">\n  <button>Cancel</button>', '<footer className="flex gap-2">\n  <button>Cancel</button>'),
    ]);
    assert.equal(r.ok, true);
    assert.equal(r.applied[0].tier, 2);
  });

  test('the replacement is re-indented to the file, not the model', () => {
    const r = applyEdits(MODAL, [
      edit(
        '<footer className="flex">\n  <button>Cancel</button>',
        '<footer className="flex gap-2">\n  <button>Cancel</button>\n  <button>Extra</button>',
      ),
    ]);
    assert.equal(r.ok, true);
    const lines = r.output.split('\n');
    assert.equal(lines.find((l) => l.includes('flex gap-2')), '      <footer className="flex gap-2">');
    assert.equal(lines.find((l) => l.includes('Extra')), '        <button>Extra</button>');
  });

  test('relative indentation inside the replacement is preserved', () => {
    const r = applyEdits(MODAL, [
      edit(
        '<footer className="flex">\n  <button>Cancel</button>',
        '<footer className="flex">\n  <span>\n    <button>Cancel</button>\n  </span>',
      ),
    ]);
    assert.equal(r.ok, true);
    const lines = r.output.split('\n');
    assert.equal(lines.find((l) => l.includes('<span>')), '        <span>');
    assert.equal(lines.find((l) => l.includes('Cancel')), '          <button>Cancel</button>');
  });
});

describe('all or nothing', () => {
  test('if any edit fails, the output is the original source', () => {
    const r = applyEdits(MODAL, [
      edit('<footer className="flex">', '<footer className="ok">'),
      edit('this text is nowhere in the file', 'x'),
    ]);
    assert.equal(r.ok, false);
    assert.equal(r.output, MODAL);
  });

  test('every failing edit is reported, not just the first', () => {
    // The retry feedback should list them all, or the model fixes one per round.
    const r = applyEdits(MODAL, [edit('missing one', 'a'), edit('<footer className="flex">', 'b'), edit('missing two', 'c')]);
    assert.deepEqual(r.unmatched.map((u) => u.index), [0, 2]);
  });

  test('edits apply sequentially, so a later edit can target earlier output', () => {
    const r = applyEdits(MODAL, [
      edit('<footer className="flex">', '<footer className="flex MARK">'),
      edit('<footer className="flex MARK">', '<footer className="done">'),
    ]);
    assert.equal(r.ok, true);
    assert.match(r.output, /className="done"/);
  });

  test('an empty search is refused', () => {
    const r = applyEdits(MODAL, [edit('   ', 'x')]);
    assert.equal(r.ok, false);
    assert.match(r.unmatched[0].reason, /empty/);
  });
});

describe('byte preservation', () => {
  test('a UTF-8 BOM survives', () => {
    const r = applyEdits(`﻿${MODAL}`, [edit('<footer className="flex">', '<footer className="x">')]);
    assert.ok(r.output.startsWith('﻿'));
  });

  test('a file without a trailing newline stays without one', () => {
    const src = MODAL.trimEnd();
    const r = applyEdits(src, [edit('<footer className="flex">', '<footer className="x">')]);
    assert.ok(!r.output.endsWith('\n'));
  });
});

describe('tier 3 — single-line safety guard', () => {
  test('a one-line near miss is NEVER fuzzy-applied', () => {
    // The dangerous case: a typo'd `className="flx"` fuzzy-matching a whole line
    // would replace `<footer className="flex">` with a bare attribute and
    // delete the tag. Single lines must match at tier 1 or 2 or not at all.
    const r = applyEdits(MODAL, [edit('<footer className="flx">', '<footer className="flex gap-2">')]);
    assert.equal(r.ok, false);
    assert.match(r.unmatched[0].reason, /single-line/);
    assert.equal(r.output, MODAL);
  });
});

describe('tier 3 — similarity scoring (independent of the acceptance policy)', () => {
  const nearMiss = '<footer className="flex">\n  <button>Cancle</button>\n  <button>Delete</button>';

  test('scores an identical block at 1', () => {
    const s = fuzzyScores(MODAL, '<footer className="flex">\n<button>Cancel</button>');
    assert.equal(s.best, 1);
  });

  test('a one-character typo scores high but below 1', () => {
    const s = fuzzyScores(MODAL, nearMiss);
    assert.ok(s.best > 0.9 && s.best < 1, `best=${s.best}`);
  });

  test('finds the right window', () => {
    const s = fuzzyScores(MODAL, nearMiss);
    assert.equal(s.index, 3); // 0-based line of `<footer`
  });

  test('scoring ignores indentation', () => {
    const a = fuzzyScores(MODAL, nearMiss);
    const b = fuzzyScores(MODAL, nearMiss.split('\n').map((l) => `            ${l}`).join('\n'));
    assert.equal(a.best, b.best);
  });

  test('reports a runner-up for near-duplicate structure', () => {
    const repeated = ['<li>', '  alpha', '</li>', '<li>', '  alphb', '</li>', ''].join('\n');
    const s = fuzzyScores(repeated, '<li>\n  alphc\n</li>');
    assert.ok(s.runnerUp !== null && s.best - s.runnerUp < 0.05, `best=${s.best} runnerUp=${s.runnerUp}`);
  });

  test('runner-up is null when only one window exists', () => {
    const s = fuzzyScores('a\nb', 'a\nc');
    assert.equal(s.runnerUp, null);
  });

  test('returns null when the file is shorter than the search block', () => {
    assert.equal(fuzzyScores('a', 'a\nb\nc'), null);
  });

  test('the prefilter bound is sane', () => {
    assert.ok(FUZZY_PREFILTER > 0 && FUZZY_PREFILTER < 0.8);
  });
});

// ---------------------------------------------------------------------------
// Acceptance policy — verified criteria for shouldAcceptFuzzy().

describe('tier 3 — acceptance policy (shouldAcceptFuzzy)', () => {
  test('accepts a near-perfect unique match', () => {
    assert.equal(shouldAcceptFuzzy(0.97, 0.2), true);
  });

  test('accepts a near-perfect match with no runner-up', () => {
    assert.equal(shouldAcceptFuzzy(0.95, null), true);
  });

  test('rejects a weak match', () => {
    assert.equal(shouldAcceptFuzzy(0.6, null), false);
  });

  test('rejects near-duplicate regions — the file is ambiguous', () => {
    assert.equal(shouldAcceptFuzzy(0.93, 0.925), false);
  });

  test('rejects two perfect regions', () => {
    assert.equal(shouldAcceptFuzzy(1, 1), false);
  });

  test('end to end: a multi-line typo is fuzzy-applied at tier 3', () => {
    const r = applyEdits(MODAL, [
      edit(
        '<footer className="flex">\n  <button>Cancle</button>\n  <button>Delete</button>',
        '<footer className="flex gap-2">\n  <button>Cancel</button>\n  <button>Delete</button>',
      ),
    ]);
    assert.equal(r.ok, true);
    assert.equal(r.applied[0].tier, 3);
    assert.equal(r.output.split('\n')[3], '      <footer className="flex gap-2">');
  });

  test('end to end: repeated near-identical blocks are refused', () => {
    const repeated = ['<li>', '  alpha', '</li>', '<li>', '  alphb', '</li>', ''].join('\n');
    const r = applyEdits(repeated, [edit('<li>\n  alphc\n</li>', '<li>\n  X\n</li>')]);
    assert.equal(r.ok, false);
    assert.equal(r.output, repeated);
  });
});

// ---------------------------------------------------------------------------

describe('helpers', () => {
  test('levenshtein', () => {
    assert.equal(levenshtein('kitten', 'sitting'), 3);
    assert.equal(levenshtein('', 'abc'), 3);
    assert.equal(levenshtein('same', 'same'), 0);
  });

  test('normalizeWithMap maps normalized offsets back to the original', () => {
    const text = 'ab  \r\ncd';
    const { norm, map } = normalizeWithMap(text, false);
    assert.equal(norm, 'ab\ncd');
    assert.equal(text[map[norm.indexOf('c')]], 'c');
  });

  test('normalizeWithMap can strip indentation', () => {
    assert.equal(normalizeWithMap('    a\n\t\tb', true).norm, 'a\nb');
  });

  test('detectEol', () => {
    assert.equal(detectEol('a\r\nb'), '\r\n');
    assert.equal(detectEol('a\nb'), '\n');
  });

  test('validatePatchedSyntax rejects malformed TSX/CSS and accepts valid code', () => {
    assert.equal(validatePatchedSyntax('src/App.tsx', 'export const X = () => <div>ok</div>;'), null);
    assert.match(
      validatePatchedSyntax('src/App.tsx', 'export const X = () => <div><span>unclosed</div>;'),
      /syntax error/,
    );
    assert.equal(validatePatchedSyntax('src/index.css', '.btn { color: red; }'), null);
    assert.match(validatePatchedSyntax('src/index.css', '.btn { color: red;'), /unbalanced/);
  });
});
