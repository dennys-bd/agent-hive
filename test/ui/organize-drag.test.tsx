import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { dropTargetAt } from '@/components/monitor/organize-drag';
import { finishOrganizing, readIsOrganizing, readMonitorView, startOrganizing } from '@/lib/monitor-view';
import { drawn, grid, manyTasks, measure, pin, setUpPanels, tearDownPanels } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// A handle's drag (#967). jsdom has no layout: the scroller's children are laid here in three columns of 300 by 330, with gaps of 12
const COLUMN = 312;
const ROW = 342;
const rectAt = (i: number): DOMRect => new DOMRect((i % 3) * COLUMN, Math.floor(i / 3) * ROW, 300, 330);
const left = (i: number) => ({ clientX: (i % 3) * COLUMN + 10, clientY: Math.floor(i / 3) * ROW + 50 });
const right = (i: number) => ({ clientX: (i % 3) * COLUMN + 290, clientY: Math.floor(i / 3) * ROW + 50 });
const gap = { clientX: 306, clientY: 50 };
const outside = { clientX: 100, clientY: 900 };

beforeEach(setUpPanels);
afterEach(tearDownPanels);

const handle = (n: number): HTMLElement => screen.getByRole('button', { name: new RegExp(`^mover #${n} Task ${n},`) });
const line = (): string | undefined => {
  const element = document.querySelector('[data-drop-line]');
  return element === null ? undefined : `${element.getAttribute('data-drop-line')} ${element.parentElement?.querySelector('section')?.getAttribute('aria-label')}`;
};
const pinned = (): string => readMonitorView().pins.map(({ activity }) => activity).join(' ');
const down = (n: number, init: object = {}): void => { fireEvent.pointerDown(handle(n), { pointerId: 1, button: 0, ...init }); };
const move = (n: number, at: object): void => { fireEvent.pointerMove(handle(n), { pointerId: 1, ...at }); };
const up = (n: number, at: object): void => { fireEvent.pointerUp(handle(n), { pointerId: 1, button: 0, ...at }); };
/** Four panels in the mode; the cell is the fifth child. */
function organizeFour(): void {
  pin('I1', 'I2', 'I3', 'I4');
  render(grid(manyTasks(4)));
  measure();
  const scroller = screen.getByRole('region', { name: '#1 Task 1' }).parentElement!.parentElement!;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === scroller) return new DOMRect(0, 0, 924, 700);
    return this.parentElement === scroller ? rectAt([...scroller.children].indexOf(this)) : new DOMRect();
  });
  act(startOrganizing);
}

test('dropTargetAt: the half of the panel under the pointer, the end after the last one and over the cell, nothing elsewhere (#967)', () => {
  const panels = ['A', 'B', 'C', 'D'].map((key, i) => ({ key, rect: rectAt(i) }));
  const at = (point: { clientX: number; clientY: number }) => dropTargetAt(panels, rectAt(4), point);
  expect([at(left(1)), at(right(1)), at(right(2)), at(right(3)), at(left(4)), at(gap), at(outside)]).toEqual(['B', 'C', 'D', 'end', 'end', undefined, undefined]);
  expect(dropTargetAt(panels, undefined, left(4))).toBeUndefined();
});

test('a drag draws a line where the panel lands and moves nothing until the release, which leaves the handle focused (#967)', () => {
  organizeFour();
  down(1);
  move(1, right(1));
  expect(line()).toBe('before #3 Task 3');
  expect(pinned()).toBe('I1 I2 I3 I4');
  up(1, right(1));
  expect(line()).toBeUndefined();
  expect(pinned()).toBe('I2 I1 I3 I4');
  expect(handle(1)).toHaveFocus();
  down(4);
  move(4, left(0));
  expect(line()).toBe('before #2 Task 2');
  up(4, left(0));
  expect(pinned()).toBe('I4 I2 I1 I3');
});

test('over the cell the panel lands last; the release goes by its own place, not by the last move (#967)', () => {
  organizeFour();
  down(1);
  move(1, left(4));
  expect(line()).toBe('after #4 Task 4');
  move(1, left(2));
  up(1, left(4));
  expect(drawn()).toEqual(['#2 Task 2', '#3 Task 3', '#4 Task 4', '#1 Task 1']);
});

test('onto itself, in a gap or outside the grid there is no line and nothing moves (#967)', () => {
  organizeFour();
  for (const at of [left(1), right(1), right(0), left(2), gap, outside]) {
    down(2);
    move(2, at);
    expect(line()).toBeUndefined();
    up(2, at);
  }
  expect(pinned()).toBe('I1 I2 I3 I4');
});

test('Escape, a cancelled pointer and a lost capture end the drag with nothing moved, and that Escape stays in the mode (#967)', () => {
  organizeFour();
  const ends: (() => void)[] = [
    () => { expect(fireEvent.keyDown(handle(1), { key: 'Escape' })).toBe(false); },
    () => { fireEvent.pointerCancel(handle(1), { pointerId: 1 }); },
    () => { fireEvent.lostPointerCapture(handle(1), { pointerId: 1 }); },
  ];
  for (const end of ends) {
    down(1);
    move(1, left(2));
    expect(line()).toBe('before #3 Task 3');
    end();
    move(1, left(3));
    expect(line()).toBeUndefined();
    up(1, left(3));
  }
  fireEvent.keyDown(handle(1), { key: 'Escape', repeat: true }); // the drag's, still held
  expect([pinned(), readIsOrganizing()]).toEqual(['I1 I2 I3 I4', true]);
  fireEvent.keyDown(handle(1), { key: 'Escape' });
  expect(readIsOrganizing()).toBe(false);
});

test('only the primary button drags, and a drag cut by the end of the mode is over (#967)', () => {
  organizeFour();
  down(1, { button: 2 });
  move(1, left(2));
  expect(line()).toBeUndefined();
  down(1);
  move(1, left(2));
  act(finishOrganizing);
  expect(line()).toBeUndefined();
  act(startOrganizing);
  move(1, left(2));
  expect(line()).toBeUndefined();
  fireEvent.keyDown(handle(1), { key: 'Escape' });
  expect(readIsOrganizing()).toBe(false);
});
