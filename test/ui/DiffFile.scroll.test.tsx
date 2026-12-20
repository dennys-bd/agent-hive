import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DiffFile } from '@/components/DiffFile';
import type { ReviewPane } from '@/components/review-context';
import { setLanguage } from '@/i18n';
import { EMPTY_REVIEW } from '@/lib/review-view';
import type { FileDiff, ReviewThread } from '../../src/types';
import { jsonResponse } from '../fakes';
import { inSessionsPane } from './diff-harness';
import { taskReview } from '@/lib/review-events';

// Long lines scroll sideways inside their card (#1277). jsdom has no layout: the code span's and cell's widths are stubbed per element.
const fileOf = (path: string): FileDiff => ({ path, status: 'modified', hash: 'a'.repeat(64), hunks: [{ header: '@@ -1,2 +1,2 @@', lines: [
  { kind: 'context', text: 'one', old: 1, new: 1 }, { kind: 'del', text: 'two', old: 2 }, { kind: 'add', text: 'a very long line', new: 2 },
] }] });
const A = fileOf('src/a.ts');
const B = fileOf('src/b.ts');
const PANE: ReviewPane = { reviewKey: taskReview('I1'), scope: 'worktree', task: '#1 Task 1', review: EMPTY_REVIEW, sessions: [], defaultSession: 'new', refresh: vi.fn(), edit: vi.fn(), isSending: false, track: (request) => request };
const LINES = { isDragging: false, select: vi.fn(), begin: vi.fn(), extend: vi.fn(), comment: vi.fn(), close: vi.fn() };

let span = 300; // the widest code span's offsetWidth; the cells are 200 wide, so the overflow is span - 200
const scrollLefts = new WeakMap<Element, number>();
beforeEach(() => {
  setLanguage('en');
  span = 300;
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: true })));
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return (this as HTMLElement).dataset.slot === 'code-text' && (this as HTMLElement).textContent === 'a very long line' ? span : 10; } });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 200; } });
  Object.defineProperty(HTMLElement.prototype, 'scrollLeft', { configurable: true, get() { return scrollLefts.get(this as Element) ?? 0; }, set(v: number) { scrollLefts.set(this as Element, Math.max(0, v)); } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ['offsetWidth', 'clientWidth', 'scrollLeft']) Reflect.deleteProperty(HTMLElement.prototype, key);
});

type Layout = 'unified' | 'split';
const card = (file: FileDiff, layout: Layout) => (
  <DiffFile key={file.path} file={file} id={file.path} layout={layout} collapsed={false} isReviewed={false} onToggle={vi.fn()} onReviewed={vi.fn()} lines={LINES} onCloseBox={vi.fn()} />
);
const show = (layout: Layout, review = EMPTY_REVIEW) => render(inSessionsPane({ ...PANE, review }, <>{card(A, layout)}{card(B, layout)}</>));
const rerenderWith = (view: ReturnType<typeof show>, layout: Layout) => view.rerender(inSessionsPane(PANE, <>{card(A, layout)}{card(B, layout)}</>));
const cardOf = (path: string) => screen.getByRole('region', { name: path });
const scrollerOf = (path: string) => cardOf(path).querySelector<HTMLElement>('[data-slot="code-scroller"]');
const offset = (path: string): string => cardOf(path).style.getPropertyValue('--diff-x');
const scrollTo = (path: string, left: number): void => {
  const el = scrollerOf(path) as HTMLElement;
  el.scrollLeft = left;
  fireEvent.scroll(el);
};
const tableOf = (path: string) => cardOf(path).querySelector('table') as HTMLElement;

test('no scroller while no line is wider than its cell, one once it is', () => {
  span = 150;
  const view = show('unified');
  expect(scrollerOf(A.path)).toBeNull();
  span = 300;
  rerenderWith(view, 'split');
  expect(scrollerOf(A.path)).not.toBeNull();
});

test('the scroller\'s spacer is as wide as the scroller plus the largest overflow', () => {
  show('unified');
  expect(scrollerOf(A.path)?.querySelector<HTMLElement>('div')?.style.width).toBe('calc(100% + 100px)');
});

test('scrolling one card moves only that card\'s code', () => {
  show('unified');
  scrollTo(A.path, 40);
  expect(offset(A.path)).toBe('40px');
  expect(offset(B.path)).toBe('');
});

