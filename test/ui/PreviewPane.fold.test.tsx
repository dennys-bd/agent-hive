import { act, render, screen } from '@testing-library/react';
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
