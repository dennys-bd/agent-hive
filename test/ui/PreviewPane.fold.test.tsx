import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PreviewPane } from '@/components/PreviewPane';
import { FileOpenerContext, type OpenFile } from '@/components/terminal-tabs';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import * as models from '@/lib/editor-models';
import * as folds from '@/lib/preview-folds';
import type { Task } from '../../src/types';
import { jsonResponse } from '../fakes';
import { taskPairOf } from '../fixtures/work';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const A = 'a-I1';
const PATH = 'docs/a.md';
const DOC = '# One\n\nfirst\n\n## Inner\n\nsecond\n\n# Two\n\nthird\n';
const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const activity: Activity = { kind: 'task', ...taskPairOf('I1', { worktree: '/w/hive-1' }), task, runs: [], sessions: [], status: 'working', worker: true };
const openFile = vi.fn<OpenFile>(() => true);
let texts: Record<string, string> = {};
const pane = (path = PATH, active = true) => (
  <FileOpenerContext.Provider value={openFile}><PreviewPane activity={activity} path={path} label={path} active={active} /></FileOpenerContext.Provider>
);
const toggle = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name });

beforeEach(() => {
  setLanguage('pt');
  texts = { [PATH]: DOC };
  openFile.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/file-version')) return jsonResponse({ version: 'v1' });
    const text = Object.entries(texts).find(([path]) => decodeURIComponent(url).includes(path))?.[1] ?? DOC;
    return jsonResponse({ path: PATH, text, version: 'v1' });
  }));
});
afterEach(() => {
  folds.forgetExcept(new Set());
  models.closeExcept(new Set());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('a heading\'s toggle collapses its section to the title, and a second click expands it', async () => {
  const user = userEvent.setup();
  render(pane());
  await user.click(await toggle('One'));
  expect(screen.getByText('first')).not.toBeVisible();
  expect(screen.getByText('second')).not.toBeVisible();
  expect(screen.getByText('third')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'One' })).toBeVisible();
  await user.click(await toggle('One'));
  expect(screen.getByText('first')).toBeVisible();
  expect(screen.getByText('second')).toBeVisible();
});

test('a nested fold comes back as it was', async () => {
  const user = userEvent.setup();
  render(pane());
  await user.click(await toggle('Inner'));
  await user.click(await toggle('One'));
  await user.click(await toggle('One'));
  expect(screen.getByText('first')).toBeVisible();
  expect(screen.getByText('second')).not.toBeVisible();
});

test('the folds survive an unmount, are kept per file and follow a rename', async () => {
  const user = userEvent.setup();
  const first = render(pane());
  await user.click(await toggle('One'));
  first.unmount();
  const other = render(pane('docs/b.md'));
  expect(await toggle('One')).toHaveAttribute('aria-expanded', 'true');
  other.unmount();
  const again = render(pane());
  expect(await toggle('One')).toHaveAttribute('aria-expanded', 'false');
  again.unmount();
  act(() => models.renamed(A, 'docs', 'notes'));
  render(pane('notes/a.md'));
  expect(await toggle('One')).toHaveAttribute('aria-expanded', 'false');
});

const press = (target: Element, code: 'BracketLeft' | 'BracketRight'): void => {
  fireEvent.keyDown(target, { key: code === 'BracketLeft' ? '{' : '}', code, ctrlKey: true, altKey: true, shiftKey: true });
};
const expanded = (): (string | null)[] => screen.getAllByRole('button', { hidden: true }).map((button) => button.getAttribute('aria-expanded'));
function trackScrolls(): string[] {
  const scrolled: string[] = [];
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this.id); });
  return scrolled;
}

test('the keys fold and unfold every section, nested ones included, with the focus anywhere in the preview\'s group', async () => {
  render(<div data-center-group="g1"><button type="button">tab</button>{pane()}</div>);
  await toggle('One');
  press(screen.getByText('tab'), 'BracketLeft');
  expect(screen.getByText('third')).not.toBeVisible();
  expect(expanded().slice(1)).toEqual(['false', 'false', 'false']);
  press(screen.getByText('tab'), 'BracketRight');
  expect(expanded().slice(1)).toEqual(['true', 'true', 'true']);
});

test('the keys do nothing in an inactive pane or with the focus in another group', async () => {
  const both = (active: boolean) => (
    <><div data-center-group="g1"><button type="button">mine</button>{pane(PATH, active)}</div><div data-center-group="g2"><button type="button">other</button></div></>
  );
  const { rerender } = render(both(true));
  await screen.findByText('first');
  press(screen.getByText('other'), 'BracketLeft');
  expect(screen.getByText('first')).not.toHaveAttribute('hidden');
  rerender(both(false));
  press(screen.getByText('mine'), 'BracketLeft');
  expect(screen.getByText('first')).not.toHaveAttribute('hidden'); // not toBeVisible: an inactive pane has no opacity
});

test('fold all moves the focus out of what it hides, so the next key still works', async () => {
  render(pane());
  const inner = await toggle('Inner');
  inner.focus();
  press(inner, 'BracketLeft');
  const scroller = document.activeElement;
  expect(scroller).toHaveAttribute('tabindex', '0');
  if (scroller !== null) press(scroller, 'BracketRight');
  expect(screen.getByText('second')).toBeVisible();
});

test('a link to an anchor in a folded section unfolds what covers it, then scrolls', async () => {
  const user = userEvent.setup();
  const scrolled = trackScrolls();
  texts = { [PATH]: '[go](#inner) [deep](#x)\n\n# One\n\n## Before\n\nbefore\n\n## Inner\n\nsecond <a id="x"></a>\n' };
  render(pane());
  await toggle('One');
  act(() => folds.foldAll(A, PATH, ['one', 'before', 'inner'].map((id) => `user-content-${id}`)));
  await user.click(screen.getByRole('link', { name: 'go' }));
  expect(scrolled).toEqual(['user-content-inner']);
  expect(screen.getByRole('heading', { name: 'Inner' })).toBeVisible();
  expect(screen.getByText('before')).not.toBeVisible(); // a previous sibling of the target heading covers nothing of it
  expect(await toggle('Inner')).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByRole('link', { name: 'deep' }));
  expect(scrolled).toEqual(['user-content-inner', 'user-content-x']);
  expect(await toggle('Inner')).toHaveAttribute('aria-expanded', 'true');
  expect(await toggle('Before')).toHaveAttribute('aria-expanded', 'false');
});

test('a link into the footnotes unfolds nothing', async () => {
  const user = userEvent.setup();
  const scrolled = trackScrolls();
  texts = { [PATH]: 'text[^1]\n\n# One\n\nfirst\n\n[^1]: note\n' };
  render(pane());
  await user.click(await toggle('One'));
  await user.click(screen.getByRole('link', { name: '1' }));
  expect(scrolled).toHaveLength(1);
  expect(screen.getByText('first')).not.toBeVisible();
});

test('a link in another preview unfolds the target\'s section there too', async () => {
  const user = userEvent.setup();
  const scrolled = trackScrolls();
  texts = { [PATH]: '[spec](b.md#inner)\n', 'docs/b.md': DOC };
  folds.foldAll(A, 'docs/b.md', ['user-content-one']);
  const first = render(pane());
  await user.click(await screen.findByRole('link', { name: 'spec' }));
  first.unmount();
  render(pane('docs/b.md'));
  await waitFor(() => expect(scrolled).toEqual(['user-content-inner']));
  expect(screen.getByText('second')).toBeVisible();
});
