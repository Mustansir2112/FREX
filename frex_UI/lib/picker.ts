/**
 * Picker state machine.
 *
 * Deliberately free of DOM *event* plumbing and of React: it takes elements in
 * and emits state out. The content script owns listeners, the React overlay
 * renders state, and this owns the logic — which is the only part with enough
 * behaviour to be worth testing.
 *
 * See docs/01-HLD.md §6 steps 1-4.
 */
import type { Anchor, Selection } from 'frex-shared';
import { ancestorChain, isOwnUi, nearestAnchored, parentAnchored, readAnchor, syntheticAnchor } from './anchor.js';
import { readCallSiteChain } from './fiber.js';
import { computeInstanceKey, domSketch, probeComputed, rectOf } from './probe.js';

export type PickerState = {
  armed: boolean;
  target: HTMLElement | null;
  anchor: Anchor | null;
  /** How many annotated levels above the original hover hit we have walked. */
  level: number;
};

export type PickerListener = (state: PickerState) => void;

export class Picker {
  private armed = false;
  /** The element the pointer actually landed on, before any ArrowUp walking. */
  private base: HTMLElement | null = null;
  private level = 0;
  private listeners = new Set<PickerListener>();
  private win: Window;

  constructor(win?: Window) {
    this.win = win ?? globalThis.window;
  }

  subscribe(fn: PickerListener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  get state(): PickerState {
    const target = this.resolveTarget();
    return {
      armed: this.armed,
      target,
      anchor: target ? (readAnchor(target) ?? syntheticAnchor(target)) : null,
      level: this.level,
    };
  }

  arm(): void {
    if (this.armed) return;
    this.armed = true;
    this.emit();
  }

  disarm(): void {
    if (!this.armed && !this.base) return;
    this.armed = false;
    this.base = null;
    this.level = 0;
    this.emit();
  }

  toggle(): void {
    this.armed ? this.disarm() : this.arm();
  }

  /**
   * Called on pointer movement with whatever was under the cursor.
   * Walking up to the nearest annotated ancestor happens here, so callers can
   * pass a raw hit-test result without knowing about annotation.
   * If no annotated ancestor exists, falls back to the hit element itself.
   */
  handlePointer(hit: Element | null | undefined): void {
    if (!this.armed) return;
    if (!hit || isOwnUi(hit)) return;
    const next = nearestAnchored(hit) ?? (hit as HTMLElement);
    // Hovering our own UI or unannotated chrome leaves the current target
    // alone rather than clearing it — otherwise the box flickers off whenever
    // the cursor crosses the command bar.
    if (!next) return;
    if (next === this.base && this.level === 0) return;
    this.base = next;
    this.level = 0;
    this.emit();
  }

  /** Returns true if the key was consumed. */
  handleKey(key: string): boolean {
    if (!this.armed) return false;
    switch (key) {
      case 'Escape':
        this.disarm();
        return true;
      case 'ArrowUp':
        if (this.canAscend()) {
          this.level++;
          this.emit();
        }
        return true;
      case 'ArrowDown':
        if (this.level > 0) {
          this.level--;
          this.emit();
        }
        return true;
      default:
        return false;
    }
  }

  /** Build the Selection for the current target, or null if there is none. */
  commit(): Selection | null {
    const target = this.resolveTarget();
    if (!target) return null;
    const anchor = readAnchor(target) ?? syntheticAnchor(target);
    const callSiteChain = readCallSiteChain(target);
    const instanceKey = computeInstanceKey(target);
    return {
      anchor,
      rect: rectOf(target),
      computed: probeComputed(target, this.win),
      domSketch: domSketch(target),
      ancestors: ancestorChain(target),
      domTag: target.tagName.toLowerCase(),
      ...(callSiteChain.length > 0 ? { callSiteChain } : {}),
      ...(instanceKey ? { instanceKey } : {}),
    };
  }

  /** Walk `level` annotated ancestors up from the base hit. */
  private resolveTarget(): HTMLElement | null {
    let cur = this.base;
    for (let i = 0; i < this.level && cur; i++) {
      const up = this.parentOf(cur);
      if (!up) break;
      cur = up;
    }
    return cur;
  }

  private parentOf(el: HTMLElement): HTMLElement | null {
    const anchored = parentAnchored(el);
    if (anchored) return anchored;
    if (readAnchor(el)) return null;
    const p = el.parentElement;
    if (!p || isOwnUi(p) || p === document.body || p === document.documentElement) return null;
    return p;
  }

  private canAscend(): boolean {
    const cur = this.resolveTarget();
    return !!cur && !!this.parentOf(cur);
  }

  private emit(): void {
    const s = this.state;
    for (const fn of this.listeners) fn(s);
  }
}
