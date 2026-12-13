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

  it('rejects CSS declarations that try to break out of the rule or use url/at-rules', () => {
    expect(scopedCss('c8563719', 'color: red; } body { display: none;')).toBe('');
    expect(scopedCss('c8563719', '@import "https://evil.com/x.css"; color: red')).toBe('');
    expect(scopedCss('c8563719', 'background: url(https://evil.com/leak)')).toBe('');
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

  it('scopes preview to a single instance when instanceScoped and instanceKey are provided', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = `
      <div>
        <button data-frex-id="0000a1ff">First</button>
        <button data-frex-id="0000a1ff">Second</button>
      </div>
    `;
    const buttons = document.querySelectorAll('button');
    const undo = applyPreview('0000a1ff', 'background-color: red', {
      instanceScoped: true,
      instanceKey: 'body > div:nth-of-type(1) > button:nth-of-type(2)',
    });

    expect(buttons[0]!.getAttribute('data-frex-preview-target')).toBeNull();
    expect(buttons[1]!.getAttribute('data-frex-preview-target')).toBe('0000a1ff');
    expect(document.head.querySelector('style')?.textContent).toContain(
      '[data-frex-preview-target="0000a1ff"]',
    );

    undo();
    expect(buttons[1]!.getAttribute('data-frex-preview-target')).toBeNull();
  });

  it('FAILS CLOSED when instanceScoped is true and instanceKey matches nothing (never falls back to global)', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = `
      <div>
        <button data-frex-id="0000a1ff">First</button>
        <button data-frex-id="0000a1ff">Second</button>
      </div>
    `;
    applyPreview('0000a1ff', 'color: green');
    expect(document.head.querySelectorAll('style').length).toBe(1);

    let missingCalled = false;
    const undo = applyPreview('0000a1ff', 'background-color: red', {
      instanceScoped: true,
      instanceKey: 'body > div:nth-of-type(99) > button',
      onInstanceMissing: () => {
        missingCalled = true;
      },
    });

    expect(missingCalled).toBe(true);
    expect(document.head.querySelectorAll('style').length).toBe(0);
    expect(document.querySelectorAll('[data-frex-preview-target]').length).toBe(0);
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
