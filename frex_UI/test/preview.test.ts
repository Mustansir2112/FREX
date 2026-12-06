import { describe, it, expect } from 'vitest';
import { scopedCss, applyPreview, watchTarget } from '../lib/preview.js';

describe('scopedCss', () => {
  it('scopes to the anchor and forces every declaration', () => {
    expect(scopedCss('c8563719', 'justify-content: flex-end; gap: 8px;')).toBe(
      '[data-frex-id="c8563719"] { justify-content: flex-end !important; gap: 8px !important; }',
    );
  });

  it('does not double up an existing !important', () => {
    expect(scopedCss("0000a1ff", 'color: red !important;')).toContain('color: red !important;');
    expect(scopedCss("0000a1ff", 'color: red !important;')).not.toContain('!important !important');
  });

  it('tolerates a missing trailing semicolon', () => {
    expect(scopedCss("0000a1ff", 'color: red')).toBe('[data-frex-id="0000a1ff"] { color: red !important; }');
  });

  it('is empty when there is nothing to declare', () => {
    expect(scopedCss("0000a1ff", '   ;; ')).toBe('');
  });

  it('refuses an id that is not a real anchor id', () => {
    // The id lands inside a CSS selector; anything off-shape is a bug or an
    // injection attempt, and neither deserves a rule.
    expect(scopedCss('a"] , body [x="', 'color: red')).toBe('');
    expect(scopedCss('', 'color: red')).toBe('');
    expect(scopedCss('C8563719', 'color: red')).toBe('');
  });
});

describe('applyPreview', () => {
  it('injects one style element and removes it on cleanup', () => {
    document.head.innerHTML = '';
    const undo = applyPreview("0000a1ff", 'color: red');
    expect(document.head.querySelectorAll('style').length).toBe(1);
    undo();
    expect(document.head.querySelectorAll('style').length).toBe(0);
  });

  it('reuses the same element rather than stacking rules', () => {
    document.head.innerHTML = '';
    applyPreview("0000a1ff", 'color: red');
    const undo = applyPreview("0000a1ff", 'color: blue');
    expect(document.head.querySelectorAll('style').length).toBe(1);
    expect(document.head.querySelector('style')?.textContent).toContain('blue');
    undo();
  });
});

describe('watchTarget', () => {
  it('reports immediately when the element is already gone', () => {
    document.body.innerHTML = '';
    let lost = false;
    watchTarget("00000000", () => { lost = true; });
    expect(lost).toBe(true);
  });

  it('reports once the element is removed', async () => {
    document.body.innerHTML = '<div data-frex-id="0000a1ff"></div>';
    let lost = false;
    const stop = watchTarget("0000a1ff", () => { lost = true; });
    expect(lost).toBe(false);
    document.body.innerHTML = '';
    await new Promise((r) => setTimeout(r, 20));
    expect(lost).toBe(true);
    stop();
  });

  it('stays quiet while the element is merely re-rendered in place', async () => {
    document.body.innerHTML = '<div data-frex-id="0000a1ff"><span>old</span></div>';
    let lost = false;
    const stop = watchTarget("0000a1ff", () => { lost = true; });
    document.querySelector('[data-frex-id="0000a1ff"]')!.innerHTML = '<span>new</span>';
    await new Promise((r) => setTimeout(r, 20));
    expect(lost).toBe(false);
    stop();
  });
});
