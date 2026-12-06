import { describe, it, expect, beforeEach } from 'vitest';
import { parseLoc } from 'frex-shared';
import {
  readAnchor,
  isOwnUi,
  nearestAnchored,
  parentAnchored,
  ancestorChain,
} from '../lib/anchor.js';
import { MODAL_HTML, UNANNOTATED_BADGE_SELECTOR, BUTTON_LABEL_SELECTOR } from './fixture.js';

const $ = (sel: string) => document.querySelector(sel)!;

beforeEach(() => {
  document.body.innerHTML = MODAL_HTML;
});

describe('parseLoc', () => {
  it('parses a well-formed location', () => {
    expect(parseLoc('src/Modal.tsx:48:13')).toEqual({ file: 'src/Modal.tsx', line: 48, col: 13 });
  });

  it('anchors from the right so paths containing a colon still work', () => {
    expect(parseLoc('src/a:b/Modal.tsx:4:2')).toEqual({ file: 'src/a:b/Modal.tsx', line: 4, col: 2 });
  });

  it('rejects malformed input rather than throwing', () => {
    for (const bad of ['', 'src/Modal.tsx', 'src/Modal.tsx:x:1', 'src/Modal.tsx:0:1', ':1:1']) {
      expect(parseLoc(bad)).toBeNull();
    }
  });
});

describe('readAnchor', () => {
  it('reads id, file, line, col and tag', () => {
    expect(readAnchor($('[data-frex-id="b7c01b28"]'))).toEqual({
      id: 'b7c01b28',
      file: 'src/Modal.tsx',
      line: 48,
      col: 13,
      tag: 'span',
    });
  });

  it('prefers the JSX tag over the DOM tagName', () => {
    // <Button> renders as <button>; the anchor must say 'Button'.
    const a = readAnchor($('[data-frex-id="bd10d84c"]'))!;
    expect(a.tag).toBe('Button');
    expect($('[data-frex-id="bd10d84c"]').tagName.toLowerCase()).toBe('button');
  });

  it('returns null for unannotated elements', () => {
    expect(readAnchor($(UNANNOTATED_BADGE_SELECTOR))).toBeNull();
    expect(readAnchor(null)).toBeNull();
  });

  it('returns null when the loc attribute is malformed', () => {
    const el = $('[data-frex-id="b7c01b28"]');
    el.setAttribute('data-frex-loc', 'garbage');
    expect(readAnchor(el)).toBeNull();
  });
});

describe('isOwnUi', () => {
  it('detects the shadow host itself', () => {
    expect(isOwnUi($('frex-agent-root'))).toBe(true);
  });

  it('detects elements inside our own UI', () => {
    expect(isOwnUi($('#frex-btn'))).toBe(true);
  });

  it('does not flag page elements', () => {
    expect(isOwnUi($('[data-frex-id="597eb479"]'))).toBe(false);
  });
});

describe('nearestAnchored', () => {
  it('returns the element itself when it is annotated', () => {
    const el = $('[data-frex-id="c8563719"]');
    expect(nearestAnchored(el)).toBe(el);
  });

  it('walks up from unannotated DOM to the usage site', () => {
    // This is the third-party-component path: the hit is un-annotated markup,
    // and the answer is the nearest annotated ancestor.
    const hit = $(BUTTON_LABEL_SELECTOR);
    expect(readAnchor(hit)).toBeNull();
    expect(nearestAnchored(hit)!.getAttribute('data-frex-id')).toBe('bd10d84c');
  });

  it('refuses to select FREX own UI', () => {
    expect(nearestAnchored($('#frex-btn'))).toBeNull();
    expect(nearestAnchored($('frex-agent-root'))).toBeNull();
  });

  it('returns null for null input', () => {
    expect(nearestAnchored(null)).toBeNull();
  });
});

describe('ancestorChain', () => {
  it('lists annotated ancestors nearest first', () => {
    const chain = ancestorChain($('[data-frex-id="b7c01b28"]'));
    expect(chain.map((a) => a.id)).toEqual(['2dcb8e97', '8e53323f', 'ab875c3c', '597eb479']);
  });

  it('skips unannotated ancestors rather than stopping at them', () => {
    const chain = ancestorChain($('[data-frex-id="bd10d84c"]'));
    expect(chain.map((a) => a.id)).toEqual(['c8563719', 'ab875c3c', '597eb479']);
  });

  it('is empty at the root', () => {
    expect(ancestorChain($('[data-frex-id="597eb479"]'))).toEqual([]);
  });

  it('respects the max depth bound', () => {
    expect(ancestorChain($('[data-frex-id="b7c01b28"]'), 2)).toHaveLength(2);
  });
});

describe('parentAnchored', () => {
  it('returns the next annotated element above', () => {
    expect(parentAnchored($('[data-frex-id="b7c01b28"]'))!.getAttribute('data-frex-id')).toBe('2dcb8e97');
  });

  it('returns null at the top', () => {
    expect(parentAnchored($('[data-frex-id="597eb479"]'))).toBeNull();
  });
});
