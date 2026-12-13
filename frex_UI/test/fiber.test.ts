import { describe, it, expect } from 'vitest';
import { readCallSiteChain } from '../lib/fiber.js';
import { computeInstanceKey } from '../lib/probe.js';

describe('readCallSiteChain', () => {
  it('returns empty array for plain DOM nodes without React Fiber', () => {
    const el = document.createElement('button');
    expect(readCallSiteChain(el)).toEqual([]);
    expect(readCallSiteChain(null)).toEqual([]);
  });

  it('recovers composite component call-site anchor even when props are not forwarded', () => {
    const btn = document.createElement('button');
    function Button() {}
    function PricingPage() {}

    // Simulate React dev fiber chain attached to DOM node:
    // DOM button -> Button (composite) -> section (host) -> PricingPage (composite)
    const pricingPageFiber = {
      type: PricingPage,
      memoizedProps: {
        'data-frex-id': '1111aaaa',
        'data-frex-loc': 'src/App.tsx:2:3',
        'data-frex-tag': 'PricingPage',
      },
      return: null,
    };
    const sectionFiber = {
      type: 'section',
      memoizedProps: {},
      return: pricingPageFiber,
    };
    const buttonCompositeFiber = {
      type: Button,
      memoizedProps: {
        'data-frex-id': '2222bbbb',
        'data-frex-loc': 'src/pages/PricingPage.tsx:42:9',
        'data-frex-tag': 'Button',
      },
      return: sectionFiber,
    };
    const buttonHostFiber = {
      type: 'button',
      return: buttonCompositeFiber,
    };

    (btn as unknown as Record<string, unknown>).__reactFiber$test123 = buttonHostFiber;

    const chain = readCallSiteChain(btn);
    expect(chain).toEqual([
      {
        anchor: {
          id: '2222bbbb',
          file: 'src/pages/PricingPage.tsx',
          line: 42,
          col: 9,
          tag: 'Button',
        },
        componentName: 'Button',
        file: 'src/pages/PricingPage.tsx',
        line: 42,
        col: 9,
      },
      {
        anchor: {
          id: '1111aaaa',
          file: 'src/App.tsx',
          line: 2,
          col: 3,
          tag: 'PricingPage',
        },
        componentName: 'PricingPage',
        file: 'src/App.tsx',
        line: 2,
        col: 3,
      },
    ]);
  });
});

describe('computeInstanceKey', () => {
  it('distinguishes sibling instances sharing the same anchor id', () => {
    document.body.innerHTML = `
      <section>
        <button data-frex-id="aaaa1111">First</button>
        <button data-frex-id="aaaa1111">Second</button>
      </section>
    `;
    const buttons = document.querySelectorAll('button');
    const k1 = computeInstanceKey(buttons[0]!);
    const k2 = computeInstanceKey(buttons[1]!);

    expect(k1).not.toBe(k2);
    expect(document.querySelector(k1)).toBe(buttons[0]);
    expect(document.querySelector(k2)).toBe(buttons[1]);
  });
});
