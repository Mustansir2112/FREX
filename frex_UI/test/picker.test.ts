import { describe, it, expect, beforeEach } from 'vitest';
import { Picker, type PickerState } from '../lib/picker.js';
import { MODAL_HTML, BUTTON_LABEL_SELECTOR } from './fixture.js';

const $ = (sel: string) => document.querySelector(sel)!;
const byId = (id: string) => $(`[data-frex-id="${id}"]`);

let picker: Picker;
let states: PickerState[];

beforeEach(() => {
  document.body.innerHTML = MODAL_HTML;
  picker = new Picker(window);
  states = [];
  picker.subscribe((s) => states.push(s));
});

describe('arming', () => {
  it('starts disarmed and ignores pointer movement', () => {
    expect(picker.state.armed).toBe(false);
    picker.handlePointer(byId('c8563719'));
    expect(picker.state.target).toBeNull();
  });

  it('tracks targets once armed', () => {
    picker.arm();
    picker.handlePointer(byId('c8563719'));
    expect(picker.state.anchor!.id).toBe('c8563719');
  });

  it('toggle flips state', () => {
    picker.toggle();
    expect(picker.state.armed).toBe(true);
    picker.toggle();
    expect(picker.state.armed).toBe(false);
  });

  it('disarming clears the target', () => {
    picker.arm();
    picker.handlePointer(byId('c8563719'));
    picker.disarm();
    expect(picker.state.target).toBeNull();
    expect(picker.state.armed).toBe(false);
  });

  it('emits current state immediately on subscribe', () => {
    expect(states).toHaveLength(1);
    expect(states[0]!.armed).toBe(false);
  });
});

describe('hover targeting', () => {
  beforeEach(() => picker.arm());

  it('resolves unannotated hits up to the usage site', () => {
    picker.handlePointer($(BUTTON_LABEL_SELECTOR));
    expect(picker.state.anchor!.id).toBe('bd10d84c');
    expect(picker.state.anchor!.tag).toBe('Button');
  });

  it('keeps the current target when the cursor crosses FREX own UI', () => {
    // Clearing here would make the box flicker off every time the pointer
    // passes over the command bar.
    picker.handlePointer(byId('c8563719'));
    const before = picker.state.target;
    picker.handlePointer($('#frex-btn'));
    expect(picker.state.target).toBe(before);
  });

  it('does not re-emit when hovering the same element', () => {
    picker.handlePointer(byId('c8563719'));
    const n = states.length;
    picker.handlePointer(byId('c8563719'));
    expect(states.length).toBe(n);
  });

  it('distinguishes the two same-line spans', () => {
    picker.handlePointer(byId('b7c01b28'));
    expect(picker.state.anchor!.col).toBe(13);
    picker.handlePointer(byId('977e845e'));
    expect(picker.state.anchor!.col).toBe(45);
    expect(picker.state.anchor!.line).toBe(48);
  });

  it('falls back to raw DOM element and synthetic anchor when hit has no annotations', () => {
    const raw = document.createElement('div');
    raw.id = 'unannotated-box';
    document.body.appendChild(raw);

    picker.handlePointer(raw);
    expect(picker.state.target).toBe(raw);
    expect(picker.state.anchor!.id).toBe('synthetic:div#unannotated-box');
    expect(picker.state.anchor!.tag).toBe('div');
    expect(picker.state.anchor!.file).toBe('');

    const sel = picker.commit()!;
    expect(sel.anchor.id).toBe('synthetic:div#unannotated-box');
    expect(sel.domTag).toBe('div');
  });
});

describe('ancestor walking', () => {
  beforeEach(() => {
    picker.arm();
    picker.handlePointer(byId('b7c01b28'));
  });

  it('ArrowUp ascends one annotated level', () => {
    picker.handleKey('ArrowUp');
    expect(picker.state.anchor!.id).toBe('2dcb8e97');
    expect(picker.state.level).toBe(1);
  });

  it('ArrowDown returns to where it came from', () => {
    picker.handleKey('ArrowUp');
    picker.handleKey('ArrowUp');
    expect(picker.state.anchor!.id).toBe('8e53323f');
    picker.handleKey('ArrowDown');
    expect(picker.state.anchor!.id).toBe('2dcb8e97');
    picker.handleKey('ArrowDown');
    expect(picker.state.anchor!.id).toBe('b7c01b28');
  });

  it('ArrowDown at level 0 is a no-op', () => {
    picker.handleKey('ArrowDown');
    expect(picker.state.anchor!.id).toBe('b7c01b28');
    expect(picker.state.level).toBe(0);
  });

  it('ArrowUp stops at the outermost annotated element', () => {
    for (let i = 0; i < 10; i++) picker.handleKey('ArrowUp');
    expect(picker.state.anchor!.id).toBe('597eb479');
  });

  it('a new hover resets the walk level', () => {
    picker.handleKey('ArrowUp');
    expect(picker.state.level).toBe(1);
    picker.handlePointer(byId('c8563719'));
    expect(picker.state.level).toBe(0);
    expect(picker.state.anchor!.id).toBe('c8563719');
  });

  it('Escape disarms', () => {
    expect(picker.handleKey('Escape')).toBe(true);
    expect(picker.state.armed).toBe(false);
  });

  it('reports unconsumed keys so the page still gets them', () => {
    expect(picker.handleKey('a')).toBe(false);
  });

  it('consumes nothing while disarmed', () => {
    picker.disarm();
    expect(picker.handleKey('Escape')).toBe(false);
    expect(picker.handleKey('ArrowUp')).toBe(false);
  });
});

describe('commit', () => {
  it('returns null with no target', () => {
    picker.arm();
    expect(picker.commit()).toBeNull();
  });

  it('builds a full Selection', () => {
    picker.arm();
    picker.handlePointer(byId('bd10d84c'));
    const sel = picker.commit()!;

    expect(sel.anchor.id).toBe('bd10d84c');
    expect(sel.anchor.tag).toBe('Button');
    expect(sel.domTag).toBe('button');
    expect(sel.ancestors.map((a) => a.id)).toEqual(['c8563719', 'ab875c3c', '597eb479']);
    expect(sel.rect).toHaveProperty('w');
    expect(sel.computed).toHaveProperty('display');
    expect(sel.domSketch).toContain('<button');
  });

  it('commits the walked ancestor, not the original hit', () => {
    picker.arm();
    picker.handlePointer(byId('b7c01b28'));
    picker.handleKey('ArrowUp');
    expect(picker.commit()!.anchor.id).toBe('2dcb8e97');
  });
});
