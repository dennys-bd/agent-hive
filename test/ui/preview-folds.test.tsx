import { afterEach, expect, test, vi } from 'vitest';
import { dropBuffer } from '@/components/CenterGroup';
import * as models from '@/lib/editor-models';
import * as folds from '@/lib/preview-folds';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);
vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));

const A = 'local:site'; // a local activity's id holds a colon, as the key does
const idsOf = (path: string, activityId = A): string[] => [...folds.foldsOf(activityId, path)];

afterEach(() => { folds.forgetExcept(new Set()); });

test('an unknown file answers one shared empty set, and each write a new set, the old one untouched', () => {
  expect(folds.foldsOf(A, 'a.md')).toBe(folds.foldsOf(A, 'b.md'));
  folds.toggle(A, 'a.md', 'x');
  const first = folds.foldsOf(A, 'a.md');
  folds.toggle(A, 'a.md', 'y');
  expect([[...first], idsOf('a.md'), idsOf('b.md')]).toEqual([['x'], ['x', 'y'], []]);
  folds.toggle(A, 'a.md', 'x');
  expect(idsOf('a.md')).toEqual(['y']);
});

test('fold all, unfold some and unfold all; a subscriber hears each until it leaves', () => {
  const heard = vi.fn();
  const leave = folds.subscribe(heard);
  folds.foldAll(A, 'a.md', ['x', 'y', 'z']);
  folds.unfold(A, 'a.md', ['x', 'z']);
  expect(idsOf('a.md')).toEqual(['y']);
  folds.unfoldAll(A, 'a.md');
  expect(idsOf('a.md')).toEqual([]);
  expect(heard).toHaveBeenCalledTimes(3);
  leave();
  folds.toggle(A, 'a.md', 'x');
  expect(heard).toHaveBeenCalledTimes(3);
});

test('a renamed folder moves the folds of the files under it, in its own activity only', () => {
  folds.toggle(A, 'docs/a.md', 'x');
  folds.toggle('other', 'docs/a.md', 'y');
  models.renamed(A, 'docs', 'notes');
  expect([idsOf('docs/a.md'), idsOf('notes/a.md'), idsOf('docs/a.md', 'other')]).toEqual([[], ['x'], ['y']]);
});

test('closing a preview tab forgets its folds; closing the same file\'s editor tab does not', () => {
  folds.toggle(A, 'a.md', 'x');
  dropBuffer({ kind: 'file', path: 'a.md' }, A, false);
  expect(idsOf('a.md')).toEqual(['x']);
  dropBuffer({ kind: 'preview', path: 'a.md' }, A, false);
  expect(idsOf('a.md')).toEqual([]);
});