test('a mostly horizontal wheel and shift + wheel move the code; a vertical or cmd wheel does not', () => {
  show('unified');
  const table = tableOf(A.path);
  const send = (init: WheelEventInit): boolean => fireEvent.wheel(table, init);
  expect(send({ deltaX: 30, deltaY: 5 })).toBe(false); // preventDefault called
  expect(offset(A.path)).toBe('30px');
  expect(send({ deltaY: 20, shiftKey: true })).toBe(false);
  expect(offset(A.path)).toBe('50px');
  expect(send({ deltaY: 20 })).toBe(true);
  expect(send({ deltaX: 20, metaKey: true })).toBe(true);
  expect(send({ deltaX: 5, deltaY: 30 })).toBe(true);
  expect(offset(A.path)).toBe('50px');
  expect(offset(B.path)).toBe('');
});

test('the wheel in line units moves by lines', () => {
  show('unified');
  fireEvent.wheel(tableOf(A.path), { deltaX: 2, deltaMode: 1 });
  expect(offset(A.path)).toBe('32px');
});

test('both halves read the offset, and the gutter, the sign and the comments sit outside the moving span', () => {
  const at = { scope: 'worktree' as const, path: A.path, side: 'new' as const, start: 2, end: 2, excerpt: ['a very long line'] };
  const thread: ReviewThread = { id: 'T1', anchor: at, participants: [], messages: [{ id: 'M1', author: 'user', at: '2026-09-30T10:00:00Z', text: 'hi' }] };
  show('split', { ...EMPTY_REVIEW, threads: [thread] });
  const spans = Array.from(cardOf(A.path).querySelectorAll<HTMLElement>('[data-slot="code-text"]'));
  expect(spans).toHaveLength(4); // context line on both halves, the deleted one and the added one
  for (const el of spans) expect(el.style.transform).toBe('translateX(calc(-1 * var(--diff-x, 0px)))');
  const moving = spans.map((el) => el.textContent).join('');
  expect(moving).not.toContain('hi');
  for (const el of spans) expect(el.closest('td')?.querySelector('button, [data-slot="selection-bar"]')).toBeNull();
  expect(screen.getByRole('group', { name: 'conversation' }).closest('[data-slot="code-text"]')).toBeNull();
});

test('the offset clamps when the overflow shrinks and returns to 0 when it is gone', () => {
  const view = show('unified');
  scrollTo(A.path, 90);
  span = 250; // overflow 50
  rerenderWith(view, 'split');
  expect(offset(A.path)).toBe('50px');
  span = 150;
  rerenderWith(view, 'unified');
  expect(offset(A.path)).toBe('0px');
  expect(scrollerOf(A.path)).toBeNull();
});

test('a resize of the card measures again', () => {
  const callbacks: ResizeObserverCallback[] = [];
  vi.stubGlobal('ResizeObserver', class { constructor(cb: ResizeObserverCallback) { callbacks.push(cb); } observe() {} disconnect() {} });
  span = 150;
  show('unified');
  expect(scrollerOf(A.path)).toBeNull();
  span = 300;
  act(() => { for (const cb of callbacks) cb([], {} as ResizeObserver); });
  expect(scrollerOf(A.path)).not.toBeNull();
});

test('a card first shown collapsed keeps its offset through a resize once expanded, and collapsing it goes back to 0', () => {
  const callbacks: ResizeObserverCallback[] = [];
  vi.stubGlobal('ResizeObserver', class { constructor(cb: ResizeObserverCallback) { callbacks.push(cb); } observe() {} disconnect() {} });
  const ui = (collapsed: boolean) => inSessionsPane(PANE, <DiffFile file={A} id="a" layout="unified" collapsed={collapsed} isReviewed={false} onToggle={vi.fn()} onReviewed={vi.fn()} lines={LINES} onCloseBox={vi.fn()} />);
  const view = render(ui(true));
  view.rerender(ui(false));
  fireEvent.wheel(tableOf(A.path), { deltaX: 40 }); // the table came after the mount: the wheel is bound to it all the same
  act(() => { for (const cb of callbacks) cb([], {} as ResizeObserver); });
  expect(offset(A.path)).toBe('40px');
  view.rerender(ui(true));
  expect(offset(A.path)).toBe('0px');
});
